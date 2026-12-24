//! Pure matching policy. Patterns apply to an entire validated finding.
use regex::{Regex, RegexSet, RegexSetBuilder};
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Preset {
    Uuid,
    GitHash,
    GitShortHash,
    GitRef,
    Checksum,
    EnvRefExtended,
    CiRef,
    TemplateRef,
    Placeholder,
    DockerDigest,
    Ulid,
    EnvRef,
    Redacted,
    #[serde(alias = "file_path")]
    SimpleFilePath,
    FullFilePath,
    UnixPermissions,
    InvisibleChars,
}

const INVISIBLE_CHARS: &str = r"[\s\p{Default_Ignorable_Code_Point}\x{2800}]+";

impl Preset {
    fn pattern(self) -> Option<&'static str> {
        Some(match self {
            Self::GitShortHash | Self::Checksum | Self::SimpleFilePath | Self::FullFilePath => {
                return None;
            }
            Self::Uuid => r"(?i:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})",
            Self::GitHash => r"[0-9a-f]{40}|[0-9a-f]{64}",
            Self::UnixPermissions => r"[-bcdlps](?:[r-][w-][xsS-]){2}[r-][w-][xtT-]@?",
            Self::InvisibleChars => INVISIBLE_CHARS,
            Self::GitRef => {
                r"refs/(?:heads|tags|remotes)/[A-Za-z0-9_][A-Za-z0-9_-]*(?:[./][A-Za-z0-9_-]+)*"
            }
            Self::EnvRef => {
                r"\$\{[A-Za-z_][A-Za-z0-9_]*\}|(?:\$|process\.env\.)[A-Za-z_][A-Za-z0-9_]*"
            }
            Self::EnvRefExtended => concat!(
                r"\$env:[A-Za-z_][A-Za-z0-9_]*|\$\{[A-Za-z_][A-Za-z0-9_]*:\?(?:missing|required)?\}|",
                r#"(?:os|System)\.getenv\((?:"[A-Za-z_][A-Za-z0-9_]*"|'[A-Za-z_][A-Za-z0-9_]*')\)"#,
                r#"|os\.environ\[(?:"[A-Za-z_][A-Za-z0-9_]*"|'[A-Za-z_][A-Za-z0-9_]*')\]"#
            ),
            Self::CiRef => r"\$\{\{[ \t]*(?:secrets|vars)\.[A-Za-z_][A-Za-z0-9_]*[ \t]*\}\}",
            Self::TemplateRef => {
                r"\{\{[ \t]*\.?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*[ \t]*\}\}"
            }
            Self::Placeholder => {
                r"\[(?:enter (?:your )?password(?: here)?|введите пароль)\]|CHANGE_ME|(?:YOUR|REPLACE)(?:_[A-Z]+)+|<(?:YOUR|REPLACE)(?:_[A-Z]+)+>"
            }
            Self::DockerDigest => r"sha256:[0-9a-f]{64}",
            Self::Ulid => r"[0-7][0-9A-HJKMNP-TV-Z]{25}",
            Self::Redacted => r"\[(?:REDACTED|TOKEN|PASSWORD|SECRET|hidden)\]|•{4,}|\*{4,}",
        })
    }
}

pub(crate) fn anchored(pattern: &str) -> String {
    format!(r"\A(?:{pattern})\z")
}

