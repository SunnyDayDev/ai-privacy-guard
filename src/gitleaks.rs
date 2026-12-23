//! A data-only subset of the native Gitleaks configuration for stdin scans.
use crate::tuning::{Gitleaks, validate_expression};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::Write;
use std::path::Path;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Rules {
    enable: Option<Vec<String>>,
    #[serde(default)]
    rules: Vec<Rule>,
    #[serde(default)]
    allowlists: Vec<Allowlist>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    id: String,
    regex: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Allowlist {
    target_rules: Option<Vec<String>>,
    regexes: Vec<String>,
}

fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn validate_ids(ids: &[String]) -> Result<(), ()> {
    let mut seen = HashSet::new();
    if ids.is_empty() || ids.len() > 64 || ids.iter().any(|id| !valid_id(id) || !seen.insert(id)) {
        return Err(());
    }
    Ok(())
}

impl Rules {
    pub fn uses_allowlists(&self) -> bool {
        !self.allowlists.is_empty()
    }

    pub fn is_empty(&self) -> bool {
        self.enable.is_none() && self.rules.is_empty() && self.allowlists.is_empty()
    }

    pub fn validate(&self) -> Result<(), ()> {
        if let Some(ids) = &self.enable {
            validate_ids(ids)?;
        }
        let mut ids = HashSet::new();
        let mut budget = 32usize;
        for rule in &self.rules {
            budget = budget.checked_sub(1).ok_or(())?;
            if !valid_id(&rule.id) || !ids.insert(&rule.id) {
                return Err(());
            }
            validate_expression(&rule.regex)?;
        }
        for list in &self.allowlists {
            if let Some(targets) = &list.target_rules {
                validate_ids(targets)?;
            }
            if list.regexes.is_empty() {
                return Err(());
            }
            budget = budget.checked_sub(list.regexes.len()).ok_or(())?;
            for pattern in &list.regexes {
                validate_expression(pattern)?;
            }
        }
        Ok(())
    }

    pub fn merge(&mut self, project: Self) -> Result<(), ()> {
        if project.enable.is_some() {
            self.enable = project.enable;
        }
        self.rules.extend(project.rules);
        self.allowlists.extend(project.allowlists);
        self.validate()
    }

    // Only counts are public. The full policy participates in the private review hash.
    pub fn summary(&self) -> serde_json::Value {
        serde_json::json!({
            "enabled_count": self.enable.as_ref().map(Vec::len),
            "custom_rules": self.rules.len(),
            "allowlists": self.allowlists.len(),
        })
    }

    fn config(&self) -> Result<Option<tempfile::NamedTempFile>, ()> {
        if self.rules.is_empty() && self.allowlists.is_empty() {
            return Ok(None);
        }
        let lists: Vec<_> = self
            .allowlists
            .iter()
            .map(|list| {
                let regexes: Vec<_> = list
                    .regexes
                    .iter()
                    .map(|p| format!(r"\A(?:{p})\z"))
                    .collect();
                let mut native = serde_json::json!({"regexes":regexes});
                if let Some(ids) = &list.target_rules {
                    native["targetRules"] = serde_json::json!(ids);
                }
                native
            })
            .collect();
        let native = serde_json::json!({
            "extend":{"useDefault":true},
            "rules":self.rules,
            "allowlists":lists,
        });
        let config = toml::to_string(&native).map_err(|_| ())?;
        let mut file = tempfile::Builder::new()
            .suffix(".toml")
            .tempfile()
            .map_err(|_| ())?;
        file.write_all(config.as_bytes()).map_err(|_| ())?;
        Ok(Some(file))
    }

    pub fn detect(&self, path: &Path, profile: Gitleaks, text: &str) -> Result<bool, ()> {
        let config = self.config()?;
        let mut args = vec!["stdin", "--no-banner", "--redact", "--exit-code", "42"];
        if profile != Gitleaks::Standard {
            args.push("--ignore-gitleaks-allow");
        }
        if profile == Gitleaks::Deep {
            args.extend(["--max-decode-depth", "10"]);
        }
        if let Some(file) = &config {
            args.extend(["--config", file.path().to_str().ok_or(())?]);
        }
        if let Some(ids) = &self.enable {
            for id in ids {
                args.extend(["--enable-rule", id.as_str()]);
            }
        }
        match crate::scanner::invoke(path, &args, text.as_bytes().to_vec(), 15)?.0 {
            0 => Ok(false),
            42 => Ok(true),
            _ => Err(()),
        }
    }
}

// Check once per Git operation before relying on native targetRules support.
pub fn check_allowlist_version(path: &Path) -> Result<(), ()> {
    let (code, raw) = crate::scanner::invoke(path, &["version"], vec![], 5)?;
    let v = std::str::from_utf8(&raw).map_err(|_| ())?.trim();
    let mut parts = v.strip_prefix('v').unwrap_or(v).split('.');
    if code != 0
        || parts.next() != Some("8")
        || parts
            .next()
            .and_then(|m| m.parse::<u32>().ok())
            .is_none_or(|m| m < 25)
        || parts.next().and_then(|p| p.parse::<u32>().ok()).is_none()
        || parts.next().is_some()
    {
        eprintln!(
            "Privacy Guard requires Gitleaks 8.25 or newer in the 8.x series for allowlists."
        );
        return Err(());
    }
    Ok(())
}
