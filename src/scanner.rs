use crate::domain::{self, Decision, Finding};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::Duration,
};
use wait_timeout::ChildExt;

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scanner {
    daemon: Option<toml::Spanned<bool>>,
    worker: Option<PathBuf>,
    git_worker: Option<PathBuf>,
    gitleaks: Option<PathBuf>,
    #[serde(default)]
    git: GitPolicy,
}

#[derive(Clone, Copy, Default, Deserialize, serde::Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Weak {
    Report,
    #[default]
    Review,
    Block,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct GitPolicy {
    #[serde(default)]
    weak: Weak,
    #[serde(default)]
    policy_source: PolicySource,
    #[serde(default)]
    projects: HashMap<PathBuf, PersonalOverride>,
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PolicySource {
    #[default]
    Snapshot,
    Worktree,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PersonalOverride {
    weak: Option<Weak>,
    policy_source: Option<PolicySource>,
}

fn git_decision(hit: &Hit, weak: Weak) -> Decision {
    if hit.source != "rule"
        || !matches!(
            (hit.category.as_str(), hit.rule_id.as_str()),
            ("TOKEN", "entropy" | "key_value") | ("OTP", "code" | "code_alpha" | "reverse")
        )
    {
        return Decision::Review;
    }
    match weak {
        Weak::Report => Decision::Allow,
        Weak::Review => Decision::Review,
        Weak::Block => Decision::Block,
    }
}
fn invoke(path: &Path, args: &[&str], data: Vec<u8>, timeout: u64) -> Result<(i32, Vec<u8>), ()> {
    if !path.is_absolute() {
        return Err(());
    }
    let mut child = Command::new(path)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .current_dir("/")
        .spawn()
        .map_err(|_| ())?;
    let mut sink = child.stdin.take().ok_or(())?;
    let mut source = child.stdout.take().ok_or(())?.take(4 * 1024 * 1024 + 1);
    let send = thread::spawn(move || sink.write_all(&data));
    let read = thread::spawn(move || {
        let mut b = vec![];
        source.read_to_end(&mut b).map(|_| b)
    });
    let Ok(Some(status)) = child.wait_timeout(Duration::from_secs(timeout)) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(());
    };
    send.join().map_err(|_| ())?.map_err(|_| ())?;
    let out = read.join().map_err(|_| ())?.map_err(|_| ())?;
    if out.len() > 4 * 1024 * 1024 {
        return Err(());
    }
    Ok((status.code().ok_or(())?, out))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    version: u32,
    status: String,
    engine_version: String,
    policy_version: String,
    items: Vec<Row>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    id: String,
    status: String,
    findings: Vec<Hit>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hit {
    category: String,
    source: String,
    rule_id: String,
    start: usize,
    end: usize,
}

fn from_worker(bytes: &[u8], text: &str, model_only: bool, weak: Weak) -> Result<Vec<Finding>, ()> {
    let b: Batch = serde_json::from_slice(bytes).map_err(|_| ())?;
    if b.version != 1
        || b.status != "complete"
        || b.engine_version != "1.0.0"
        || b.policy_version.len() != 16
        || !b.policy_version.bytes().all(|c| c.is_ascii_hexdigit())
        || b.items.len() != 1
    {
        return Err(());
    }
    let item = b.items.into_iter().next().ok_or(())?;
    if item.id != "1" || item.status != "complete" {
        return Err(());
    }
    let mut out = vec![];
    for h in item.findings {
        if h.start >= h.end
            || text.get(h.start..h.end).is_none()
            || !matches!(h.source.as_str(), "model" | "rule")
            || h.rule_id.is_empty()
            || h.rule_id.len() > 64
        {
            return Err(());
        }
        // The mail profile intentionally includes all URLs and broad entropy matches.
        // Agent gates enforce credential detections and signed links.
        let category = match h.category.as_str() {
            "SECRET" => "model_secret",
            "PASSWORD" => "password",
            "TOKEN" => "token",
            "LICENSE_KEY" => "license_key",
            "OTP" => "otp",
            "SECURE_URL" => {
                let url = text[h.start..h.end].to_ascii_lowercase();
                if ![
                    "token=",
                    "key=",
                    "sig=",
                    "signature=",
                    "secret=",
                    "password=",
                ]
                .iter()
                .any(|s| url.contains(s))
                {
                    continue;
                }
                "signed_url"
            }
            "EMAIL" | "PERSON" | "PHONE" | "PRIVATE_DATE" | "ADDRESS" | "ACCOUNT_NUMBER"
            | "DOCUMENT_ID" => continue,
            _ => return Err(()),
        };
        if model_only && h.source != "model" {
            continue;
        }
        out.push(Finding {
            category,
            start: h.start,
            end: h.end,
            decision: git_decision(&h, weak),
        });
    }
    Ok(out)
}

pub fn config_dir() -> Result<PathBuf, ()> {
    let home = PathBuf::from(std::env::var_os("HOME").ok_or(())?);
    if !home.is_absolute() {
        return Err(());
    }
    Ok(home.join(".config/ai-privacy-guard"))
}

impl Scanner {
    pub fn personal_policy(&self, root: &Path) -> (Weak, PolicySource) {
        let project = self.git.projects.get(root);
        (
            project.and_then(|p| p.weak).unwrap_or(self.git.weak),
            project
                .and_then(|p| p.policy_source)
                .unwrap_or(self.git.policy_source),
        )
    }

    pub fn git_detectors(&self) -> (Option<&Path>, Option<&Path>) {
        (
            self.git_worker.as_deref().or(self.worker.as_deref()),
            self.gitleaks.as_deref(),
        )
    }

    pub fn set_git_policy(&mut self, weak: Weak) {
        self.git.weak = weak;
    }

    pub fn autostart(&self) -> bool {
        self.daemon.as_ref().is_some_and(|flag| *flag.get_ref())
    }

    pub fn with_autostart(raw: &str, enabled: bool) -> Result<String, ()> {
        let config: Self = toml::from_str(raw).map_err(|_| ())?;
        let mut updated = raw.to_owned();
        if let Some(flag) = config.daemon {
            updated.replace_range(flag.span(), if enabled { "true" } else { "false" });
        } else if enabled {
            updated.insert_str(0, "daemon = true\n");
        }
        Ok(updated)
    }

    pub fn daemon_path(&self) -> Result<PathBuf, ()> {
        if self.worker.is_none()
            && let Some(path) = &self.git_worker
        {
            return Ok(path.clone());
        }
        self.worker_path()
    }

    fn worker_path(&self) -> Result<PathBuf, ()> {
        if let Some(path) = &self.worker {
            return Ok(path.clone());
        }
        Ok(PathBuf::from(std::env::var_os("HOME").ok_or(())?).join(".local/bin/privacy-filter"))
    }
    pub fn load() -> Result<Self, ()> {
        let file = config_dir()?.join("config.toml");
        match std::fs::read_to_string(file) {
            Ok(raw) => toml::from_str(&raw).map_err(|_| ()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            _ => Err(()),
        }
    }
    pub fn model(&self, text: &str) -> Result<Vec<Finding>, ()> {
        if text.len() > 512 * 1024 || text.contains('\0') {
            return Err(());
        }
        self.worker_scan(&self.worker_path()?, text, false, true)
    }

    fn worker_scan(
        &self,
        path: &Path,
        text: &str,
        git: bool,
        model_only: bool,
    ) -> Result<Vec<Finding>, ()> {
        let request = json!({"version":1,"profile":if git{"git"}else{"context"},"mode":"scan","items":[{"id":"1","text":text}]});
        let data = request.to_string().into_bytes();
        let timeout = if git { 170 } else { 6 };
        let weak = if git { self.git.weak } else { Weak::Review };
        let auto = self.autostart() && path == self.daemon_path()?;
        if let Some(answer) = crate::daemon::request(path, auto, &data, timeout)? {
            return from_worker(&answer, text, model_only, weak);
        }
        let (code, b) = invoke(path, &[], data, timeout)?;
        if code != 0 {
            return Err(());
        }
        from_worker(&b, text, model_only, weak)
    }

    pub fn scan(&self, text: &str, git: bool) -> Result<Vec<Finding>, ()> {
        if text.len() > 512 * 1024 || text.contains('\0') {
            return Err(());
        }
        let mut hits = domain::inspect(text)?;
        if text.is_empty() {
            return Ok(hits);
        }
        let worker = if git {
            self.git_worker.as_ref().or(self.worker.as_ref())
        } else {
            self.worker.as_ref()
        };
        if let Some(path) = worker {
            hits.extend(self.worker_scan(path, text, git, false)?);
        }
        if git && let Some(path) = &self.gitleaks {
            match invoke(
                path,
                &["stdin", "--no-banner", "--redact", "--exit-code", "42"],
                text.as_bytes().to_vec(),
                15,
            )?
            .0
            {
                0 => (),
                42 => hits.push(Finding {
                    category: "gitleaks",
                    start: 0,
                    end: text.len(),
                    decision: Decision::Block,
                }),
                _ => return Err(()),
            }
        }
        Ok(hits)
    }
}

#[test]
fn rejects_partial_or_invalid_offsets() {
    for bad in [br#"{"version":1,"status":"partial"}"#.as_slice(),br#"{"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000","items":[{"status":"complete","id":"1","findings":[{"category":"SECRET","rule_id":"x","source":"model","start":1,"end":2}]}]}"#]{
 assert!(from_worker(bad,"🔑",false,Weak::Review).is_err());
 }
}