fn file_path_presets(value: &str) -> &'static [Preset] {
    use Preset::{FullFilePath, SimpleFilePath};
    static SHELL_PREFIX: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"\A(?:[A-Za-z_][A-Za-z0-9_]{0,63}=",
            r"|(?:-[A-Za-z]|--[A-Za-z][A-Za-z0-9_-]{0,63})(?:=|[ \t]+))",
        ))
        .unwrap()
    });
    const ROOTS: &[&str] = &[
        "/private/tmp/",
        "/private/var/folders/",
        "/tmp/",
        "/var/tmp/",
        "/root/",
        "/etc/",
        "/usr/",
        "/opt/",
        "~/",
    ];
    // Strip at most one assignment or file flag. Validate the entire remainder.
    let value = value.strip_suffix(';').unwrap_or(value);
    let value = if let Some(prefix) = SHELL_PREFIX.find(value) {
        let path = &value[prefix.end()..];
        match path.as_bytes() {
            [q @ (b'\'' | b'"'), .., end] if q == end => &path[1..path.len() - 1],
            _ if !path.contains(' ') => path,
            _ => return &[],
        }
    } else {
        value
    };
    let (separator, simple) = match value.as_bytes() {
        [b'.', sep @ (b'/' | b'\\'), _, ..] => (*sep as char, false),
        [drive, b':', sep @ (b'/' | b'\\'), ..] if drive.is_ascii_alphabetic() => {
            (*sep as char, false)
        }
        _ => {
            let home = ["/Users/", "/users/", "/home/"].iter().any(|root| {
                value
                    .strip_prefix(root)
                    .is_some_and(|tail| tail.contains('/'))
            });
            if !home && !ROOTS.iter().any(|root| value.starts_with(root)) {
                return &[];
            }
            ('/', true)
        }
    };
    let mut spaced_directory = false;
    for segment in value.split_inclusive(separator).skip(1) {
        let part = segment.strip_suffix(separator).unwrap_or(segment);
        if matches!(part, "" | "." | "..")
            || !part
                .chars()
                .all(|c| c.is_alphanumeric() || "._-+@ ".contains(c))
        {
            return &[];
        }
        if part.contains(' ') {
            // A second spaced component could be a credential containing '/'.
            if spaced_directory
                || !segment.ends_with(separator)
                || part.starts_with(' ')
                || part.ends_with(' ')
                || part.contains("  ")
            {
                return &[];
            }
            spaced_directory = true;
        }
    }
    if simple && !spaced_directory {
        &[SimpleFilePath, FullFilePath]
    } else {
        &[FullFilePath]
    }
}

// Only built-ins have public names. Never label a user's custom expressions.
pub fn matching_presets(text: &str, start: usize, end: usize) -> Vec<Preset> {
    use Preset::*;
    const FORMATS: &[Preset] = &[
        Uuid,
        GitHash,
        GitRef,
        EnvRefExtended,
        CiRef,
        TemplateRef,
        Placeholder,
        DockerDigest,
        Ulid,
        EnvRef,
        Redacted,
        UnixPermissions,
        InvisibleChars,
    ];
    static PATTERNS: LazyLock<RegexSet> = LazyLock::new(|| {
        RegexSet::new(FORMATS.iter().map(|p| anchored(p.pattern().unwrap()))).unwrap()
    });
    let value = &text[start..end];
    let mut matched: Vec<_> = PATTERNS.matches(value).iter().map(|i| FORMATS[i]).collect();
    matched.extend(contextual_preset(text, start, end));
    matched.extend_from_slice(file_path_presets(value));
    matched
}

#[derive(Clone, Default)]
pub struct Matchers {
    values: RegexSet,
    short_hash: bool,
    checksum: bool,
    file_path: Option<Preset>,
}

impl Matchers {
    pub(crate) fn matches(&self, text: &str, start: usize, end: usize) -> bool {
        let value = &text[start..end];
        if self.values.is_match(value)
            || self
                .file_path
                .is_some_and(|p| file_path_presets(value).contains(&p))
        {
            return true;
        }
        if !self.short_hash && !self.checksum {
            return false;
        }
        match contextual_preset(text, start, end) {
            Some(Preset::GitShortHash) => self.short_hash,
            Some(Preset::Checksum) => self.checksum,
            _ => false,
        }
    }
}

fn contextual_preset(text: &str, start: usize, end: usize) -> Option<Preset> {
    let value = &text[start..end];
    // Only accept standalone fields, with the label on the same line.
    if text
        .as_bytes()
        .get(end)
        .is_some_and(|b| !b.is_ascii_whitespace())
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return None;
    }
    let line = text.as_bytes()[..start]
        .iter()
        .rev()
        .take(40)
        .take_while(|&&b| b != b'\n')
        .count();
    if line == 40 {
        return None;
    }
    let prefix = text[start - line..start].trim_start_matches([' ', '\t']);
    if (7..=12).contains(&value.len()) && matches!(prefix, "commit " | "blob " | "git checkout ") {
        return Some(Preset::GitShortHash);
    }
    let label = prefix.trim_end_matches([' ', '\t']);
    let label = label.strip_suffix([':', '='])?;
    matches!(
        (label.trim_end().to_ascii_lowercase().as_str(), value.len()),
        ("md5", 32)
            | ("sha1" | "sha-1", 40)
            | ("sha256" | "sha-256", 64)
            | ("sha512" | "sha-512", 128)
    )
    .then_some(Preset::Checksum)
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Ignore {
    // An explicit empty list opts out of the fallback.
    pub presets: Option<Vec<Preset>>,
    pub regex: Vec<String>,
}

