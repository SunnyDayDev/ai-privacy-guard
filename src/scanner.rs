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
    worker: Option<Worker>,
    git_worker: Option<Worker>,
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

type Options = serde_json::Map<String, serde_json::Value>;

#[derive(Deserialize, serde::Serialize)]
#[serde(untagged)]
enum Worker {
    Executable(PathBuf),
    Configured(WorkerConfig),
}

#[derive(Deserialize, serde::Serialize)]
#[serde(try_from = "toml::Table")]
struct WorkerConfig {
    target: Target,
    options: Options,
}

#[derive(serde::Serialize)]
enum Target {
    Container(String),
    Program(PathBuf),
}

impl TryFrom<toml::Table> for WorkerConfig {
    type Error = &'static str;

    fn try_from(mut table: toml::Table) -> Result<Self, Self::Error> {
        fn valid(value: &toml::Value, depth: usize) -> bool {
            if depth > 8 {
                return false;
            }
            match value {
                toml::Value::Datetime(_) => false,
                toml::Value::Float(f) => f.is_finite(),
                toml::Value::Array(a) => a.iter().all(|v| valid(v, depth + 1)),
                toml::Value::Table(t) => t.values().all(|v| valid(v, depth + 1)),
                _ => true,
            }
        }
        let target = match (table.remove("container"), table.remove("program")) {
            (Some(toml::Value::String(name)), None)
                if name.len() <= 64
                    && name.starts_with(|c: char| c.is_ascii_alphanumeric())
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)) =>
            {
                Target::Container(name)
            }
            (None, Some(toml::Value::String(path)))
                if Path::new(&path).is_absolute() && !path.contains('\0') =>
            {
                Target::Program(path.into())
            }
            _ => return Err("select one worker target"),
        };
        if !table.values().all(|v| valid(v, 1)) {
            return Err("invalid worker option");
        }
        let options = json!(table);
        if options.to_string().len() > 16384 {
            return Err("oversized worker options");
        }
        let serde_json::Value::Object(options) = options else {
            unreachable!()
        };
        Ok(Self { target, options })
    }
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
        .env_remove("APG_BB_CONTEXT")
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
    #[serde(default, deserialize_with = "confirmed")]
    options: Option<Options>,
    items: Vec<Row>,
}

// A legacy response omits the field. Explicit null is invalid.
fn confirmed<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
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

fn secure_url_category(text: &str, hit: &Hit) -> Option<&'static str> {
    const MARKERS: [&str; 6] = [
        "token=",
        "key=",
        "sig=",
        "signature=",
        "secret=",
        "password=",
    ];
    let span = text[hit.start..hit.end].to_ascii_lowercase();
    if !MARKERS.iter().any(|marker| span.contains(marker)) {
        return None;
    }

    // The worker can return just "token=", including inside a query.
    // Refine the label only. Eligibility still uses the original hit.
    let field = span.split_inclusive('=').next()?;
    if !text[..hit.start].ends_with(['?', '&', '#'])
        && !span.contains(['?', '&', '#'])
        && field
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'='))
        && MARKERS.contains(&field.rsplit('_').next()?)
    {
        Some("credential")
    } else {
        Some("signed_url")
    }
}

fn validated_hits(scanner: &Scanner, bytes: &[u8], text: &str, git: bool) -> Result<Vec<Hit>, ()> {
    let b: Batch = serde_json::from_slice(bytes).map_err(|_| ())?;
    if b.version != 1
        || b.options.as_ref() != scanner.configured(git).map(|w| &w.options)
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
    // Bound repeated work on overlapping spans from an external worker.
    let mut budget = 4 * 1024 * 1024usize;
    for h in &item.findings {
        if h.start >= h.end
            || text.get(h.start..h.end).is_none()
            || !matches!(h.source.as_str(), "model" | "rule")
            || h.rule_id.is_empty()
            || h.rule_id.len() > 64
        {
            return Err(());
        }
        budget = budget.checked_sub(h.end - h.start).ok_or(())?;
    }
    Ok(item.findings)
}

