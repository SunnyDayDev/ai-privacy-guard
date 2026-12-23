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
}

impl Preset {
    fn pattern(self) -> Option<&'static str> {
        Some(match self {
            Self::GitShortHash | Self::Checksum => return None,
            Self::Uuid => r"(?i:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})",
            Self::GitHash => r"[0-9a-f]{40}|[0-9a-f]{64}",
            Self::GitRef => {
                r"refs/(?:heads|tags|remotes)/[A-Za-z0-9_][A-Za-z0-9_-]*(?:[./][A-Za-z0-9_-]+)*"
            }
            Self::EnvRef => {
                r"\$\{[A-Za-z_][A-Za-z0-9_]*\}|(?:\$|process\.env\.)[A-Za-z_][A-Za-z0-9_]*"
            }
            Self::EnvRefExtended => concat!(
                r#"(?:os|System)\.getenv\((?:"[A-Za-z_][A-Za-z0-9_]*"|'[A-Za-z_][A-Za-z0-9_]*')\)"#,
                r#"|os\.environ\[(?:"[A-Za-z_][A-Za-z0-9_]*"|'[A-Za-z_][A-Za-z0-9_]*')\]"#
            ),
            Self::CiRef => r"\$\{\{[ \t]*(?:secrets|vars)\.[A-Za-z_][A-Za-z0-9_]*[ \t]*\}\}",
            Self::TemplateRef => {
                r"\{\{[ \t]*\.?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*[ \t]*\}\}"
            }
            Self::Placeholder => {
                r"CHANGE_ME|(?:<YOUR_(?:TOKEN|PASSWORD|SECRET|API_KEY)>|REPLACE_WITH_(?:TOKEN|PASSWORD|SECRET|API_KEY))"
            }
            Self::DockerDigest => r"sha256:[0-9a-f]{64}",
            Self::Ulid => r"[0-7][0-9A-HJKMNP-TV-Z]{25}",
            Self::Redacted => r"\[(?:REDACTED|TOKEN|PASSWORD|SECRET)\]|\*{4,}",
        })
    }
}

#[derive(Clone, Default)]
pub struct Matchers {
    values: RegexSet,
    short_hash: bool,
    checksum: bool,
}

impl Matchers {
    fn matches(&self, text: &str, start: usize, end: usize) -> bool {
        let value = &text[start..end];
        if self.values.is_match(value) {
            return true;
        }
        // Only accept standalone fields, with the label on the same line.
        if !(self.short_hash || self.checksum)
            || text
                .as_bytes()
                .get(end)
                .is_some_and(|b| !b.is_ascii_whitespace())
            || !value
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return false;
        }
        let line = text.as_bytes()[..start]
            .iter()
            .rev()
            .take(40)
            .take_while(|&&b| b != b'\n')
            .count();
        if line == 40 {
            return false;
        }
        let prefix = text[start - line..start].trim_start_matches([' ', '\t']);
        if self.short_hash
            && (7..=12).contains(&value.len())
            && matches!(prefix, "commit " | "blob " | "git checkout ")
        {
            return true;
        }
        if !self.checksum {
            return false;
        }
        let label = prefix.trim_end_matches([' ', '\t']);
        let Some(label) = label.strip_suffix([':', '=']) else {
            return false;
        };
        matches!(
            (label.trim_end().to_ascii_lowercase().as_str(), value.len()),
            ("md5", 32)
                | ("sha1" | "sha-1", 40)
                | ("sha256" | "sha-256", 64)
                | ("sha512" | "sha-512", 128)
        )
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Ignore {
    pub presets: Vec<Preset>,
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
        self.presets.len() + self.regex.len()
    }
    pub fn compile(&self) -> Result<Matchers, ()> {
        if self.len() > 32 {
            return Err(());
        }
        for pattern in &self.regex {
            validate_expression(pattern)?;
        }
        let patterns = self
            .presets
            .iter()
            .filter_map(|p| p.pattern())
            .chain(self.regex.iter().map(String::as_str))
            .map(|s| format!(r"\A(?:{s})\z"));
        let values = RegexSetBuilder::new(patterns)
            .size_limit(1024 * 1024)
            .build()
            .map_err(|_| ())?;
        Ok(Matchers {
            values,
            short_hash: self.presets.contains(&Preset::GitShortHash),
            checksum: self.presets.contains(&Preset::Checksum),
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

#[derive(Clone, Default, Serialize)]
pub struct Effective {
    pub model: Model,
    pub gitleaks: Gitleaks,
    pub ignore_count: usize,
    #[serde(skip)]
    project: Matchers,
}

impl Profiles {
    pub fn personal(self, count: usize) -> Effective {
        Effective {
            model: self.model.unwrap_or_default(),
            gitleaks: self.gitleaks.unwrap_or_default(),
            ignore_count: count,
            ..Default::default()
        }
    }

    pub fn resolve(
        self,
        project: Self,
        ignore: &Ignore,
        personal_count: usize,
    ) -> Result<Effective, ()> {
        Ok(Effective {
            model: project.model.or(self.model).unwrap_or_default(),
            gitleaks: project.gitleaks.or(self.gitleaks).unwrap_or_default(),
            ignore_count: personal_count + ignore.len(),
            project: ignore.compile()?,
        })
    }
}

static CONTEXTUAL: LazyLock<Matchers> = LazyLock::new(|| {
    Ignore {
        presets: vec![
            Preset::GitShortHash,
            Preset::GitRef,
            Preset::Checksum,
            Preset::DockerDigest,
            Preset::EnvRefExtended,
            Preset::CiRef,
            Preset::EnvRef,
            Preset::Redacted,
        ],
        regex: vec![],
    }
    .compile()
    .unwrap()
});

static IDENTIFIERS: LazyLock<Matchers> = LazyLock::new(|| {
    Ignore {
        presets: vec![Preset::Uuid, Preset::GitHash],
        regex: vec![],
    }
    .compile()
    .unwrap()
});

static DIAGNOSTIC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"\APrivacy Guard • [a-z_]+ • blob ([0-9a-f]{10})",
        r" • line [0-9]+ • (?:report|review|block)\z"
    ))
    .unwrap()
});

impl Effective {
    pub fn ignores(&self, personal: &Matchers, text: &str, start: usize, end: usize) -> bool {
        personal.matches(text, start, end) || self.project.matches(text, start, end)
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
        let value = &text[start..end];
        if self.ignores(personal, text, start, end)
            || (matches!(self.model, Model::Contextual | Model::Code)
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
