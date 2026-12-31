use crate::git::git;
use clap::ValueEnum;
use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, PartialEq, ValueEnum)]
pub enum Target {
    Git,
    Codex,
    Claude,
}

fn read(path: &Path) -> Result<String, ()> {
    for p in path.ancestors() {
        if p.is_symlink() {
            return Err(());
        }
    }
    match fs::read_to_string(path) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        _ => Err(()),
    }
}
fn replace(path: &Path, old: &str, new: &str, executable: bool) -> Result<(), ()> {
    let parent = path.parent().ok_or(())?;
    fs::create_dir_all(parent).map_err(|_| ())?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|_| ())?;
    tmp.write_all(new.as_bytes()).map_err(|_| ())?;
    let mode = fs::metadata(path)
        .map(|m| m.permissions().mode() & 0o777)
        .unwrap_or(0o600);
    if executable {
        tmp.as_file()
            .set_permissions(fs::Permissions::from_mode(mode | 0o700))
            .map_err(|_| ())?
    }
    if read(path)? != old {
        return Err(());
    }
    tmp.persist(path).map_err(|_| ())?;
    Ok(())
}
fn binary() -> Result<String, ()> {
    let exe = std::env::current_exe().map_err(|_| ())?;
    if let Some(home) = std::env::var_os("HOME")
        && PathBuf::from(home).join(".local/bin/privacy-guard") == exe
    {
        return Ok(r#""$HOME/.local/bin/privacy-guard""#.to_string());
    }
    let raw = exe.to_str().ok_or(())?;
    if raw.contains(['\n', '\r']) {
        return Err(());
    }
    Ok(format!("'{}'", raw.replace('\'', "'\\''")))
}

#[derive(Clone, Copy, PartialEq, ValueEnum)]
pub enum Mode {
    Block,
    Notify,
}

fn home_dir() -> Result<PathBuf, ()> {
    let home = PathBuf::from(std::env::var_os("HOME").ok_or(())?);
    if !home.is_absolute() {
        return Err(());
    }
    // macOS temporary homes may use /var. Reject links below the home root.
    home.canonicalize().map_err(|_| ())
}

// Detector configuration errors must not change the selected response.
pub fn mode(update: Option<Mode>) -> Result<Mode, ()> {
    let path = home_dir()?.join(".config/ai-privacy-guard/mode");
    let old = read(&path)?;
    let current = match old.as_str() {
        "" if !path.exists() => Mode::Block,
        "block" | "block\n" => Mode::Block,
        "notify" | "notify\n" => Mode::Notify,
        _ => return Err(()),
    };
    if let Some(new) = update {
        replace(&path, &old, new.text(), false)?;
    }
    Ok(update.unwrap_or(current))
}

impl Mode {
    pub fn text(self) -> &'static str {
        match self {
            Self::Block => "block\n",
            Self::Notify => "notify\n",
        }
    }
}

// A label is display metadata. Require an exact match for all execution settings.
fn matches_registration(candidate: &Value, registration: &Value) -> bool {
    let Some(label) = candidate["hooks"][0].get("statusMessage") else {
        return candidate == registration;
    };
    let mut labeled = registration.clone();
    labeled["hooks"][0]["statusMessage"] = label.clone();
    candidate == &labeled
}

fn agent(host: &str, write: bool, global: bool) -> Result<bool, ()> {
    let file = match (host, global) {
        ("codex", _) => ".codex/hooks.json",
        (_, true) => ".claude/settings.json",
        (_, false) => ".claude/settings.local.json",
    };
    let location = if global {
        home_dir()?.join(file)
    } else {
        PathBuf::from(file)
    };
    let path = location.as_path();
    let old = read(path)?;
    let mut doc: Value = if old.is_empty() {
        json!({})
    } else {
        serde_json::from_str(&old).map_err(|_| ())?
    };
    let hooks = doc
        .as_object_mut()
        .ok_or(())?
        .entry("hooks")
        .or_insert(json!({}))
        .as_object_mut()
        .ok_or(())?;
    let mut changed = false;
    let exe = binary()?;
    for (event, label) in [
        ("UserPromptSubmit", "Privacy Guard · Checking prompt"),
        ("PreToolUse", "Privacy Guard · Checking tool input"),
        ("PostToolUse", "Privacy Guard · Checking tool output"),
    ] {
        let groups = hooks
            .entry(event)
            .or_insert(json!([]))
            .as_array_mut()
            .ok_or(())?;
        let command = format!("{exe} hook {host} {event}");
        let mut handler = json!({"type":"command","command":command,"timeout":20});
        if host == "claude" {
            handler["onFailure"] = json!("block")
        }
        let mut group = json!({"hooks":[handler]});
        if let Some(existing) = groups.iter_mut().find(|g| matches_registration(g, &group)) {
            let handler = &mut existing["hooks"][0];
            if write
                && handler["statusMessage"]
                    .as_str()
                    .is_none_or(|s| s.trim().is_empty())
            {
                handler["statusMessage"] = json!(label);
                changed = true;
            }
            continue;
        }
        group["hooks"][0]["statusMessage"] = json!(label);
        let suffix = format!(" hook {host} {event}");
        groups.retain(|g|!matches!(g["hooks"].as_array(),Some(list) if list.len()==1 && list[0]["command"].as_str().is_some_and(|s|s.ends_with(&suffix) && s.contains("privacy-guard'"))));
        // Codex tracks trust by position within each event.
        groups.push(group);
        changed = true;
    }
    if changed && write {
        replace(
            path,
            &old,
            &(serde_json::to_string_pretty(&doc).map_err(|_| ())? + "\n"),
            false,
        )?;
    }
    Ok(!changed || write)
}

