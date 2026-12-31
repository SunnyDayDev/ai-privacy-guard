//! One account lock per selected store. Metadata keys stay outside the backend.
use super::{
    Error::*,
    Result,
    crypto::*,
    database::{self, Rows},
    files::{acquire, check, read, write_new},
    protection::{Header, Protection},
    selection::Target,
};
use serde::{Serialize, de::DeserializeOwned};
use std::fs::{self, File};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use zeroize::Zeroizing;

pub fn now() -> Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Unavailable)?
        .as_secs())
}
pub struct Store<'a> {
    pub header: Header,
    pub protection: Protection,
    key: Secret,
    dir: &'a Path,
    table: &'a mut dyn Rows,
    pub dirty: bool,
    pub reset: bool,
}
fn slot(dir: &Path, g: Uuid) -> PathBuf {
    dir.join(format!("meta-{g}"))
}
fn write_slot(dir: &Path, g: Uuid, key: &[u8]) -> Result<()> {
    write_new(&slot(dir, g), key)?;
    File::open(dir)?.sync_all()?;
    Ok(())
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
        let Some(b) = self.table.get(name)? else {
            return Ok(None);
        };
        Ok(Some(serde_json::from_slice(&self.protection.open(
            &self.key,
            name.as_bytes(),
            &b,
        )?)?))
    }
    pub fn put<T: Serialize>(&mut self, name: &str, value: &T) -> Result<()> {
        let plain = Zeroizing::new(serde_json::to_vec(value)?);
        if plain.len() > database::MAX_ROW - 40 {
            return Err(Invalid);
        }
        let b = self.protection.wrap(&self.key, name.as_bytes(), &plain)?;
        self.table.put(name, &b)?;
        self.dirty = true;
        Ok(())
    }
    pub fn keys(&self, prefix: &str) -> Result<Vec<String>> {
        self.table.keys(prefix)
    }
    pub fn remove(&mut self, name: &str) -> Result<()> {
        self.table.remove(name)?;
        self.dirty = true;
        Ok(())
    }
    pub fn replace_key(&mut self, new: Secret) -> Result<()> {
        self.protection.require_encrypted()?;
        for name in self.keys("")? {
            if matches!(name.as_str(), "generation" | "header") {
                continue;
            }
            let raw = self.table.get(&name)?.ok_or(Invalid)?;
            let plain = self.protection.open(&self.key, name.as_bytes(), &raw)?;
            let encrypted = self.protection.wrap(&new, name.as_bytes(), &plain)?;
            self.table.put(&name, &encrypted)?;
        }
        write_slot(self.dir, self.header.generation, &new)?;
        self.key = new;
        self.dirty = true;
        Ok(())
    }
    fn finish(mut self) -> Result<()> {
        self.header.revision = self.header.revision.checked_add(1).ok_or(Invalid)?;
        self.table
            .put("generation", self.header.generation.as_bytes())?;
        let plain = Zeroizing::new(serde_json::to_vec(&self.header)?);
        self.table.put(
            "header",
            &self.protection.wrap(&self.key, b"header", &plain)?,
        )
    }
}

pub fn init(target: Target, pk: Option<&[u8]>) -> Result<serde_json::Value> {
    let dir = target.dir.clone();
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
    let protection = target.protection();
    let header = protection.provision(pk)?;
    let id = header.id;
    let key = random(32)?;
    write_slot(temp.path(), header.generation, &key)?;
    write_new(&temp.path().join("lock"), &[])?;
    let status = database::transact(temp.path(), target.program(), true, |table| {
        let s = Store {
            header,
            key,
            protection,
            table,
            dir: temp.path(),
            dirty: true,
            reset: false,
        };
        let status = super::status(&s)?;
        s.finish()?;
        Ok((status, true))
    })?;
    target.bind(temp.path(), id)?;
    File::open(temp.path())?.sync_all()?;
    fs::rename(temp.path(), &dir)?;
    File::open(parent)?.sync_all()?;
    Ok(status)
}

pub fn transaction<T>(operation: impl FnOnce(&mut Store) -> Result<T>) -> Result<T> {
    let target = Target::resolve()?;
    let dir = &target.dir;
    let _guard = acquire(dir)?;
    let expected = target.check_binding()?;
    let protection = target.protection();
    let (answer, reset, previous, active) =
        database::transact(dir, target.program(), false, |table| {
            let g =
                Uuid::from_slice(&table.get("generation")?.ok_or(Invalid)?).map_err(|_| Invalid)?;
            let key = read(&slot(dir, g), true)?;
            if key.len() != 32 {
                return Err(Invalid);
            }
            let header: Header = serde_json::from_slice(&protection.open(
                &key,
                b"header",
                &table.get("header")?.ok_or(Invalid)?,
            )?)?;
            protection.validate(&header)?;
            if header.generation != g || expected.is_some_and(|id| id != header.id) {
                return Err(Invalid);
            }
            if cleanup_slots(dir, Some(g)).is_err() {
                eprintln!("Vault key cleanup incomplete.")
            }
            let mut s = Store {
                header,
                key,
                protection,
                dir,
                table,
                dirty: false,
                reset: false,
            };
            let answer = operation(&mut s)?;
            let active = s.header.generation;
            let reset = s.reset;
            let commit = s.dirty && !reset;
            if commit {
                s.finish()?;
            }
            Ok(((answer, reset, g, active), commit))
        })?;
    if reset {
        // Detach under the lock. Retired directories cannot be selected by name.
        let retired = dir.with_file_name(format!(".retired-{}", Uuid::new_v4()));
        fs::rename(dir, &retired)?;
        if retire(&retired, expected.is_some(), target.program().is_some()).is_err() {
            eprintln!("Vault reset committed. Retired file cleanup incomplete.")
        }
    } else if active != previous && fs::remove_file(slot(dir, previous)).is_err() {
        eprintln!("Vault rotation committed. Previous key cleanup incomplete.")
    }
    Ok(answer)
}

fn retire(dir: &Path, named: bool, external: bool) -> Result<()> {
    if named {
        fs::remove_file(dir.join("binding"))?;
    }
    if external {
        fs::remove_dir_all(dir.join("data"))?;
    } else {
        fs::remove_file(dir.join("vault.redb"))?;
    }
    fs::remove_file(dir.join("lock"))?;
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
        database::transact(temp.path(), None, true, |table| {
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
                dir: temp.path(),
                protection: Protection::Encrypted,
                dirty: false,
                reset: false,
                table,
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
            Ok(((), false))
        })
    }
}