pub fn validate_expression(pattern: &str) -> Result<(), ()> {
    // Validate independently so a pattern cannot escape the anchors.
    if pattern.len() > 256
        || pattern.is_empty()
        || regex::RegexBuilder::new(pattern)
            .size_limit(512 * 1024)
            .build()
            .map_err(|_| ())?
            .is_match("")
    {
        return Err(());
    }
    Ok(())
}

impl Ignore {
    pub fn len(&self) -> usize {
        self.presets.as_ref().map_or(0, Vec::len) + self.regex.len()
    }
    pub fn compile(&self) -> Result<Matchers, ()> {
        if self.len() > 32 {
            return Err(());
        }
        for pattern in &self.regex {
            validate_expression(pattern)?;
        }
        let presets = self.presets.as_deref().unwrap_or_default();
        let patterns = presets
            .iter()
            .filter_map(|p| p.pattern())
            .chain(self.regex.iter().map(String::as_str))
            .map(anchored);
        let values = RegexSetBuilder::new(patterns)
            .size_limit(1024 * 1024)
            .build()
            .map_err(|_| ())?;
        Ok(Matchers {
            values,
            short_hash: presets.contains(&Preset::GitShortHash),
            checksum: presets.contains(&Preset::Checksum),
            file_path: [Preset::FullFilePath, Preset::SimpleFilePath]
                .into_iter()
                .find(|p| presets.contains(p)),
        })
    }
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Model {
    #[default]
    Standard,
    Contextual,
    Code,
    Technical,
    Strict,
}
#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Gitleaks {
    #[default]
    Standard,
    Strict,
    Deep,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Profiles {
    pub model: Option<Model>,
    pub gitleaks: Option<Gitleaks>,
}

#[derive(Clone, Serialize)]
pub struct Effective {
    pub model: Model,
    pub gitleaks: Gitleaks,
    pub ignore_count: usize,
    default_presets: &'static [Preset],
    #[serde(skip)]
    project: Matchers,
}

const CONTEXTUAL_PRESETS: &[Preset] = &[
    Preset::GitShortHash,
    Preset::GitRef,
    Preset::Checksum,
    Preset::DockerDigest,
    Preset::EnvRefExtended,
    Preset::CiRef,
    Preset::EnvRef,
    Preset::Redacted,
];

static DEFAULT_PRESETS: LazyLock<Vec<Preset>> = LazyLock::new(|| {
    [
        CONTEXTUAL_PRESETS,
        &[Preset::UnixPermissions, Preset::GitHash],
    ]
    .concat()
});

fn builtins(presets: &[Preset]) -> Matchers {
    Ignore {
        presets: Some(presets.to_vec()),
        regex: vec![],
    }
    .compile()
    .unwrap()
}

static DEFAULTS: LazyLock<Matchers> = LazyLock::new(|| builtins(&DEFAULT_PRESETS));
static CONTEXTUAL: LazyLock<Matchers> = LazyLock::new(|| builtins(CONTEXTUAL_PRESETS));
static IDENTIFIERS: LazyLock<Matchers> =
    LazyLock::new(|| builtins(&[Preset::Uuid, Preset::GitHash]));

impl Default for Effective {
    fn default() -> Self {
        Profiles::default().personal(&Ignore::default())
    }
}

impl Profiles {
    pub fn personal(self, ignore: &Ignore) -> Effective {
        let default_presets: &[Preset] = if ignore.presets.is_none() {
            &DEFAULT_PRESETS
        } else {
            &[]
        };
        Effective {
            model: self.model.unwrap_or_default(),
            gitleaks: self.gitleaks.unwrap_or_default(),
            ignore_count: ignore.len() + default_presets.len(),
            default_presets,
            project: Matchers::default(),
        }
    }
}

static DIAGNOSTIC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"\APrivacy Guard • [a-z_]+ • blob ([0-9a-f]{10})",
        r" • line [0-9]+ • (?:report|review|block)\z"
    ))
    .unwrap()
});

