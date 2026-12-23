//! Only the personal configuration can opt into a mutable policy source.
use super::git;
use crate::gitleaks::Rules;
use crate::scanner::{PolicySource, Scanner, Weak};
use crate::tuning::{Effective, Ignore, Profiles};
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
    git: Option<ProjectPolicy>,
    #[serde(default)]
    gitleaks_rules: Rules,
    #[serde(default)]
    ignore: Ignore,
    #[serde(default)]
    profiles: Profiles,
}

pub struct Local {
    root: PathBuf,
    source: PolicySource,
    personal: Weak,
    trusted_blob: Option<String>,
    profiles: Profiles,
    personal_count: usize,
    gitleaks_rules: Rules,
}

#[derive(Serialize)]
pub struct Selection {
    source: PolicySource,
    personal: Weak,
    shared: Option<Weak>,
    blob: Option<String>,
    trusted: bool,
    pub effective: Weak,
    pub profiles: Effective,
    pending_tuning: bool,
    #[serde(skip)]
    pub gitleaks_rules: Rules,
}

fn worktree(root: &Path) -> Result<Option<(String, Shared)>, ()> {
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
    Ok(Some((super::digest(raw.as_bytes())?, policy)))
}

impl Selection {
    pub fn needs_trust(&self) -> bool {
        self.pending_tuning || self.shared.is_some_and(|weak| weak < self.effective)
    }
}

fn read_policy(tree: Option<&str>) -> Result<Option<(String, Shared)>, ()> {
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
    Ok(Some((id.to_string(), policy)))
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
            profiles: scanner.profiles,
            personal_count: scanner.ignore.len(),
            gitleaks_rules: scanner.gitleaks_rules.clone(),
        })
    }

    pub fn resolve(&self, tree: Option<&str>) -> Result<Selection, ()> {
        let policy = match self.source {
            PolicySource::Snapshot => read_policy(tree),
            PolicySource::Worktree => worktree(&self.root),
        }.inspect_err(|_| {
            eprintln!("Privacy Guard could not read {FILE}. Expected a regular TOML file up to 16 KiB with valid [git], [ignore], [profiles] or [gitleaks_rules] settings.");
        })?;
        let (blob, shared_policy) = policy.unzip();
        let trusted =
            self.source == PolicySource::Snapshot && blob.is_some() && self.trusted_blob == blob;
        let apply = trusted || self.source == PolicySource::Worktree;
        let mut pending_tuning = false;
        let mut profiles = self.profiles.personal(self.personal_count);
        let mut shared = None;
        let mut gitleaks_rules = self.gitleaks_rules.clone();
        if let Some(policy) = shared_policy {
            shared = policy.git.map(|p| p.weak);
            let configured =
                self.profiles
                    .resolve(policy.profiles, &policy.ignore, self.personal_count)?;
            if apply {
                profiles = configured;
                gitleaks_rules.merge(policy.gitleaks_rules)?;
            } else {
                policy.gitleaks_rules.validate()?;
                pending_tuning = !policy.gitleaks_rules.is_empty()
                    || policy.ignore.len() > 0
                    || policy.profiles.model.is_some()
                    || policy.profiles.gitleaks.is_some();
            }
        }
        let personal = self.personal;
        let proposed = shared.unwrap_or(personal);
        let effective = if apply {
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
            profiles,
            pending_tuning,
            gitleaks_rules,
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
        // Validate the combined policy before changing an existing trust grant.
        local.trusted_blob = Some(id.to_owned());
        selection = local.resolve(None)?;
        if !selection.trusted {
            return Err(());
        }
        git(&["config", "--local", "--replace-all", TRUST, id])?;
    }
    let mut output = serde_json::to_value(&selection).map_err(|_| ())?;
    output["gitleaks_rules"] = selection.gitleaks_rules.summary();
    println!("{output}");
    Ok(0)
}
