mod disclosure;
pub mod mask;

use regex::Regex;
use serde::Serialize;
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Allow,
    Review,
    Block,
}
#[derive(Serialize)]
pub struct Finding {
    pub category: &'static str,
    pub start: usize,
    pub end: usize,
    pub decision: Decision,
    #[serde(skip)]
    pub model_prediction: bool,
}
impl Finding {
    // Only the built-in assignment rule includes a pair of enclosing quotes.
    pub fn value_range(&self, text: &str) -> std::ops::Range<usize> {
        if self.category == "credential"
            && let [q @ (b'\'' | b'"'), .., end] = &text.as_bytes()[self.start..self.end]
            && q == end
        {
            return self.start + 1..self.end - 1;
        }
        self.start..self.end
    }
}

pub fn decide(hits: &[Finding]) -> Decision {
    if hits.iter().any(|h| h.decision == Decision::Block) {
        Decision::Block
    } else if hits.iter().any(|h| h.decision == Decision::Review) {
        Decision::Review
    } else {
        Decision::Allow
    }
}

static PATTERNS: LazyLock<Vec<(&str, Regex, Decision)>> = LazyLock::new(|| {
    use Decision::*;
    [
 ("private_key",r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----",Block),
 ("provider_token",r"(?i)\b(?:gh[pousr]_[a-z0-9_]{20,}|github_pat_[a-z0-9_]{20,}|sk-[a-z0-9_-]{16,}|AKIA[A-Z0-9]{16}|xox[baprs]-[a-z0-9-]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|\d{8,12}:[\w-]{30,})",Block),
 ("authorization",r#"(?i)\b(?:bearer|basic)[ \t]+([a-z0-9._+/=-]{8,})"#,Block),
 ("url_credentials",r#"(?i)[a-z][a-z0-9+.-]*://[^\s/:@]*:([^\s/@]+)@"#,Block),
 ("signed_url",r#"(?i)[?&](?:access_token|api_key|sig|signature|x-amz-signature|secret|password)=([^&\s"']+)"#,Review),
 ("credential",r#"(?i)(?:password|passwd|passphrase|pwd|token|secret|api[-_ ]?key|private[-_ ]?key|secret[-_ ]?key|access[-_ ]?key|пароль|токен|ключ api)\b["']?\s*(?:[:=]| is )\s*("[^"\r\n]+"|'[^'\r\n]+'|[^\s,;"']+)"#,Review),
 ].into_iter().chain(disclosure::RULES.iter().copied()).map(|(k,re,d)|(k,Regex::new(re).unwrap(),d)).collect()
});

pub fn inspect(text: &str) -> Result<Vec<Finding>, ()> {
    let mut hits = vec![];
    let mut values = std::collections::HashSet::new();
    for range in disclosure::export_values(text) {
        let hit = Finding {
            category: "credential",
            start: range.start,
            end: range.end,
            decision: Decision::Review,
            model_prediction: false,
        };
        values.insert(hit.value_range(text));
        hits.push(hit);
        if hits.len() > 4096 {
            return Err(());
        }
    }
    for (category, re, decision) in PATTERNS.iter() {
        for parts in re.captures_iter(text) {
            let m = parts.get(1).unwrap_or_else(|| parts.get(0).unwrap());
            let end = if *category == "credential" {
                let Some(end) = disclosure::credential_end(text, &parts, m) else {
                    continue;
                };
                end
            } else {
                m.end()
            };
            let hit = Finding {
                category,
                start: m.start(),
                end,
                decision: *decision,
                model_prediction: false,
            };
            if *category != "credential" || values.insert(hit.value_range(text)) {
                hits.push(hit);
            }
            if hits.len() > 4096 {
                return Err(());
            }
        }
    }
    Ok(hits)
}