// Model spans can include the field name or nearby punctuation. Accept only
// bounded whole forms and never generalize an ID exemption to an assignment.
fn technical_prediction(text: &str, start: usize, end: usize) -> bool {
    static REFERENCE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&anchored(concat!(
            r"(?i:[a-z_][a-z0-9_]{0,63})=(?:",
            r"\$\{[a-zA-Z_][a-zA-Z_0-9]*\}|\$[a-zA-Z_][a-zA-Z_0-9]*|",
            r"process\.env\.[a-zA-Z_][a-zA-Z_0-9]*)"
        )))
        .unwrap()
    });
    static METADATA: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&anchored(concat!(
            r"(?:(?:providerThreadId|trace_id|run_id|job_id|boot_id|request_id|correlation_id|project_id|threadId|requestId|X-Request-ID)[:=] ?)?",
            r"(?i:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})",
            r"|(?:[a-f0-9]{32}|[a-f0-9]{40}|[a-f0-9]{64})  [a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+",
            r"|(?:@thread:)?(?:thr|proj|env|run|msg|turn|tool|call|evt|item)_[a-z0-9]{7,32}(?:#msg=[0-9]+)?",
            r"|(?:postgres(?:ql)?|mysql|redis|mongodb)://(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?(?:/[a-zA-Z0-9_-]+)?",
            r"|00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]",
            r"|[a-zA-Z0-9._-]+-(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[0-9]+\.[0-9]+\.[0-9]+[a-zA-Z0-9+._-]*)\.(?:tar\.gz|tgz|zip)",
            r#"|\{"(?:projectId|productId|threadId|requestId|traceId)":"[a-zA-Z0-9_-]{6,64}"(?:,"(?:active|open|count|enabled)":(?:true|false|[0-9]+))?\}"#,
            r"|model=[a-zA-Z0-9._/-]+(?: (?:batch|tokens_per_second|latency_ms)=[0-9]+(?:\.[0-9]+)?)+",
            r"|WIFI:T:nopass;S:[\p{L}0-9._ -]+;;"
        ))).unwrap()
    });
    static LABEL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?i)\b(?:ssid(?: роутера)?|(?:имя|название) сети(?: wi-?fi)?|сеть|имя точки доступа(?: на телефоне)?|",
            r"network name|имя сервера|тестовый логин|серийный номер(?: [а-яё-]+){0,3}|serial number)",
            r"(?:[ \t]+(?:to|is|будет))?(?:[ \t]+|[ \t]*[:=—–][ \t]*)\z"
        )).unwrap()
    });
    static NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\A[\p{L}0-9][\p{L}0-9._-]{0,31}\z").unwrap());
    static SENSITIVE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)password|passwd|passphrase|secret|token|key|bearer|auth|парол|токен|ключ|секрет",
        )
        .unwrap()
    });
    static PROVIDER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|glpat-|npm_|AIza|whsec_|hf_|eyJ)").unwrap()
    });
    static OBJECT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\A[a-f0-9]{7,64}:[a-zA-Z0-9._/-]+\z").unwrap());
    if end - start > 256 {
        return false;
    }
    let raw = &text[start..end];
    if REFERENCE.is_match(raw) {
        return true;
    }
    let prefix = &text[..start];
    let left = &prefix[prefix.ceil_char_boundary(prefix.len().saturating_sub(128))..];
    let line = left.rsplit('\n').next().unwrap_or("").trim_start();
    if SENSITIVE.is_match(line) || PROVIDER.is_match(raw) {
        return false;
    }
    let value = raw.trim_end_matches([',', ')', '`', '?', '.']);
    if METADATA.is_match(value) || !file_path_presets(raw).is_empty() {
        return true;
    }
    if line.ends_with("git show ") && OBJECT.is_match(raw) {
        return true;
    }
    let name = value
        .strip_prefix('«')
        .and_then(|v| v.strip_suffix('»'))
        .unwrap_or(value);
    if LABEL.is_match(line) && NAME.is_match(name) {
        return true;
    }
    // Require wireless context for an otherwise ambiguous connection target.
    if line.ends_with("connected to ") && NAME.is_match(name) {
        let tail = &text[end..];
        let context = &tail[..tail.floor_char_boundary(tail.len().min(96))];
        let sentence = context
            .split('\n')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        return sentence.contains("wi-fi") || sentence.contains("wifi");
    }
    matches!(line, "commit " | "blob " | "git checkout ")
        && (7..=12).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl Effective {
    pub fn with_project(mut self, project: Profiles, ignore: &Ignore) -> Result<Self, ()> {
        self.project = ignore.compile()?;
        self.model = project.model.unwrap_or(self.model);
        self.gitleaks = project.gitleaks.unwrap_or(self.gitleaks);
        if ignore.presets.is_some() {
            self.ignore_count -= self.default_presets.len();
            self.default_presets = &[];
        }
        self.ignore_count += ignore.len();
        Ok(self)
    }

    pub fn ignores(&self, personal: &Matchers, text: &str, start: usize, end: usize) -> bool {
        personal.matches(text, start, end)
            || self.project.matches(text, start, end)
            || (!self.default_presets.is_empty() && DEFAULTS.matches(text, start, end))
    }

    pub fn ignores_prediction(
        &self,
        personal: &Matchers,
        text: &str,
        start: usize,
        end: usize,
    ) -> bool {
        if self.model == Model::Strict {
            return false;
        }
        static INVISIBLE: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(&anchored(INVISIBLE_CHARS)).unwrap());
        let value = &text[start..end];
        if (self.model == Model::Technical && technical_prediction(text, start, end))
            || INVISIBLE.is_match(value)
            || self.ignores(personal, text, start, end)
            || (self.default_presets.is_empty()
                && matches!(self.model, Model::Contextual | Model::Code)
                && CONTEXTUAL.matches(text, start, end))
            || (self.model == Model::Code && IDENTIFIERS.matches(text, start, end))
        {
            return true;
        }
        // Only our exact diagnostic format, never arbitrary short hex strings.
        if value.len() != 10 {
            return false;
        }
        let left = text.as_bytes()[..start]
            .iter()
            .rev()
            .take(80)
            .take_while(|&&b| b != b'\n')
            .count();
        let right = text.as_bytes()[end..]
            .iter()
            .take(48)
            .take_while(|&&b| b != b'\n')
            .count();
        text.get(start - left..end + right)
            .and_then(|line| DIAGNOSTIC.captures(line))
            .is_some_and(|c| c.get(1).unwrap().start() == left)
    }
}