fn git_hook(name: &str, stage: &str, write: bool) -> Result<&'static str, ()> {
    let cwd = std::env::current_dir().map_err(|_| ())?;
    if Path::new(git(&["rev-parse", "--show-toplevel"])?.trim_end()) != cwd {
        return Err(());
    }
    let dir = PathBuf::from(git(&["rev-parse", "--git-path", "hooks"])?.trim_end());
    if dir
        .components()
        .any(|c| c == std::path::Component::ParentDir)
        || (dir.is_absolute() && !dir.starts_with(&cwd))
    {
        return Err(());
    }
    let path = dir.join(name);
    let old = read(&path)?;
    let exe = binary()?;
    // Git's first push argument can be a URL. Only forward a simple remote
    // name, and keep it out of the argument list and the chained hook.
    let remote = if stage == "push" {
        r#"apg_target=$(printf '%s' "${2-}" | git hash-object --stdin) || exit 1
case "${1-}" in
    *[!A-Za-z0-9._-]*) apg_remote='' ;;
    *) apg_remote=${1-} ;;
esac
"#
    } else {
        ""
    };
    let command = if stage == "push" {
        format!("APG_PUSH_TARGET=\"$apg_target\" APG_PUSH_REMOTE=\"$apg_remote\" {exe} git push")
    } else {
        format!("{exe} git {stage}")
    };
    let managed = format!("# AI Privacy Guard v1\n{remote}{command} || exit $?\n");
    let executable = fs::metadata(&path).is_ok_and(|m| m.permissions().mode() & 0o100 != 0);
    let body = old.strip_prefix("#!/bin/sh\n").unwrap_or("");
    if executable && body.starts_with(&managed) {
        return Ok("installed");
    }
    // Both checks need stdin. Git sends text records, never NUL bytes.
    // A sentinel keeps command substitution from stripping final newlines.
    let chain = format!(
        r#"# AI Privacy Guard v1 (shared stdin)
apg_refs=$(cat && printf '.') || exit 1
apg_refs=${{apg_refs%.}}
{remote}printf '%s' "$apg_refs" | {command} || exit $?
printf '%s' "$apg_refs" | (
unset apg_refs apg_remote apg_target
"#
    );
    if stage == "push" && executable && body.starts_with(&chain) && body.ends_with("\n)\n") {
        return Ok("installed");
    }
    if stage == "push" && executable {
        let legacy = format!("# AI Privacy Guard v1\n{exe} git push || exit $?\n");
        let legacy_chain = chain
            .replace(remote, "")
            .replace(&command, &format!("{exe} git push"))
            .replace("unset apg_refs apg_remote apg_target", "unset apg_refs");
        if body == legacy || (body.starts_with(&legacy_chain) && body.ends_with("\n)\n")) {
            if write {
                let updated = if body == legacy {
                    managed
                } else {
                    body.replacen(&legacy_chain, &chain, 1)
                };
                replace(&path, &old, &format!("#!/bin/sh\n{updated}"), true)?;
            }
            return Ok(if write { "installed" } else { "outdated" });
        }
    }
    if !write {
        return Ok("missing");
    }
    if !old.is_empty()
        && (!old.starts_with("#!/bin/sh\n") || !executable || old.contains("# AI Privacy Guard"))
    {
        return Err(());
    }
    let new = if stage == "push" && !body.is_empty() {
        format!("#!/bin/sh\n{chain}{body}\n)\n")
    } else {
        format!("#!/bin/sh\n{managed}{body}")
    };
    replace(&path, &old, &new, true)?;
    Ok("installed")
}

pub fn set_autostart(enabled: bool) -> Result<(), ()> {
    let (path, old) = crate::scanner::writable_toml()?;
    let new = crate::scanner::Scanner::with_autostart(&old, enabled)?;
    if old != new {
        replace(&path, &old, &new, false)?;
    }
    Ok(())
}

pub fn daemon_status() -> Value {
    let autostart = crate::scanner::Scanner::load().ok().map(|s| s.autostart());
    daemon_status_with(autostart)
}

pub fn daemon_status_with(autostart: Option<bool>) -> Value {
    json!({"daemon": crate::daemon::state(), "autostart": autostart})
}

pub fn configure(targets: &[Target], global: bool) -> Result<u8, ()> {
    if global && targets.contains(&Target::Git) {
        return Err(());
    }
    let mut status = if targets.is_empty() {
        daemon_status()
    } else {
        json!({})
    };
    let mut failed = false;
    for (name, target) in [
        ("codex", Target::Codex),
        ("claude", Target::Claude),
        ("pre-commit", Target::Git),
        ("post-commit", Target::Git),
        ("pre-push", Target::Git),
    ] {
        if global && target == Target::Git {
            continue;
        }
        let write = targets.contains(&target);
        let result = match target {
            Target::Git => git_hook(
                name,
                match name {
                    "pre-commit" => "staged",
                    "post-commit" => "post-commit",
                    _ => "push",
                },
                write,
            ),
            _ => agent(name, write, global)
                .map(|present| if present { "installed" } else { "missing" }),
        };
        status[name] = json!(match result {
            Ok(state) => state,
            Err(()) => {
                failed |= write;
                "conflict"
            }
        });
    }
    println!("{status}");
    Ok(if failed { 2 } else { 0 })
}
