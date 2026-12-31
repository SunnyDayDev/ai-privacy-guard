//! Per-process composition for the single-command CLI. Library callers
//! inject their dependencies directly and never read this selection.
use serde::{Deserialize, de::DeserializeOwned};
use std::fs::OpenOptions;
use std::io::{ErrorKind, Read};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const LIMIT: u64 = 64 * 1024;

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Modules {
    version: Option<u32>,
    configuration: Option<toml::Table>,
    inspection: Option<toml::Table>,
    storage: Option<toml::Table>,
}

impl Modules {
    fn read(path: &Path) -> Result<Self, ()> {
        use rustix::fs::OFlags;
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
            .open(path)
        {
            Ok(f) => f,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err(()),
        };
        let meta = file.metadata().map_err(|_| ())?;
        if !meta.is_file() || meta.len() > LIMIT {
            return Err(());
        }
        let mut raw = String::new();
        file.take(LIMIT + 1)
            .read_to_string(&mut raw)
            .map_err(|_| ())?;
        if raw.len() as u64 > LIMIT {
            return Err(());
        }
        let modules: Self = toml::from_str(&raw).map_err(|_| ())?;
        if modules.version.unwrap_or(1) != 1 {
            return Err(());
        }
        Ok(modules)
    }
}

pub fn account_dir() -> Result<PathBuf, ()> {
    let home = PathBuf::from(std::env::var_os("HOME").ok_or(())?);
    if !home.is_absolute() {
        return Err(());
    }
    Ok(home.join(".config/ai-privacy-guard"))
}

struct Selection {
    dir: PathBuf,
    profile: Option<String>,
    modules: Modules,
}

impl Selection {
    fn resolve(profile: Option<&str>) -> Result<Self, ()> {
        let mut dir = account_dir()?;
        if let Some(name) = profile {
            if name.len() > 64
                || !name
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            {
                return Err(());
            }
            for part in ["profiles", name] {
                dir.push(part);
                if !dir.symlink_metadata().map_err(|_| ())?.is_dir() {
                    return Err(());
                }
            }
        }
        Ok(Self {
            modules: Modules::read(&dir.join("modules.toml"))?,
            dir,
            profile: profile.map(str::to_owned),
        })
    }
}

// One immutable snapshot shared by all operations in this invocation.
// Resolve default settings lazily so an invalid detector configuration
// cannot prevent a hook from reporting incomplete coverage in notify mode.
static SELECTION: OnceLock<Result<Selection, ()>> = OnceLock::new();

pub fn select(name: &str) -> Result<(), ()> {
    SELECTION
        .set(Selection::resolve(Some(name)))
        .map_err(|_| ())
}

fn selected() -> Result<&'static Selection, ()> {
    SELECTION
        .get_or_init(|| Selection::resolve(None))
        .as_ref()
        .map_err(|_| ())
}

pub fn settings_dir() -> Result<PathBuf, ()> {
    Ok(selected()?.dir.clone())
}

pub fn profile() -> Result<Option<&'static str>, ()> {
    Ok(selected()?.profile.as_deref())
}

pub fn configuration<T: DeserializeOwned>() -> Result<Option<T>, ()> {
    decode(&selected()?.modules.configuration)
}

pub fn storage<T: DeserializeOwned>() -> Result<Option<T>, ()> {
    decode(&selected()?.modules.storage)
}

pub fn inspection<T: DeserializeOwned>() -> Result<Option<T>, ()> {
    decode(&selected()?.modules.inspection)
}

fn decode<T: DeserializeOwned>(value: &Option<toml::Table>) -> Result<Option<T>, ()> {
    value
        .clone()
        .map(|table| table.try_into().map_err(|_| ()))
        .transpose()
}
