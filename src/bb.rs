//! Optional BB adapter. A match annotates a scan and never changes its Decision.
use crate::{
    composition::account_dir,
    domain::{self, Decision, Finding},
    scanner::Scanner,
    tuning::{Ignore, Matchers, Preset, anchored},
};
use regex::{Regex, RegexBuilder};
use rustix::fs::OFlags;
use serde::{Deserialize, Serialize};
use std::{
    fs::OpenOptions,
    io::{ErrorKind, Read},
    os::unix::fs::OpenOptionsExt,
};

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Boundary {
    Dispatch,
    Audit,
}
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Operation {
    Startup,
    Followup,
    Steer,
}
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Delivery {
    Direct,
    Queued,
    Retry,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Context {
    version: u8,
    project: String,
    plugin: String,
    boundary: Boundary,
    operation: Operation,
    delivery: Option<Delivery>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    version: u8,
    bb: Rules,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rules {
    exceptions: Vec<Rule>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    name: Option<String>,
    enabled: Option<bool>,
    projects: Vec<String>,
    plugins: Vec<String>,
    boundaries: Vec<Boundary>,
    operations: Vec<Operation>,
    delivery: Option<Vec<Delivery>>,
    categories: Vec<String>,
    prefix: String,
    suffix: String,
    presets: Option<Vec<Preset>>,
    #[serde(default)]
    regex: Vec<String>,
}
struct Pattern {
    rule: Rule,
    prefix: Regex,
    suffix: Regex,
    value: Matchers,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id != "mixed"
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}

fn context_regex(pattern: &str) -> Result<Regex, ()> {
    if pattern.len() > 256 {
        return Err(());
    }
    // Parse in isolation too, so no expression can escape its anchors.
    let compile = |s: &str| {
        RegexBuilder::new(s)
            .size_limit(512 * 1024)
            .build()
            .map_err(|_| ())
    };
    compile(pattern)?;
    compile(&anchored(pattern))
}

impl Rule {
    fn compile(mut self) -> Result<Pattern, ()> {
        if self
            .name
            .as_ref()
            .is_some_and(|s| s.is_empty() || s.len() > 128 || s.chars().any(char::is_control))
            || self.projects.is_empty()
            || self.plugins.is_empty()
            || !self
                .projects
                .iter()
                .chain(&self.plugins)
                .all(|s| valid_id(s))
            || self.boundaries.is_empty()
            || self.operations.is_empty()
            || self.delivery.as_ref().is_some_and(Vec::is_empty)
            || self.categories != ["model_secret"]
        {
            return Err(());
        }
        let values = Ignore {
            presets: self.presets.take(),
            regex: std::mem::take(&mut self.regex),
        };
        if values.len() == 0 {
            return Err(());
        }
        Ok(Pattern {
            prefix: context_regex(&self.prefix)?,
            suffix: context_regex(&self.suffix)?,
            value: values.compile()?,
            rule: self,
        })
    }
}
impl Pattern {
    fn applies(&self, c: &Context) -> bool {
        let r = &self.rule;
        r.projects.contains(&c.project)
            && r.plugins.contains(&c.plugin)
            && r.boundaries.contains(&c.boundary)
            && r.operations.contains(&c.operation)
            && r.delivery
                .as_ref()
                .is_none_or(|ds| c.delivery.as_ref().is_some_and(|d| ds.contains(d)))
    }
    fn matches(&self, text: &str, h: &Finding) -> bool {
        self.value.matches(text, h.start, h.end)
            && self.prefix.is_match(&text[..h.start])
            && self.suffix.is_match(&text[h.end..])
    }
}

fn load() -> Result<Vec<Pattern>, ()> {
    let path = account_dir()?.join("bb.toml");
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(path)
    {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(_) => return Err(()),
    };
    if !file.metadata().map_err(|_| ())?.is_file() {
        return Err(());
    }
    let mut raw = String::new();
    file.take(16385).read_to_string(&mut raw).map_err(|_| ())?;
    if raw.len() > 16384 {
        return Err(());
    }
    let input: File = toml::from_str(&raw).map_err(|_| ())?;
    if input.version != 1 || input.bb.exceptions.len() > 32 {
        return Err(());
    }
    input.bb.exceptions.into_iter().map(Rule::compile).collect()
}

#[derive(Serialize)]
pub struct ResultInfo {
    version: u8,
    invalid: bool,
    pub(crate) matched: Vec<usize>,
}

fn evaluate(
    c: &Context,
    scanner: &Scanner,
    text: &str,
    hits: &[Finding],
    include_disabled: bool,
) -> Result<ResultInfo, ()> {
    if c.version != 1 || !valid_id(&c.project) || !valid_id(&c.plugin) {
        return Err(());
    }
    let mut info = ResultInfo {
        version: 1,
        invalid: false,
        matched: vec![],
    };
    let Ok(mut patterns) = load() else {
        info.invalid = true;
        return Ok(info);
    };
    patterns.retain(|p| (include_disabled || p.rule.enabled.unwrap_or(true)) && p.applies(c));
    // Bound repeated context matching. Use unfiltered built-ins even in model-only mode.
    if patterns.is_empty()
        || scanner.strict_model()
        || hits.is_empty()
        || hits.len() > 32
        || !domain::inspect(text)?.is_empty()
    {
        return Ok(info);
    }
    for (index, h) in hits.iter().enumerate() {
        if h.model_prediction
            && h.category == "model_secret"
            && h.decision == Decision::Review
            && patterns.iter().any(|p| p.matches(text, h))
        {
            info.matched.push(index);
        }
    }
    Ok(info)
}

pub fn check(raw: &str, scanner: &Scanner, text: &str, hits: &[Finding]) -> Result<ResultInfo, ()> {
    let c = serde_json::from_str(raw).map_err(|_| ())?;
    evaluate(&c, scanner, text, hits, false)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Example {
    context: Context,
    #[serde(default)]
    include_disabled: bool,
    prefix: String,
    value: String,
    suffix: String,
}

pub fn preview(raw: &str) -> Result<ResultInfo, ()> {
    let Example {
        context,
        include_disabled,
        prefix,
        value,
        suffix,
    } = serde_json::from_str(raw).map_err(|_| ())?;
    if value.is_empty() {
        return Err(());
    }
    let hit = Finding {
        category: "model_secret",
        start: prefix.len(),
        end: prefix.len() + value.len(),
        decision: Decision::Review,
        model_prediction: true,
    };
    let text = prefix + &value + &suffix;
    privacy_guard::validate_input(&text).map_err(|_| ())?;
    evaluate(
        &context,
        &Scanner::context()?,
        &text,
        &[hit],
        include_disabled,
    )
}
