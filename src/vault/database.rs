//! Byte rows in a single transaction. Only the adapter knows the database engine.
use super::{Error::*, Result, files, program::Program};
use redb::{Database, ReadableTable, Table, TableDefinition};
use std::fs;
use std::os::unix::fs::DirBuilderExt;
use std::path::Path;

pub const MAX_ROW: usize = 8 * 1024 * 1024;

pub trait Rows {
    fn get(&self, key: &str) -> Result<Option<Vec<u8>>>;
    fn put(&mut self, key: &str, value: &[u8]) -> Result<()>;
    fn remove(&mut self, key: &str) -> Result<()>;
    fn keys(&self, prefix: &str) -> Result<Vec<String>>;
}

// An error always aborts. The boolean requests durable publication on success.
pub fn transact<T>(
    dir: &Path,
    program: Option<&Path>,
    create: bool,
    operation: impl FnOnce(&mut dyn Rows) -> Result<(T, bool)>,
) -> Result<T> {
    if let Some(program) = program {
        let data = dir.join("data");
        if create {
            fs::DirBuilder::new().mode(0o700).create(&data)?;
        }
        files::check(&fs::symlink_metadata(&data)?, true)?;
        let mut rows = Program::begin(program, &data, create)?;
        let (answer, commit) = operation(&mut rows)?;
        rows.finish(commit)?;
        return Ok(answer);
    }

    let file = files::options()
        .write(true)
        .create_new(create)
        .open(dir.join("vault.redb"))?;
    let m = file.metadata()?;
    files::check(&m, false)?;
    if !create && m.len() == 0 {
        return Err(Invalid);
    }
    let db = Database::builder()
        .set_cache_size(MAX_ROW)
        .create_with_backend(redb::backends::FileBackend::new(file))
        .map_err(db_err)?;
    let tx = db.begin_write().map_err(db_err)?;
    let (answer, commit) = operation(&mut Local(tx.open_table(DATA).map_err(db_err)?))?;
    if commit {
        tx.commit().map_err(db_err)?;
    }
    Ok(answer)
}

fn db_err<E>(_: E) -> super::Error {
    Unavailable
}

const DATA: TableDefinition<&str, &[u8]> = TableDefinition::new("vault_v1");
struct Local<'tx>(Table<'tx, &'static str, &'static [u8]>);

impl Rows for Local<'_> {
    fn get(&self, key: &str) -> Result<Option<Vec<u8>>> {
        let Some(value) = self.0.get(key).map_err(db_err)? else {
            return Ok(None);
        };
        let b = value.value();
        if b.len() > MAX_ROW {
            return Err(Invalid);
        }
        Ok(Some(b.to_vec()))
    }

    fn put(&mut self, key: &str, value: &[u8]) -> Result<()> {
        self.0.insert(key, value).map_err(db_err)?;
        Ok(())
    }

    fn remove(&mut self, key: &str) -> Result<()> {
        self.0.remove(key).map_err(db_err)?;
        Ok(())
    }

    fn keys(&self, prefix: &str) -> Result<Vec<String>> {
        let mut keys = vec![];
        for item in self.0.range(prefix..).map_err(db_err)? {
            let (k, _) = item.map_err(db_err)?;
            if !k.value().starts_with(prefix) {
                break;
            }
            keys.push(k.value().to_owned());
        }
        Ok(keys)
    }
}