fn worker_findings(
    scanner: &Scanner,
    bytes: &[u8],
    text: &str,
    model_only: bool,
    git: bool,
) -> Result<Vec<Finding>, ()> {
    let weak = if git { scanner.git.weak } else { Weak::Review };
    let mut out = vec![];
    for h in validated_hits(scanner, bytes, text, git)? {
        // The mail profile intentionally includes all URLs and broad entropy matches.
        // Agent gates enforce credential detections and signed links.
        let category = match h.category.as_str() {
            "SECRET" => "model_secret",
            "PASSWORD" => "password",
            "TOKEN" => "token",
            "LICENSE_KEY" => "license_key",
            "OTP" => "otp",
            "SECURE_URL" => {
                let Some(category) = secure_url_category(text, &h) else {
                    continue;
                };
                category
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
            model_prediction: h.source == "model",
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
        // A legacy executable still serializes as just its path.
        (
            self.worker_for(true),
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

    pub fn strict_model(&self) -> bool {
        self.effective.model == Model::Strict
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

    fn worker_for(&self, git: bool) -> Option<&Worker> {
        if git {
            self.git_worker.as_ref().or(self.worker.as_ref())
        } else {
            self.worker.as_ref()
        }
    }

    fn configured(&self, git: bool) -> Option<&WorkerConfig> {
        match self.worker_for(git) {
            Some(Worker::Configured(worker)) => Some(worker),
            _ => None,
        }
    }

    fn target(&self, git: bool) -> Option<&Target> {
        self.configured(git).map(|w| &w.target)
    }

    fn daemon_uses_git(&self) -> bool {
        // A Git-only program must not replace the default context client.
        (self.worker.is_none() && !matches!(self.target(true), Some(Target::Program(_))))
            || matches!(self.target(false), Some(Target::Program(_)))
    }

    pub fn daemon_container(&self) -> Option<&str> {
        match self.target(self.daemon_uses_git()) {
            Some(Target::Container(name)) => Some(name),
            _ => None,
        }
    }

    pub fn daemon_path(&self) -> Result<PathBuf, ()> {
        let git = self.daemon_uses_git();
        if matches!(self.target(git), Some(Target::Program(_))) {
            return Err(());
        }
        self.worker_path(git)
    }

    fn worker_path(&self, git: bool) -> Result<PathBuf, ()> {
        if let Some(Worker::Executable(path)) = self.worker_for(git) {
            return Ok(path.clone());
        }
        Ok(PathBuf::from(std::env::var_os("HOME").ok_or(())?).join(".local/bin/privacy-filter"))
    }

    fn from_config(raw: &str) -> Result<Self, ()> {
        let mut scanner: Self = toml::from_str(raw).map_err(|_| ())?;
        scanner.personal = scanner.ignore.compile()?;
        scanner.gitleaks_rules.validate()?;
        scanner.effective = scanner.profiles.personal(&scanner.ignore);
        Ok(scanner)
    }

    pub fn load() -> Result<Self, ()> {
        let file = config_dir()?.join("config.toml");
        match std::fs::read_to_string(file) {
            Ok(raw) => Self::from_config(&raw),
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
        self.worker_scan(text, false, true)
    }

    fn worker_scan(&self, text: &str, git: bool, model_only: bool) -> Result<Vec<Finding>, ()> {
        let response = self.worker_response(text, if git { "git" } else { "context" })?;
        worker_findings(self, &response, text, model_only, git)
    }

    pub fn redact(&self, text: &str) -> Result<String, ()> {
        if text.len() > 512 * 1024 || text.contains('\0') {
            return Err(());
        }
        let mut masks = domain::mask::builtins(text)?;
        if self.worker.is_some() && !text.is_empty() {
            let response = self.worker_response(text, "mask")?;
            for hit in validated_hits(self, &response, text, false)? {
                if !hit
                    .rule_id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                {
                    return Err(());
                }
                masks.push(domain::mask::Mask::new(hit.start..hit.end, &hit.category)?);
            }
        }
        domain::mask::render(text, masks)
    }

    fn worker_response(&self, text: &str, profile: &str) -> Result<Vec<u8>, ()> {
        let git = profile == "git";
        let mut request =
            json!({"version":1,"profile":profile,"mode":"scan","items":[{"id":"1","text":text}]});
        let timeout = if git { 170 } else { 6 };
        if let Some(worker) = self.configured(git) {
            request["options"] = json!(worker.options);
        }
        let target = self.target(git);
        let path = match target {
            Some(Target::Program(path)) => path.clone(),
            _ => self.worker_path(git)?,
        };
        let container = if let Some(Target::Container(name)) = target {
            request["container"] = json!(name);
            Some(name.as_str())
        } else {
            None
        };
        let data = request.to_string().into_bytes();
        if !matches!(target, Some(Target::Program(_))) {
            let auto = self.autostart() && path == self.daemon_path()?;
            if let Some(answer) = crate::daemon::request(&path, container, auto, &data, timeout)? {
                return Ok(answer);
            }
        }
        let (code, b) = invoke(&path, &[], data, timeout)?;
        if code != 0 {
            return Err(());
        }
        Ok(b)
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
            let range = h.value_range(text);
            !self
                .effective
                .ignores(&self.personal, text, range.start, range.end)
        });
        Ok(hits)
    }

    pub fn scan(&self, text: &str, git: bool) -> Result<Vec<Finding>, ()> {
        let mut hits = self.rules(text)?;
        if text.is_empty() {
            return Ok(hits);
        }
        if self.worker_for(git).is_some() {
            hits.extend(self.worker_scan(text, git, false)?);
        }
        if git
            && let Some(path) = &self.gitleaks
            && self
                .gitleaks_rules
                .detect(path, self.effective.gitleaks, text)?
        {
            hits.push(Finding {
                category: "gitleaks",
                model_prediction: false,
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
fn worker_url_assignments_keep_their_range_and_decision() {
    let mut scanner = Scanner::from_config("[ignore]\nregex=['(?s).+']").unwrap();
    let inspect = |s: &Scanner, prefix: &str, span: &str, suffix: &str, source: &str| {
        let text = format!("{prefix}{span}{suffix}");
        let start = prefix.len();
        let end = start + span.len();
        let hit = json!({"category":"SECURE_URL","rule_id":"url","source":source,"start":start,"end":end});
        let batch = json!({"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000",
            "items":[{"id":"1","status":"complete","findings":[hit]}]});
        let results =
            worker_findings(s, &serde_json::to_vec(&batch).unwrap(), &text, false, true).unwrap();
        results
            .into_iter()
            .map(|h| {
                assert_eq!((h.start, h.end), (start, end));
                (h.category, h.decision)
            })
            .collect::<Vec<_>>()
    };
    for (span, suffix) in [
        ("token=", "REPLACE_WITH_PASSWORD"),
        ("token=CHANGE_ME", ""),
        ("API_KEY=SyntheticCanary", ""),
    ] {
        assert_eq!(
            inspect(&scanner, "📝 ", span, suffix, "model"),
            [("credential", Decision::Review)]
        );
    }
    for source in ["model", "rule"] {
        for (prefix, span) in [
            ("", "https://example.test/a?token=SyntheticCanary"),
            ("", "example.test/a?X-Amz-Signature=SyntheticCanary"),
            ("", "/link?api_key=SyntheticCanary"),
            ("https://example.test/?", "token=SyntheticCanary"),
            ("?a=b&", "key=SyntheticCanary"),
            ("#", "access_token=SyntheticCanary"),
        ] {
            assert_eq!(
                inspect(&scanner, prefix, span, "", source),
                [("signed_url", Decision::Review)]
            );
        }
        assert!(inspect(&scanner, "", "https://example.test/?page=1", "", source).is_empty());
    }
    scanner.effective.model = Model::Strict;
    assert_eq!(
        inspect(&scanner, "", "token=CHANGE_ME", "", "model"),
        [("credential", Decision::Block)]
    );
}

#[test]
fn invisible_predictions_preserve_validation_and_neighboring_spans() {
    let mut scanner = Scanner::default();
    let blank = " ".repeat(36);
    let invisible =
        "\t\r\n\u{a0}\u{ad}\u{200b}\u{200c}\u{200d}\u{202e}\u{2060}\u{feff}\u{fe0f}\u{2800}";
    let mixed = " \u{200b}X\u{200d} ";
    let text = format!("📝{blank}{invisible}{mixed}");
    let hit = |value: &str| {
        let start = text.find(value).unwrap();
        json!({"category":"SECRET","rule_id":"opf.secret","source":"model","start":start,"end":start+value.len()})
    };
    let inspect = |scanner: &Scanner, hits: Vec<serde_json::Value>| {
        let batch = json!({"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000",
            "items":[{"id":"1","status":"complete","findings":hits}]});
        worker_findings(
            scanner,
            &serde_json::to_vec(&batch).unwrap(),
            &text,
            true,
            false,
        )
    };
    let hits = vec![hit(&blank), hit(invisible), hit(mixed)];
    for model in [Model::Standard, Model::Contextual, Model::Code] {
        scanner.effective.model = model;
        let kept = inspect(&scanner, hits.clone()).unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(
            (kept[0].start, kept[0].end),
            (text.len() - mixed.len(), text.len())
        );
    }
    assert!(inspect(&scanner, vec![hit(&blank), hit("")]).is_err());
    scanner.effective.model = Model::Strict;
    assert_eq!(inspect(&scanner, hits).unwrap().len(), 3);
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
    let mode = "drwxr-xr-x@";
    let full = "a".repeat(40);
    assert_eq!(model(&scanner, &full, &full), None);
    let sha256 = "f".repeat(64);
    assert_eq!(model(&scanner, &sha256, &sha256), None);
    assert_eq!(model(&scanner, mode, mode), None);
    assert_eq!(model(&scanner, "commit 34ea23ba", "34ea23ba"), None);
    assert_eq!(
        model(&scanner, "34ea23ba", "34ea23ba"),
        Some(Decision::Review)
    );
    assert_eq!(
        inspect(&scanner, mode, mode, "rule", "TOKEN", "entropy"),
        None
    );
    assert_eq!(
        inspect(&scanner, mode, mode, "rule", "TOKEN", "auth"),
        Some(Decision::Review)
    );
    scanner.effective.model = Model::Strict;
    assert_eq!(model(&scanner, mode, mode), Some(Decision::Block));
    assert_eq!(model(&scanner, &full, &full), Some(Decision::Block));
    scanner.effective.model = Model::Standard;
    scanner.git.weak = Weak::Block;
    assert_eq!(
        inspect(&scanner, mode, mode, "rule", "TOKEN", "entropy"),
        Some(Decision::Block)
    );
    scanner.git.weak = Weak::Review;
    let id = "0123456789";
    let report = format!("📝\nPrivacy Guard • token • blob {id} • line 4 • review\n");
    assert_eq!(model(&scanner, &report, id), None);
    assert_eq!(model(&scanner, id, id), Some(Decision::Review));
    assert_eq!(model(&scanner, uuid, uuid), Some(Decision::Review));
    scanner = Scanner::from_config("[ignore]\npresets=['full_file_path']").unwrap();
    assert_eq!(model(&scanner, mode, mode), Some(Decision::Review));
    let path = "/private/tmp/two path/some";
    assert_eq!(model(&scanner, path, path), None);
    let checksum = format!("{}  {path}\n", "a".repeat(64));
    assert_eq!(model(&scanner, &checksum, path), None);
    for suffix in ["SyntheticCanary42", "Synthetic/Canary42"] {
        let line = format!("{path} {suffix}");
        assert_eq!(model(&scanner, &line, path), None);
        assert_eq!(model(&scanner, &line, &line), Some(Decision::Review));
        assert_eq!(model(&scanner, &line, suffix), Some(Decision::Review));
    }
    scanner = Scanner::from_config("[ignore]\npresets=[]\n[profiles]\nmodel='contextual'").unwrap();
    assert_eq!(model(&scanner, mode, mode), Some(Decision::Review));
    assert_eq!(model(&scanner, uuid, uuid), Some(Decision::Review));
    assert_eq!(model(&scanner, "commit 34ea23ba", "34ea23ba"), None);
    assert_eq!(
        model(&scanner, "34ea23ba", "34ea23ba"),
        Some(Decision::Review)
    );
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
    scanner =
        Scanner::from_config("[ignore]\npresets=['uuid']\n[profiles]\nmodel='strict'").unwrap();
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
    let scanner = Scanner::from_config(conf).unwrap();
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

#[test]
fn container_options_are_opaque_confirmed_and_bound_to_git() {
    let identity = |s: &Scanner| serde_json::to_value(s.git_detectors()).unwrap();
    let config = "[worker]\ncontainer='vendor-1'\nthreshold=0.85\nlanguages=['ru','en']\n[worker.flags]\nstrict=true";
    let scanner = Scanner::from_config(config).unwrap();
    for change in [
        config.replace("0.85", "0.9"),
        config.replace("vendor-1", "vendor-2"),
        config.replace("container='vendor-1'", "program='/bin/demo'"),
        config.replace("true", "false"),
    ] {
        assert_ne!(
            identity(&scanner),
            identity(&Scanner::from_config(&change).unwrap())
        );
    }
    assert_eq!(identity(&Scanner::default()).as_array().unwrap().len(), 4);
    for invalid in [
        "[worker]\nmodel='x'",
        "[worker]\ncontainer='--help'",
        "[git_worker]\ncontainer='../x'",
        "[worker]\ncontainer='test'\nx=inf",
    ] {
        assert!(Scanner::from_config(invalid).is_err());
    }
    let mut batch = json!({"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000",
        "items":[{"id":"1","status":"complete","findings":[]}]});
    let accepts = |b: &serde_json::Value| {
        worker_findings(
            &scanner,
            &serde_json::to_vec(b).unwrap(),
            "test",
            true,
            false,
        )
        .is_ok()
    };
    assert!(!accepts(&batch));
    batch["options"] = json!({"threshold":0.85,"languages":["ru","en"],"flags":{"strict":true}});
    assert!(accepts(&batch));
    batch["options"]["flags"]["strict"] = json!(false);
    assert!(!accepts(&batch));
}
