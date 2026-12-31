//! Only a missing section may select the existing account vault.
use super::{Error::*, Result, files, protection::Protection};
use serde::{Deserialize, Deserializer, Serialize, de::IntoDeserializer};
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Backend {
    #[default]
    Redb,
    Program,
}

// TOML can also decode unit variants from tables. Only accept scalar names.
fn scalar<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> std::result::Result<T, D::Error> {
    T::deserialize(String::deserialize(input)?.into_deserializer())
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Storage {
    store: String,
    #[serde(default, deserialize_with = "scalar")]
    backend: Backend,
    program: Option<String>,
    #[serde(default, deserialize_with = "scalar")]
    protection: Protection,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    version: u8,
    id: Uuid,
    config: Storage,
}

pub struct Target {
    pub dir: PathBuf,
    storage: Option<Storage>,
}

impl Target {
    pub fn resolve() -> Result<Self> {
        let storage = crate::composition::storage::<Storage>().map_err(|_| Invalid)?;
        let home = PathBuf::from(std::env::var_os("HOME").ok_or(Unsafe)?);
        if !home.is_absolute() {
            return Err(Unsafe);
        }
        let account = home.canonicalize()?.join(".config/ai-privacy-guard");
        let dir = match &storage {
            None => account.join("vault"),
            Some(s) => {
                let id = s.store.as_bytes();
                if id.len() > 64
                    || !id.first().is_some_and(u8::is_ascii_alphanumeric)
                    || !id.iter().all(|c| {
                        c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'_' | b'-')
                    })
                {
                    return Err(Invalid);
                }
                match (&s.backend, &s.program) {
                    (Backend::Redb, None) => {}
                    (Backend::Program, Some(p))
                        if Path::new(p).is_absolute()
                            && p.len() <= 4096
                            && !p.chars().any(char::is_control) => {}
                    _ => return Err(Invalid),
                }
                account.join("stores").join(&s.store)
            }
        };
        files::no_links(&dir)?;
        Ok(Self { dir, storage })
    }

    pub fn protection(&self) -> Protection {
        self.storage
            .as_ref()
            .map(|s| s.protection)
            .unwrap_or_default()
    }

    pub fn program(&self) -> Option<&Path> {
        self.storage.as_ref()?.program.as_deref().map(Path::new)
    }

    pub fn confirm_plaintext(&self, confirm: &str) -> Result<()> {
        if self.protection() != Protection::Plaintext
            || self.storage.as_ref().is_none_or(|s| s.store != confirm)
        {
            return Err(Denied);
        }
        Ok(())
    }

    pub fn bind(self, temp: &Path, id: Uuid) -> Result<()> {
        if let Some(config) = self.storage {
            let bytes = serde_json::to_vec(&Binding {
                version: 1,
                id,
                config,
            })?;
            files::write_new(&temp.join("binding"), &bytes)?;
        }
        Ok(())
    }

    // Reject a replacement before starting it or opening either database.
    pub fn check_binding(&self) -> Result<Option<Uuid>> {
        let Some(config) = &self.storage else {
            return Ok(None);
        };
        let bytes = files::read(&self.dir.join("binding"), true)?;
        let binding: Binding = serde_json::from_slice(&bytes)?;
        if binding.version != 1 || &binding.config != config || binding.id.is_nil() {
            return Err(Incompatible);
        }
        Ok(Some(binding.id))
    }
}
