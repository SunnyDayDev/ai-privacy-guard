//! Account-selected configuration adapters. Project policy has its own schema.
use super::{settings::Settings, transport};
use crate::composition;
use rustix::fs::OFlags;
use serde::{Deserialize, Serialize};
use std::{
    fs::OpenOptions,
    io::{ErrorKind, Read},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

const LIMIT: usize = 256 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(tag = "provider", rename_all = "lowercase", deny_unknown_fields)]
enum Source {
    Toml {},
    Json {},
    Program { program: PathBuf },
}

#[derive(Serialize)]
pub(super) struct Identity {
    profile: Option<String>,
    source: Source,
}

fn read(path: &Path, optional: bool) -> Result<String, ()> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(path)
    {
        Ok(file) => file,
        Err(e) if optional && e.kind() == ErrorKind::NotFound => return Ok(String::new()),
        Err(_) => return Err(()),
    };
    if !file.metadata().map_err(|_| ())?.is_file() {
        return Err(());
    }
    let mut raw = String::new();
    file.take(LIMIT as u64 + 1)
        .read_to_string(&mut raw)
        .map_err(|_| ())?;
    (raw.len() <= LIMIT).then_some(raw).ok_or(())
}

pub(super) fn load() -> Result<(Settings, Option<Identity>), ()> {
    let dir = composition::settings_dir()?;
    let profile = composition::profile()?.map(str::to_owned);
    let selection = composition::configuration::<Source>()?;
    let optional = selection.is_none() && profile.is_none();
    let source = selection.unwrap_or(Source::Toml {});
    let settings = match &source {
        Source::Toml {} => {
            toml::from_str(&read(&dir.join("config.toml"), optional)?).map_err(|_| ())?
        }
        Source::Json {} => json(read(&dir.join("config.json"), false)?.as_bytes(), false)?,
        Source::Program { program } => json(&transport::configuration(program, LIMIT)?, true)?,
    };
    let identity = (profile.is_some() || !matches!(source, Source::Toml {}))
        .then_some(Identity { profile, source });
    Ok((settings, identity))
}

// serde_json promotes integer overflow to f64. Check the original integer
// tokens in syntactically valid JSON, skipping strings and floating points.
fn validate_integers(bytes: &[u8]) -> Result<(), ()> {
    use std::sync::LazyLock;
    static TOKENS: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r#""(?:[^"\\]|\\.)*"|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?"#).unwrap()
    });
    let text = std::str::from_utf8(bytes).map_err(|_| ())?;
    for token in TOKENS.find_iter(text) {
        let value = token.as_str();
        if value.len() >= 19 && !value.starts_with('"') && !value.contains(['.', 'e', 'E']) {
            value.parse::<i64>().map_err(|_| ())?;
        }
    }
    Ok(())
}

// toml::Value rejects duplicate keys and null at any depth. Serde also
// accepts positional arrays for structs, so require objects explicitly.
fn json(bytes: &[u8], envelope: bool) -> Result<Settings, ()> {
    let mut value: toml::Value = serde_json::from_slice(bytes).map_err(|_| ())?;
    validate_integers(bytes)?;
    if envelope {
        let reply = value.as_table_mut().ok_or(())?;
        if reply.len() != 2 || reply.get("version").and_then(toml::Value::as_integer) != Some(1) {
            return Err(());
        }
        value = reply.remove("settings").ok_or(())?;
    }
    let table = value.as_table().ok_or(())?;
    for key in ["git", "profiles", "ignore", "gitleaks_rules"] {
        if table.get(key).is_some_and(|v| !v.is_table()) {
            return Err(());
        }
    }
    if let Some(projects) = value.get("git").and_then(|git| git.get("projects"))
        && !projects
            .as_table()
            .ok_or(())?
            .values()
            .all(toml::Value::is_table)
    {
        return Err(());
    }
    for key in ["rules", "allowlists"] {
        if let Some(rows) = value.get("gitleaks_rules").and_then(|rules| rules.get(key))
            && !rows.as_array().ok_or(())?.iter().all(toml::Value::is_table)
        {
            return Err(());
        }
    }
    // JSON decoding keeps unit enums string-only. A TOML deserializer would
    // also interpret objects such as {"strict":{}} as enum names.
    let settings = serde_json::to_value(value).map_err(|_| ())?;
    serde_json::from_value(settings).map_err(|_| ())
}

pub(crate) fn writable_toml() -> Result<(PathBuf, String), ()> {
    let source = composition::configuration::<Source>()?;
    if !matches!(source, None | Some(Source::Toml {})) {
        return Err(());
    }
    let path = composition::settings_dir()?.join("config.toml");
    // Keep setup's no-symlink rule even for a no-op edit. Check before
    // opening the old contents or preparing a temporary replacement.
    if path.ancestors().any(Path::is_symlink) {
        return Err(());
    }
    let raw = read(&path, source.is_none() && composition::profile()?.is_none())?;
    Ok((path, raw))
}

pub(super) fn with_autostart(raw: &str, enabled: bool) -> Result<String, ()> {
    #[derive(Deserialize)]
    struct Positions {
        daemon: Option<toml::Spanned<bool>>,
    }
    let settings: Settings = toml::from_str(raw).map_err(|_| ())?;
    settings.validate()?;
    let positions: Positions = toml::from_str(raw).map_err(|_| ())?;
    let mut updated = raw.to_owned();
    if let Some(flag) = positions.daemon {
        updated.replace_range(flag.span(), if enabled { "true" } else { "false" });
    } else if enabled {
        updated.insert_str(0, "daemon = true\n");
    }
    (updated.len() <= LIMIT).then_some(updated).ok_or(())
}