#[test]
fn preset_labels_use_lowercase_hex_and_preserve_context() {
    let labels = |prefix: &str, value: &str| {
        let text = format!("{prefix}{value}");
        serde_json::to_value(matching_presets(&text, prefix.len(), text.len())).unwrap()
    };
    for n in [40, 64] {
        let full = "a".repeat(n);
        assert_eq!(labels("", &full), serde_json::json!(["git_hash"]));
        for bad in ["A", "g", "-", "９"] {
            assert_eq!(
                labels("", &full.replacen('a', bad, 1)),
                serde_json::json!([])
            );
        }
    }
    assert_eq!(
        labels("📝\nSHA1: ", &"a".repeat(40)),
        serde_json::json!(["git_hash", "checksum"])
    );
    for n in [7, 12] {
        assert_eq!(
            labels("commit ", &"f".repeat(n)),
            serde_json::json!(["git_short_hash"])
        );
    }
    for value in ["abcdef", "abcdef0123456", "abcdeF1", "abcdefg", "abcde-1"] {
        assert_eq!(labels("commit ", value), serde_json::json!([]));
    }
    assert_eq!(labels("token=", "abcdef1"), serde_json::json!([]));
}

#[test]
fn unix_permissions_require_a_complete_mode() {
    let mode = "drwxr-xr-x@";
    let line = format!("  {mode}  2 demo staff");
    assert_eq!(
        serde_json::to_value(matching_presets(&line, 2, 2 + mode.len())).unwrap(),
        serde_json::json!(["unix_permissions"])
    );
    assert!(matching_presets(&line, 2, line.len()).is_empty());
}

