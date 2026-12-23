//! Only the personal configuration can opt into a mutable policy source.
use super::git;
use crate::scanner::{PolicySource, Scanner, Weak};
use serde::{Deserialize, Serialize};
use std::{
    fs::OpenOptions,
    io::{ErrorKind, Read},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectPolicy {
    weak: Weak,
}

const FILE: &str = ".ai-privacy-guard.toml";
const TRUST: &str = "privacyguard.trustedPolicy";
const MAX_BYTES: usize = 16 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Shared {
    git: ProjectPolicy,
}

pub struct Local {
    root: PathBuf,
    source: PolicySource,
    personal: Weak,
    trusted_blob: Option<String>,
}

#[derive(Serialize)]
pub struct Selection {
    source: PolicySource,
    personal: Weak,
    shared: Option<Weak>,
    blob: Option<String>,
    trusted: bool,
    pub effective: Weak,
}

fn worktree(root: &Path) -> Result<Option<(String, Weak)>, ()> {
    use rustix::fs::OFlags;
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(root.join(FILE))
    {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    if !file.metadata().map_err(|_| ())?.is_file() {
        return Err(());
    }
    let mut raw = String::new();
    file.take(MAX_BYTES as u64 + 1)
        .read_to_string(&mut raw)
        .map_err(|_| ())?;
    if raw.len() > MAX_BYTES {
        return Err(());
    }
    let policy: Shared = toml::from_str(&raw).map_err(|_| ())?;
    Ok(Some((super::digest(raw.as_bytes())?, policy.git.weak)))
}

impl Selection {
    pub fn needs_trust(&self) -> bool {
        self.shared.is_some_and(|weak| weak < self.effective)
    }
}

fn read_policy(tree: Option<&str>) -> Result<Option<(String, Weak)>, ()> {
    let entry = match tree {
        Some(tree) => git(&["ls-tree", "--full-tree", "-z", tree, "--", FILE])?,
        None => git(&[
            "ls-files",
            "--stage",
            "--full-name",
            "-z",
            "--",
            &format!(":(top,literal){FILE}"),
        ])?,
    };
    if entry.is_empty() {
        return Ok(None);
    }
    let (meta, path) = entry
        .strip_suffix('\0')
        .and_then(|line| line.split_once('\t'))
        .ok_or(())?;
    if path != FILE {
        return Err(()); // Multiple stages or a directory in place of the policy.
    }
    let fields = meta.split_whitespace().collect::<Vec<_>>();
    let id = match (tree, fields.as_slice()) {
        (Some(_), ["100644" | "100755", "blob", id]) => *id,
        (None, ["100644" | "100755", id, "0"]) => *id,
        _ => return Err(()),
    };
    let size = git(&["cat-file", "-s", id])?
        .trim()
        .parse::<usize>()
        .map_err(|_| ())?;
    if size > MAX_BYTES {
        return Err(());
    }
    let raw = git(&["cat-file", "blob", id])?;
    if raw.len() != size {
        return Err(());
    }
    let policy: Shared = toml::from_str(&raw).map_err(|_| ())?;
    Ok(Some((id.to_string(), policy.git.weak)))
}

impl Local {
    pub fn load(scanner: &Scanner) -> Result<Self, ()> {
        let root = git(&["rev-parse", "--show-toplevel"])?;
        let root = PathBuf::from(root.strip_suffix('\n').ok_or(())?);
        let (personal, source) = scanner.personal_policy(&root);
        let out = Command::new("git")
            .args(["config", "--local", "--no-includes", "--get", TRUST])
            .output()
            .map_err(|_| ())?;
        let trusted_blob = match out.status.code() {
            Some(0) => Some(
                String::from_utf8(out.stdout)
                    .map_err(|_| ())?
                    .trim()
                    .to_owned(),
            ),
            Some(1) => None,
            _ => return Err(()),
        };
        Ok(Self {
            root,
            source,
            personal,
            trusted_blob,
        })
    }

    pub fn resolve(&self, tree: Option<&str>) -> Result<Selection, ()> {
        let policy = match self.source {
            PolicySource::Snapshot => read_policy(tree),
            PolicySource::Worktree => worktree(&self.root),
        }.inspect_err(|_| {
            eprintln!("Privacy Guard could not read {FILE}. Expected a regular TOML file up to 16 KiB with only [git] weak.");
        })?;
        let (blob, shared) = policy.unzip();
        let trusted =
            self.source == PolicySource::Snapshot && blob.is_some() && self.trusted_blob == blob;
        let personal = self.personal;
        let proposed = shared.unwrap_or(personal);
        let effective = if trusted || self.source == PolicySource::Worktree {
            proposed
        } else {
            personal.max(proposed)
        };
        Ok(Selection {
            source: self.source,
            personal,
            shared,
            blob,
            trusted,
            effective,
        })
    }
}

pub fn show(trust: Option<&str>, revoke: bool) -> Result<u8, ()> {
    let scanner = Scanner::load()?;
    let mut local = Local::load(&scanner)?;
    if revoke && local.trusted_blob.is_some() {
        git(&["config", "--local", "--unset-all", TRUST])?;
        local.trusted_blob = None;
    }
    let mut selection = local.resolve(None)?;
    if let Some(id) = trust {
        if local.source == PolicySource::Worktree {
            eprintln!("Explicit worktree mode already applies the on-disk setting.");
            return Err(());
        }
        if selection.blob.as_deref() != Some(id) {
            eprintln!(
                "Policy ID does not match the index. Run 'privacy-guard git policy' and review the current setting."
            );
            return Err(());
        }
        git(&["config", "--local", "--replace-all", TRUST, id])?;
        selection = Local::load(&scanner)?.resolve(None)?;
    }
    println!("{}", serde_json::to_string(&selection).map_err(|_| ())?);
    Ok(0)
}
