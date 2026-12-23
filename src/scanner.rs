use crate::domain::{self, Decision, Finding};
use crate::tuning::{Effective, Ignore, Model, Profiles};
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
    pub gitleaks_rules: crate::gitleaks::Rules,
    #[serde(default)]
    git: GitPolicy,
    #[serde(default)]
    pub ignore: Ignore,
    #[serde(default)]
    pub profiles: Profiles,
    #[serde(skip)]
    personal: crate::tuning::Matchers,
    #[serde(skip)]
    effective: Effective,
    #[serde(skip)]
    checked_allowlist_version: bool,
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

fn is_weak(hit: &Hit) -> bool {
    hit.source == "rule"
        && matches!(
            (hit.category.as_str(), hit.rule_id.as_str()),
            ("TOKEN", "entropy" | "key_value") | ("OTP", "code" | "code_alpha" | "reverse")
        )
}
fn git_decision(hit: &Hit, weak: Weak) -> Decision {
    if !is_weak(hit) {
        return Decision::Review;
    }
    match weak {
        Weak::Report => Decision::Allow,
        Weak::Review => Decision::Review,
        Weak::Block => Decision::Block,
    }
}
pub(crate) fn invoke(
    path: &Path,
    args: &[&str],
    data: Vec<u8>,
    timeout: u64,
) -> Result<(i32, Vec<u8>), ()> {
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

fn worker_findings(
    scanner: &Scanner,
    bytes: &[u8],
    text: &str,
    model_only: bool,
    git: bool,
) -> Result<Vec<Finding>, ()> {
    let weak = if git { scanner.git.weak } else { Weak::Review };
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
    if item.findings.len() > 16000 || item.id != "1" || item.status != "complete" {
        return Err(());
    }
    let mut out = vec![];
    // Bound repeated work on overlapping spans from an external worker.
    let mut budget = 4 * 1024 * 1024usize;
    for h in item.findings {
        if h.start >= h.end
            || text.get(h.start..h.end).is_none()
            || !matches!(h.source.as_str(), "model" | "rule")
            || h.rule_id.is_empty()
            || h.rule_id.len() > 64
        {
            return Err(());
        }
        budget = budget.checked_sub(h.end - h.start).ok_or(())?;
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
        let decision = git_decision(&h, weak);
        if decision != Decision::Block
            && is_weak(&h)
            && scanner
                .effective
                .ignores(&scanner.personal, text, h.start, h.end)
        {
            continue;
        }
        if h.source == "model"
            && category == "model_secret"
            && scanner
                .effective
                .ignores_prediction(&scanner.personal, text, h.start, h.end)
        {
            continue;
        }
        out.push(Finding {
            category,
            start: h.start,
            end: h.end,
            decision: if git && h.source == "model" && scanner.effective.model == Model::Strict {
                Decision::Block
            } else {
                decision
            },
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

    pub fn git_detectors(&self) -> impl serde::Serialize + '_ {
        (
            self.git_worker.as_deref().or(self.worker.as_deref()),
            self.gitleaks.as_deref(),
            &self.ignore,
            &self.gitleaks_rules,
        )
    }

    pub fn set_git_policy(&mut self, selection: &crate::git::policy::Selection) -> Result<(), ()> {
        if selection.gitleaks_rules.uses_allowlists()
            && !self.checked_allowlist_version
            && let Some(path) = &self.gitleaks
        {
            crate::gitleaks::check_allowlist_version(path)?;
            self.checked_allowlist_version = true;
        }
        self.git.weak = selection.effective;
        self.gitleaks_rules = selection.gitleaks_rules.clone();
        self.effective = selection.profiles.clone();
        Ok(())
    }

    pub fn autostart(&self) -> bool {
        self.daemon.as_ref().is_some_and(|flag| *flag.get_ref())
    }

    pub fn with_autostart(raw: &str, enabled: bool) -> Result<String, ()> {
        let config: Self = toml::from_str(raw).map_err(|_| ())?;
        config.ignore.compile()?;
        config.gitleaks_rules.validate()?;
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
            Ok(raw) => {
                let mut scanner: Self = toml::from_str(&raw).map_err(|_| ())?;
                scanner.personal = scanner.ignore.compile()?;
                scanner.gitleaks_rules.validate()?;
                scanner.effective = scanner.profiles.personal(scanner.ignore.len());
                Ok(scanner)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            _ => Err(()),
        }
    }
    pub fn context() -> Result<Self, ()> {
        let mut scanner = Self::load()?;
        if Path::new(".git").try_exists().map_err(|_| ())? {
            scanner.effective = crate::git::policy::Local::load(&scanner)?
                .resolve(None)?
                .profiles;
        }
        Ok(scanner)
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
        let auto = self.autostart() && path == self.daemon_path()?;
        if let Some(answer) = crate::daemon::request(path, auto, &data, timeout)? {
            return worker_findings(self, &answer, text, model_only, git);
        }
        let (code, b) = invoke(path, &[], data, timeout)?;
        if code != 0 {
            return Err(());
        }
        worker_findings(self, &b, text, model_only, git)
    }

    pub fn rules(&self, text: &str) -> Result<Vec<Finding>, ()> {
        if text.len() > 512 * 1024 || text.contains('\0') {
            return Err(());
        }
        let mut hits = domain::inspect(text)?;
        hits.retain(|h| {
            if h.category != "credential" {
                return true;
            }
            let v = &text[h.start..h.end];
            let value = match v.as_bytes() {
                [q @ (b'\'' | b'"'), .., end] if q == end => &v[1..v.len() - 1],
                _ => v,
            };
            !self
                .effective
                .ignores(&self.personal, value, 0, value.len())
        });
        Ok(hits)
    }

    pub fn scan(&self, text: &str, git: bool) -> Result<Vec<Finding>, ()> {
        let mut hits = self.rules(text)?;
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
        if git
            && let Some(path) = &self.gitleaks
            && self
                .gitleaks_rules
                .detect(path, self.effective.gitleaks, text)?
        {
            hits.push(Finding {
                category: "gitleaks",
                start: 0,
                end: text.len(),
                decision: Decision::Block,
            });
        }
        Ok(hits)
    }
}

#[test]
fn rejects_partial_or_invalid_offsets() {
    for bad in [br#"{"version":1,"status":"partial"}"#.as_slice(),br#"{"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000","items":[{"status":"complete","id":"1","findings":[{"category":"SECRET","rule_id":"x","source":"model","start":1,"end":2}]}]}"#]{
 assert!(worker_findings(&Scanner::default(), bad,"🔑",false,false).is_err());
 }
}

#[test]
fn profiles_filter_only_eligible_worker_findings() {
    let mut scanner = Scanner::default();
    let uuid = "00000000-0000-4000-8000-000000000001";
    let inspect = |scanner: &Scanner,
                   text: &str,
                   value: &str,
                   source: &str,
                   category: &str,
                   rule: &str| {
        let start = text.find(value).unwrap();
        let reply = json!({"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000",
          "items":[{"id":"1","status":"complete","findings":[{"category":category,"rule_id":rule,"source":source,"start":start,"end":start+value.len()}]}]});
        worker_findings(
            scanner,
            &serde_json::to_vec(&reply).unwrap(),
            text,
            false,
            true,
        )
        .unwrap()
        .first()
        .map(|h| h.decision)
    };
    let model =
        |s: &Scanner, text: &str, v: &str| inspect(s, text, v, "model", "SECRET", "opf.secret");
    let id = "0123456789";
    let report = format!("📝\nPrivacy Guard • token • blob {id} • line 4 • review\n");
    assert_eq!(model(&scanner, &report, id), None);
    assert_eq!(model(&scanner, id, id), Some(Decision::Review));
    assert_eq!(model(&scanner, uuid, uuid), Some(Decision::Review));
    scanner.effective.model = toml::from_str::<Profiles>("model='contextual'")
        .unwrap()
        .model
        .unwrap();
    assert_eq!(model(&scanner, uuid, uuid), Some(Decision::Review));
    assert_eq!(model(&scanner, "commit 34ea23ba", "34ea23ba"), None);
    assert_eq!(
        model(&scanner, "34ea23ba", "34ea23ba"),
        Some(Decision::Review)
    );
    let full = "a".repeat(40);
    assert_eq!(model(&scanner, &full, &full), Some(Decision::Review));
    scanner.effective.model = Model::Code;
    for value in [
        uuid,
        &"a".repeat(40),
        &"1".repeat(64),
        "${DEMO}",
        "[REDACTED]",
    ] {
        assert_eq!(model(&scanner, value, value), None);
    }
    assert_eq!(
        model(&scanner, "token=${DEMO}", "token=${DEMO}"),
        Some(Decision::Review)
    );
    scanner.personal = Ignore {
        presets: vec![crate::tuning::Preset::Uuid],
        regex: vec![],
    }
    .compile()
    .unwrap();
    scanner.effective.model = Model::Strict;
    assert_eq!(model(&scanner, uuid, uuid), Some(Decision::Block));
    let rule = |s: &Scanner, r: &str| inspect(s, uuid, uuid, "rule", "TOKEN", r);
    assert_eq!(rule(&scanner, "entropy"), None);
    assert_eq!(rule(&scanner, "auth"), Some(Decision::Review));
    scanner.git.weak = Weak::Block;
    assert_eq!(rule(&scanner, "entropy"), Some(Decision::Block));
}

#[test]
fn contextual_presets_require_the_right_marker_and_complete_identifier() {
    let conf = r#"[ignore]
presets = ["git_short_hash", "checksum"]
"#;
    let mut scanner: Scanner = toml::from_str(conf).unwrap();
    scanner.personal = scanner.ignore.compile().unwrap();
    let suppressed = |prefix: &str, v: &str, suffix: &str| {
        let start = prefix.len();
        scanner.effective.ignores_prediction(
            &scanner.personal,
            &format!("{prefix}{v}{suffix}"),
            start,
            start + v.len(),
        )
    };
    for prefix in ["commit ", "blob ", "git checkout ", "📝\ncommit "] {
        assert!(suppressed(prefix, "34ea23ba", "\n"));
        assert!(!suppressed(prefix, "34Ea23BA", ""));
        assert!(!suppressed(prefix, "34ea23ba", "123"));
    }
    for prefix in ["password=", "", "uncommit ", "access_token = "] {
        assert!(!suppressed(prefix, "34ea23ba", ""));
    }
    assert!(suppressed("SHA-256: ", &"a".repeat(64), ""));
    assert!(!suppressed("SHA-256: ", &"a".repeat(40), ""));
    assert!(!suppressed("password=", &"a".repeat(64), ""));
}