#[test]
fn shell_path_assignments_match_as_a_whole() {
    let path = format!(
        "/Users/demo/.local/cache/{}/skills/demo/references",
        "ab".repeat(32)
    );
    let labels =
        |value: &str| serde_json::to_value(matching_presets(value, 0, value.len())).unwrap();
    let both = serde_json::json!(["simple_file_path", "full_file_path"]);
    for value in [
        format!("ref={path};"),
        format!("_dir2={path}"),
        format!("{path};"),
    ] {
        assert_eq!(labels(&value), both);
    }
    assert_eq!(
        labels("ref=./docs/spec.md;"),
        serde_json::json!(["full_file_path"])
    );
    assert_eq!(
        labels("ref='/tmp/two words/demo';"),
        serde_json::json!(["full_file_path"])
    );
    for value in [
        "1ref=/tmp/demo;",
        "a-b=/tmp/demo;",
        "=/tmp/demo;",
        "ref=other=/tmp/demo;",
        "ref=/tmp/demo;;",
        "ref=/tmp/demo; echo",
        "ref=/tmp/demo;token=example",
        "ref=/tmp/demo extra",
        "ref=/tmp/demo?key=example;",
        "ref=/tmp/../demo;",
        "ref=/tmp/demo extra/path;",
        "ref='/tmp/demo;",
        "ref=/tmp/demo; extra/path",
    ] {
        assert_eq!(labels(value), serde_json::json!([]));
    }
    assert_eq!(
        labels(&format!("ref={};", "a".repeat(40))),
        serde_json::json!([])
    );
}

#[test]
fn file_flag_requires_one_path_argument() {
    let labels =
        |value: &str| serde_json::to_value(matching_presets(value, 0, value.len())).unwrap();
    let both = serde_json::json!(["simple_file_path", "full_file_path"]);
    for value in [
        "-f /private/tmp/demo.Ab12Cd34/archive.tgz",
        "-x /tmp/demo",
        "-C=/tmp/demo",
        "-F\t  '/tmp/demo';",
        "--full /tmp/demo",
        "--full=/tmp/demo",
        "--output-file_2='/tmp/demo'",
    ] {
        assert_eq!(labels(value), both);
    }
    for value in [r#"-f "./two words/demo""#, r#"--full="C:\My Files\demo""#] {
        assert_eq!(labels(value), serde_json::json!(["full_file_path"]));
    }
    assert_eq!(labels(&format!("--{}=/tmp/demo", "a".repeat(64))), both);
    assert_eq!(
        labels(&format!("--{}=/tmp/demo", "a".repeat(65))),
        serde_json::json!([])
    );
    for value in [
        "-f/tmp/demo",
        "-xf /tmp/demo",
        "-- /tmp/demo",
        "---full /tmp/demo",
        "--full/tmp/demo",
        "--full==/tmp/demo",
        "--full ref=/tmp/demo",
        "--full=/tmp/demo -x /tmp/other",
        "--full=/tmp/demo SyntheticCanary",
        "-x --full=/tmp/demo",
        "-f\n/tmp/demo",
        "-f ref=/tmp/demo",
        "-f /tmp/demo extra/file",
        "-f /tmp/demo SyntheticCanary",
        "-f /tmp/demo; echo",
        "-f '/tmp/demo\"",
        "-f /tmp/../demo",
        "-f /tmp/demo?key=example",
    ] {
        assert_eq!(labels(value), serde_json::json!([]));
    }
}

