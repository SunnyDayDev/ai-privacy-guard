//! One short-lived transaction per operation. The only clear control value
//! selects the metadata key slot, which is outside the database.
use super::{Error::*, Result, crypto::*};
use redb::{Database, ReadableTable, Table, TableDefinition};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use zeroize::Zeroizing;

const DATA: TableDefinition<&str, &[u8]> = TableDefinition::new("vault_v1");
pub fn now() -> Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Unavailable)?
        .as_secs())
}
pub fn root() -> Result<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME").ok_or(Unsafe)?);
    if !home.is_absolute() {
        return Err(Unsafe);
    }
    let dir = home.canonicalize()?.join(".config/ai-privacy-guard/vault");
    no_links(&dir)?;
    Ok(dir)
}
fn no_links(p: &Path) -> Result<()> {
    if p.ancestors().any(Path::is_symlink) {
        return Err(Unsafe);
    }
    Ok(())
}
fn check(m: &fs::Metadata, dir: bool) -> Result<()> {
    if m.uid() != rustix::process::geteuid().as_raw()
        || m.mode() & 0o077 != 0
        || if dir {
            !m.is_dir()
        } else {
            !m.is_file() || m.nlink() != 1
        }
    {
        return Err(Unsafe);
    }
    Ok(())
}
fn options() -> OpenOptions {
    let mut o = OpenOptions::new();
    o.read(true)
        .custom_flags((rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32)
        .mode(0o600);
    o
}
pub fn write_new(path: &Path, bytes: &[u8]) -> Result<()> {
    no_links(path)?;
    let mut f = options().write(true).create_new(true).open(path)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(())
}
fn read(path: &Path, private: bool) -> Result<Secret> {
    no_links(path)?;
    let f = options().open(path)?;
    let m = f.metadata()?;
    if private {
        check(&m, false)?
    }
    if !m.is_file() || m.len() > 16384 {
        return Err(Invalid);
    }
    let mut b = Zeroizing::new(Vec::new());
    f.take(16385).read_to_end(&mut b)?;
    if b.len() > 16384 {
        return Err(Invalid);
    }
    Ok(b)
}
pub fn reader(path: &Path) -> Result<FileKey> {
    FileKey::from_pem(std::str::from_utf8(&read(path, true)?).map_err(|_| Invalid)?)
}
pub fn public(path: &Path) -> Result<Vec<u8>> {
    public_pem(std::str::from_utf8(&read(path, false)?).map_err(|_| Invalid)?)
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Recipient {
    pub public: String,
    pub wrapped: String,
    pub verified: bool,
}
impl Recipient {
    pub fn new(
        pk: &[u8],
        master: &FileKey,
        id: Uuid,
        gen_id: Uuid,
        verified: bool,
    ) -> Result<Self> {
        let ctx = slot_context(id, gen_id, pk);
        Ok(Self {
            public: encode(pk),
            wrapped: encode(&seal(pk, ctx.as_bytes(), &master.secret())?),
            verified,
        })
    }
}
pub fn slot_context(id: Uuid, g: Uuid, pk: &[u8]) -> String {
    format!("slot/v1/{id}/{g}/{}", fingerprint(pk))
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Header {
    pub version: u8,
    pub id: Uuid,
    pub generation: Uuid,
    pub revision: u64,
    pub enabled: bool,
    pub master: String,
    pub index_key: String,
    pub recipients: Vec<Recipient>,
}
impl Header {
    pub fn master_key(&self, reader: &dyn KeyProvider) -> Result<FileKey> {
        let pk = reader.public();
        let r = self
            .recipients
            .iter()
            .find(|r| r.public == encode(&pk))
            .ok_or(Denied)?;
        let ctx = slot_context(self.id, self.generation, &pk);
        let key = FileKey::from_bytes(&reader.open(ctx.as_bytes(), &decode(&r.wrapped)?)?)?;
        if encode(&key.public()) != self.master {
            return Err(Denied);
        }
        Ok(key)
    }
}

pub struct Store<'a> {
    pub header: Header,
    pub key: Secret,
    pub dir: PathBuf,
    table: Table<'a, &'static str, &'static [u8]>,
    pub dirty: bool,
    pub reset: bool,
}
fn db_err<E>(_: E) -> super::Error {
    Unavailable
}
fn slot(dir: &Path, g: Uuid) -> PathBuf {
    dir.join(format!("meta-{g}"))
}
pub fn write_slot(dir: &Path, g: Uuid, key: &[u8]) -> Result<()> {
    write_new(&slot(dir, g), key)?;
    File::open(dir)?.sync_all()?;
    Ok(())
}
fn raw_get(table: &Table<&str, &[u8]>, name: &str) -> Result<Option<Vec<u8>>> {
    let Some(value) = table.get(name).map_err(db_err)? else {
        return Ok(None);
    };
    let b = value.value();
    if b.len() > 8 * 1024 * 1024 {
        return Err(Invalid);
    }
    Ok(Some(b.to_vec()))
}
impl Store<'_> {
    pub fn index(&self, bytes: &[u8]) -> Result<String> {
        use hmac::{Hmac, KeyInit, Mac};
        let key = Zeroizing::new(decode(&self.header.index_key)?);
        let mut mac = Hmac::<sha2::Sha256>::new_from_slice(&key).map_err(|_| Invalid)?;
        mac.update(bytes);
        Ok(encode(&mac.finalize().into_bytes()))
    }
    pub fn get<T: DeserializeOwned>(&self, name: &str) -> Result<Option<T>> {
        let Some(b) = raw_get(&self.table, name)? else {
            return Ok(None);
        };
        Ok(Some(serde_json::from_slice(&unlock(
            &self.key,
            name.as_bytes(),
            &b,
        )?)?))
    }
    pub fn put<T: Serialize>(&mut self, name: &str, value: &T) -> Result<()> {
        let plain = Zeroizing::new(serde_json::to_vec(value)?);
        if plain.len() > 8 * 1024 * 1024 - 40 {
            return Err(Invalid);
        }
        let b = lock(&self.key, name.as_bytes(), &plain)?;
        self.table.insert(name, b.as_slice()).map_err(db_err)?;
        self.dirty = true;
        Ok(())
    }
    pub fn keys(&self, prefix: &str) -> Result<Vec<String>> {
        let mut keys = vec![];
        for item in self.table.range(prefix..).map_err(db_err)? {
            let (k, _) = item.map_err(db_err)?;
            if !k.value().starts_with(prefix) {
                break;
            }
            keys.push(k.value().to_owned());
        }
        Ok(keys)
    }
    pub fn remove(&mut self, name: &str) -> Result<()> {
        self.table.remove(name).map_err(db_err)?;
        self.dirty = true;
        Ok(())
    }
    pub fn replace_key(&mut self, new: Secret) -> Result<()> {
        for name in self.keys("")? {
            if matches!(name.as_str(), "generation" | "header") {
                continue;
            }
            let raw = raw_get(&self.table, &name)?.ok_or(Invalid)?;
            let plain = unlock(&self.key, name.as_bytes(), &raw)?;
            let encrypted = lock(&new, name.as_bytes(), &plain)?;
            self.table
                .insert(name.as_str(), encrypted.as_slice())
                .map_err(db_err)?;
        }
        write_slot(&self.dir, self.header.generation, &new)?;
        self.key = new;
        self.dirty = true;
        Ok(())
    }
    fn finish(mut self) -> Result<()> {
        self.header.revision = self.header.revision.checked_add(1).ok_or(Invalid)?;
        self.table
            .insert("generation", self.header.generation.as_bytes().as_slice())
            .map_err(db_err)?;
        let body = lock(&self.key, b"header", &serde_json::to_vec(&self.header)?)?;
        self.table
            .insert("header", body.as_slice())
            .map_err(db_err)?;
        Ok(())
    }
}

fn database(dir: &Path, create: bool) -> Result<Database> {
    check(&fs::symlink_metadata(dir)?, true)?;
    let path = dir.join("vault.redb");
    let file = options().write(true).create_new(create).open(path)?;
    let m = file.metadata()?;
    check(&m, false)?;
    if !create && m.len() == 0 {
        return Err(Invalid);
    }
    Database::builder()
        .set_cache_size(8 * 1024 * 1024)
        .create_with_backend(redb::backends::FileBackend::new(file))
        .map_err(db_err)
}
pub fn init(pk: &[u8]) -> Result<()> {
    let dir = root()?;
    let parent = dir.parent().ok_or(Unsafe)?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(parent)?;
    if dir.try_exists()? {
        return Err(Conflict);
    }
    let temp = tempfile::Builder::new()
        .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700))
        .tempdir_in(parent)?;
    let id = Uuid::new_v4();
    let generation = Uuid::new_v4();
    let master = FileKey::generate()?;
    let header = Header {
        version: 1,
        id,
        generation,
        revision: 0,
        enabled: true,
        master: encode(&master.public()),
        index_key: encode(&random(32)?),
        recipients: vec![Recipient::new(pk, &master, id, generation, false)?],
    };
    let key = random(32)?;
    write_slot(temp.path(), generation, &key)?;
    write_new(&temp.path().join("lock"), &[])?;
    {
        let db = database(temp.path(), true)?;
        let tx = db.begin_write().map_err(db_err)?;
        let table = tx.open_table(DATA).map_err(db_err)?;
        Store {
            header,
            key,
            table,
            dir: temp.path().to_owned(),
            dirty: true,
            reset: false,
        }
        .finish()?;
        tx.commit().map_err(db_err)?;
    }
    File::open(temp.path())?.sync_all()?;
    fs::rename(temp.path(), &dir)?;
    File::open(parent)?.sync_all()?;
    Ok(())
}
pub fn transaction<T>(operation: impl FnOnce(&mut Store) -> Result<T>) -> Result<T> {
    let dir = root()?;
    if !dir.try_exists()? {
        return Err(Unconfigured);
    }
    check(&fs::symlink_metadata(&dir)?, true)?;
    let guard = options().write(true).open(dir.join("lock"))?;
    check(&guard.metadata()?, false)?;
    let start = Instant::now();
    loop {
        match guard.try_lock() {
            Ok(()) => break,
            Err(std::fs::TryLockError::WouldBlock)
                if start.elapsed() < Duration::from_millis(750) =>
            {
                std::thread::sleep(Duration::from_millis(10))
            }
            _ => return Err(Conflict),
        }
    }
    if guard.metadata()?.ino() != fs::symlink_metadata(dir.join("lock"))?.ino() {
        return Err(Conflict);
    }
    let db = database(&dir, false)?;
    let tx = db.begin_write().map_err(db_err)?;
    let table = tx.open_table(DATA).map_err(db_err)?;
    let g =
        Uuid::from_slice(&raw_get(&table, "generation")?.ok_or(Invalid)?).map_err(|_| Invalid)?;
    let key = read(&slot(&dir, g), true)?;
    let header: Header = serde_json::from_slice(&unlock(
        &key,
        b"header",
        &raw_get(&table, "header")?.ok_or(Invalid)?,
    )?)?;
    if header.version != 1 {
        return Err(Incompatible);
    }
    if header.generation != g || header.recipients.is_empty() {
        return Err(Invalid);
    }
    if cleanup_slots(&dir, Some(g)).is_err() {
        eprintln!("Vault key cleanup incomplete.")
    }
    let mut s = Store {
        header,
        key,
        dir: dir.clone(),
        table,
        dirty: false,
        reset: false,
    };
    let answer = operation(&mut s)?;
    let active = s.header.generation;
    if s.reset {
        drop(s);
        drop(tx);
        drop(db);
        // Detach under the lock first. Only remove known managed files.
        let retired = dir.with_file_name(format!("retired-{}", Uuid::new_v4()));
        fs::rename(&dir, &retired)?;
        if retire(&retired).is_err() {
            eprintln!("Vault reset committed. Retired file cleanup incomplete.")
        }
    } else if s.dirty {
        s.finish()?;
        tx.commit().map_err(db_err)?;
        if active != g && fs::remove_file(slot(&dir, g)).is_err() {
            eprintln!("Vault rotation committed. Previous key cleanup incomplete.")
        }
    }
    Ok(answer)
}
fn retire(dir: &Path) -> Result<()> {
    for name in ["vault.redb", "lock"] {
        fs::remove_file(dir.join(name))?;
    }
    cleanup_slots(dir, None)?;
    fs::remove_dir(dir)?;
    Ok(())
}
fn cleanup_slots(dir: &Path, active: Option<Uuid>) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        if let Some(id) = name
            .to_str()
            .and_then(|n| n.strip_prefix("meta-"))
            .and_then(|n| n.parse::<Uuid>().ok())
            && Some(id) != active
            && entry.path() == slot(dir, id)
        {
            check(&entry.metadata()?, false)?;
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::{bb, maintenance::Scope};
    use serde_json::json;
    use std::collections::HashSet;

    #[test]
    fn partial_cleanup_fences_audit_and_withholds_remaining_context() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let db = Database::create(temp.path().join("test")).map_err(db_err)?;
        let tx = db.begin_write().map_err(db_err)?;
        let id = Uuid::new_v4();
        let mut s = Store {
            header: Header {
                version: 1,
                id,
                generation: Uuid::new_v4(),
                revision: 1,
                enabled: true,
                master: encode(&FileKey::generate()?.public()),
                index_key: encode(&random(32)?),
                recipients: vec![],
            },
            key: random(32)?,
            dir: temp.path().to_owned(),
            dirty: false,
            reset: false,
            table: tx.open_table(DATA).map_err(db_err)?,
        };
        let batch = Uuid::new_v4();
        let mut target = json!({"vault":id,"thread":"test","index":0});
        let issues=[1,4].map(|start|json!({"seq":7,"kind":"token","location":{"eventId":"e","source":"Message","start":start,"end":start+2,"size":8,"line":1}}));
        let page = json!({"issues":issues,"history":[],"decisions":[["[7,\"token\",\"e\",1,3]","once"],["[7,\"token\",\"e\",4,6]",7]]});
        bb::dispatch(
            &mut s,
            "bb.stage",
            json!({"target":target,"batch":batch,"page":page,"events":[]}),
        )?;
        target["index"] = json!(1);
        let version = bb::dispatch(
            &mut s,
            "bb.commit",
            json!({"target":target,"batch":batch,"tip":7,"backfill":false,"report":{"cursor":7,"incomplete":false}}),
        )?;
        target["index"] = json!(0);
        let old = bb::dispatch(&mut s, "bb.get", target.clone())?;
        let mut stale = target.clone();
        stale["version"] = version;
        let mut ids = HashSet::new();
        for k in s.keys("m:")? {
            let r: crate::vault::Record = s.get(&k)?.ok_or(Invalid)?;
            if r.start == 1 {
                ids.insert(r.id);
            }
        }
        let scope = Scope::Before(now()?);
        bb::cleanup(&mut s, &scope, &ids, true)?;
        crate::vault::maintenance::purge(&mut s, &ids)?;
        let current = bb::dispatch(&mut s, "bb.get", target)?;
        assert_ne!(current["epoch"], old["epoch"]);
        assert_eq!(current["page"]["withheld"], json!([7]));
        assert_eq!(current["page"]["issues"][0]["location"]["start"], 4);
        assert_eq!(
            current["page"]["decisions"],
            json!([["[7,\"token\",\"e\",4,6]", 7]])
        );
        assert!(
            bb::dispatch(
                &mut s,
                "bb.stage",
                json!({"target":stale,"batch":batch,"page":page,"events":[]})
            )
            .is_err()
        );
        Ok(())
    }
}
