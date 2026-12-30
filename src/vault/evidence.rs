use super::{Error::Invalid, Result};
use crate::domain::Finding;
use serde::{Deserialize, Serialize};
use std::ops::Range;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Evidence {
    pub before: String,
    pub value: String,
    pub after: String,
}
impl Drop for Evidence {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.value.zeroize();
        self.before.zeroize();
        self.after.zeroize();
    }
}

pub(super) fn select(
    text: &str,
    field: Range<usize>,
    h: &Finding,
    all: &[Finding],
) -> Result<Evidence> {
    if text.len() > 524288
        || h.start >= h.end
        || h.start < field.start
        || h.end > field.end
        || text.get(field.clone()).is_none()
        || text.get(h.start..h.end).is_none()
    {
        return Err(Invalid);
    }
    let r = h.value_range(text);
    let value = text
        .get(r.clone())
        .filter(|s| !s.is_empty())
        .ok_or(Invalid)?;
    let mut out = Evidence {
        before: String::new(),
        value: value.to_owned(),
        after: String::new(),
    };
    // Uncertain overlap, too much work, or a marker that could precede key material.
    if all.len() > 64
        || all.iter().any(|other| other.category == "private_key")
        || h.category == "private_key"
    {
        return Ok(out);
    }
    let lo = text.ceil_char_boundary(r.start.saturating_sub(256).max(field.start));
    let hi = text.floor_char_boundary((r.end + 256).min(field.end));
    let mut hidden = Vec::new();
    for other in all {
        text.get(other.start..other.end).ok_or(Invalid)?;
        let span = other.value_range(text);
        if span != r && span.start < r.end && span.end > r.start {
            return Ok(out);
        }
        let token = &text[span];
        if token.is_empty() || token.len() > 1024 {
            return Ok(out);
        }
        for part in [lo..r.start, r.end..hi] {
            let from =
                text.ceil_char_boundary(part.start.saturating_sub(token.len()).max(field.start));
            let to = text.floor_char_boundary((part.end + token.len()).min(field.end));
            for (p, _) in text[from..to].match_indices(token) {
                let start = from + p;
                let end = start + token.len();
                if start < part.end && end > part.start {
                    hidden.push(start.max(part.start)..end.min(part.end));
                }
            }
        }
        // Always mask the reported span, including clipped and overlapping occurrences.
        if other.start < hi && other.end > lo && (other.end <= r.start || other.start >= r.end) {
            hidden.push(other.start..other.end);
        }
    }
    hidden.sort_by_key(|s| s.start);
    let render = |part: Range<usize>| {
        let mut pos = part.start;
        let mut result = String::new();
        for s in &hidden {
            if s.start >= part.end || s.end <= pos {
                continue;
            }
            if pos < s.start {
                result.push_str(&text[pos..s.start]);
            }
            result.push('*');
            pos = s.end.min(part.end);
        }
        result.push_str(&text[pos..part.end]);
        result
    };
    out.before = render(lo..r.start);
    out.after = render(r.end..hi);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{Decision, Finding};

    fn hit(start: usize, end: usize) -> Finding {
        Finding {
            start,
            end,
            category: "credential",
            decision: Decision::Review,
            model_prediction: false,
        }
    }

    #[test]
    fn bounded_and_masked() {
        let left = "🍎".repeat(90);
        let text = format!("{left}'alpha' and beta and alpha");
        let s = left.len();
        let hits = [hit(s, s + 7), hit(s + 12, s + 16)];
        let e = select(&text, 0..text.len(), &hits[0], &hits).unwrap();
        assert_eq!(e.value, "alpha");
        assert!(e.before.is_char_boundary(e.before.len()) && e.before.len() <= 256);
        assert!(!e.after.contains("beta") && !e.after.contains("alpha"));
        assert!(select(&text, 0..s + 4, &hits[0], &hits).is_err());
        assert!(select(&text, 0..text.len(), &hit(1, 2), &hits).is_err());
        let marker = Finding {
            category: "private_key",
            ..hit(s, s + 7)
        };
        let m = select(&text, 0..text.len(), &marker, &hits).unwrap();
        assert!(m.before.is_empty() && m.after.is_empty());
        let large = "a".repeat(524289);
        assert!(select(&large, 0..large.len(), &hit(0, large.len()), &[]).is_err());
    }
}
