//! Render validated original byte ranges without accepting replacement text.
use regex::Regex;
use std::{ops::Range, sync::LazyLock};

// Worker API categories in conflict priority order. Never interpolate a
// provider's label, rule ID or response text directly into the output.
static LABELS: LazyLock<Vec<&str>> = LazyLock::new(|| {
    #[derive(serde::Deserialize)]
    struct Categories<'a> {
        #[serde(borrow)]
        mandatory: Vec<&'a str>,
        #[serde(borrow)]
        optional: Vec<&'a str>,
    }
    let mut labels: Categories =
        serde_json::from_str(include_str!("../../engine/categories.json")).unwrap();
    labels.mandatory.extend(labels.optional);
    labels.mandatory
});

pub struct Mask {
    range: Range<usize>,
    priority: usize,
}

impl Mask {
    pub fn new(range: Range<usize>, label: &str) -> Result<Self, ()> {
        let priority = LABELS.iter().position(|&s| s == label).ok_or(())?;
        Ok(Self { range, priority })
    }
}

// Scan intentionally reports assignments under one broad category. Refine
// only explicit labels for display, without changing the inspection Decision.
fn assignment(prefix: &str) -> &'static str {
    static PASSWORD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)(?:password|passwd|passphrase|pwd|пароль)["']?\s*(?:[:=]| is |>)\s*$"#)
            .unwrap()
    });
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)(?:token|токен|api[-_ ]?key|private[-_ ]?key|access[-_ ]?key|ключ api)["']?\s*(?:[:=]| is |>)\s*$"#).unwrap()
    });
    let prefix = &prefix[prefix.ceil_char_boundary(prefix.len().saturating_sub(128))..];
    if PASSWORD.is_match(prefix) {
        "PASSWORD"
    } else if TOKEN.is_match(prefix) {
        "TOKEN"
    } else {
        "SECRET"
    }
}

pub fn builtins(text: &str) -> Result<Vec<Mask>, ()> {
    let mut masks = Vec::new();
    // Bound repeated footer searches for malformed, nested key blocks.
    let mut search_budget = 4 * 1024 * 1024usize;
    for hit in super::inspect(text)? {
        let mut range = hit.value_range(text);
        let label = match hit.category {
            "private_key" => {
                // Inspection only needs a header. An unfinished key has no
                // trustworthy boundary before the end of the input.
                let footer = text[range.clone()].replacen("BEGIN", "END", 1);
                range.end = text[range.end..]
                    .find(&footer)
                    .map_or(text.len(), |i| range.end + i + footer.len());
                search_budget = search_budget.checked_sub(range.len()).ok_or(())?;
                "TOKEN"
            }
            "credential" => assignment(&text[..hit.start]),
            "password" | "url_credentials" => "PASSWORD",
            "authorization" | "provider_token" => "TOKEN",
            "signed_url" => "SECURE_URL",
            "otp" => "OTP",
            _ => return Err(()),
        };
        masks.push(Mask::new(range, label)?);
    }
    Ok(masks)
}

pub fn render(text: &str, mut masks: Vec<Mask>) -> Result<String, ()> {
    masks.sort_unstable_by_key(|m| m.range.start);
    let mut masks = masks.into_iter().peekable();
    let mut output = String::with_capacity(text.len());
    let mut last = 0;
    while let Some(mut mask) = masks.next() {
        while let Some(next) = masks.next_if(|m| m.range.start < mask.range.end) {
            mask.range.end = mask.range.end.max(next.range.end);
            mask.priority = mask.priority.min(next.priority);
        }
        output.push_str(text.get(last..mask.range.start).ok_or(())?);
        output.push('[');
        output.push_str(LABELS[mask.priority]);
        output.push(']');
        last = mask.range.end;
    }
    output.push_str(text.get(last..).ok_or(())?);
    Ok(output)
}

#[test]
fn public_placeholders_in_priority_order() {
    let labels = [
        "PASSWORD",
        "OTP",
        "LICENSE_KEY",
        "SECURE_URL",
        "TOKEN",
        "DOCUMENT_ID",
        "ACCOUNT_NUMBER",
        "SECRET",
        "EMAIL",
        "PHONE",
        "ADDRESS",
        "PRIVATE_DATE",
        "PERSON",
    ];
    assert_eq!(LABELS.as_slice(), labels);
    for (index, label) in labels.iter().enumerate() {
        let masks = labels[index..]
            .iter()
            .rev()
            .map(|s| Mask::new(0..1, s).unwrap())
            .collect();
        assert_eq!(render("a", masks).unwrap(), format!("[{label}]"));
    }
}