#[test]
fn file_path_presets_use_only_the_reported_span() {
    let labels = |text: &str, value: &str| {
        let start = text.find(value).unwrap();
        serde_json::to_value(matching_presets(text, start, start + value.len())).unwrap()
    };
    let simple = "/Users/demo/.local/share/sample/v0.3.0+local.7/bin/demo";
    let both = serde_json::json!(["simple_file_path", "full_file_path"]);
    assert_eq!(labels(simple, simple), both);
    assert_eq!(
        labels(&format!("{}  {simple}\n", "a".repeat(64)), simple),
        both
    );
    assert_eq!(labels(&format!("📄 {simple} extra"), simple), both);
    for path in [
        "/Users/demo/Library/Application Support/test/",
        "/private/tmp/two path/file.txt",
        r"C:\Users\demo\My Files\test.txt",
        "d:/work/project/main.rs",
        "./src/main.rs",
        r".\src\main.rs",
    ] {
        assert_eq!(labels(path, path), serde_json::json!(["full_file_path"]));
    }
    for text in [
        "/private/tmp/two path/some <secret>",
        "/private/tmp/two path/some SyntheticCanary",
        "/private/tmp/two path/some more.txt",
    ] {
        assert_eq!(labels(text, text), serde_json::json!([]));
        assert_eq!(labels(text, "/private/tmp/two"), both);
        assert_eq!(
            labels(text, "/private/tmp/two path/some"),
            serde_json::json!(["full_file_path"])
        );
    }
    for value in [
        "https://example.test/tmp/demo",
        "src/main.rs",
        "./",
        "../src/main.rs",
        "./tmp/../demo",
        "./a//demo",
        r"C:\tmp\..\demo",
        r"C:demo",
        r"C:\tmp/demo",
        r"\\server\share",
        "./a  b/file",
        "./a /file",
        "./ a/file",
        "./a\tb/file",
        "./a\nb/file",
        "./a?token=test",
        "./a#token",
        "/home//test",
    ] {
        assert_eq!(labels(value, value), serde_json::json!([]));
    }
}

#[test]
fn technical_noise_is_opt_in_and_bounded() {
    let skip = |model: &str, prefix: &str, value: &str| {
        let p: Profiles = toml::from_str(&format!("model='{model}'")).unwrap();
        let text = format!("{prefix}{value}");
        p.personal(&Ignore::default()).ignores_prediction(
            &Matchers::default(),
            &text,
            prefix.len(),
            text.len(),
        )
    };
    for (prefix, value) in [
        ("SSID: ", "CafeGuest_5G"),
        ("", "postgresql://localhost:5432/example"),
        ("", "job_id=12345678-2222-4444-aaaa-123456789012"),
        ("The network name is ", "Cafe-Mesh-5G."),
        ("Вижу сеть ", "«Office_5G»,"),
        ("", "WIFI:T:nopass;S:Cafe-guest;;"),
        ("", r#"{"projectId":"Example_345","open":4}"#),
        ("git show ", "abcdef123456:src/bin.rs"),
        (
            "Traceparent: ",
            "00-0123456789abcdef0123456789abcdef-123456789abcdef0-01",
        ),
        ("", "/tmp/example/settings.toml"),
        ("", "token=${DEPLOY_KEY}"),
        ("", "providerThreadId=12345678-2222-4444-aaaa-123456789012"),
        ("Build ", "thr_abcd9234xz"),
        ("commit ", "12abcd39ef,"),
        ("Check ", "trace_id=12345678-2222-4444-aaaa-123456789012?"),
        ("", "abcde12345abcde12345abcde12345ab  ui.bundle.js"),
    ] {
        assert!(skip("technical", prefix, value));
        assert!(!skip("standard", prefix, value));
        assert!(!skip("strict", prefix, value));
    }
    // Build synthetic credentials in memory, like the provider-format integration tests.
    let npm_example = format!("npm_{}", "123456789".repeat(4));
    let api_example = format!("sk-{}", "syntheticValue123456");
    let user_info = ["guest", "demo"].join(":");
    let database_example = format!("postgresql://{user_info}@localhost:5432/test");
    for (prefix, value) in [
        ("token=", "thr_abcd9234xz"),
        ("token=", "abcde12345abcde12345abcde12345ab  ui.bundle.js"),
        ("SSID: ", "Guest password=demo"),
        ("", database_example.as_str()),
        ("", "postgresql://localhost:5432/test?password=demo"),
        ("SSID: ", npm_example.as_str()),
        ("", "WIFI:T:WPA;S:Cafe;P:Example123;;"),
        ("", r#"{"projectId":"Example_345","password":42}"#),
        ("secret=", "/tmp/example/settings.toml"),
        ("", "token=${KEY}suffix"),
        ("SSID: ", api_example.as_str()),
        ("", "password=12345678-2222-4444-aaaa-123456789012"),
    ] {
        assert!(!skip("technical", prefix, value));
    }
}
