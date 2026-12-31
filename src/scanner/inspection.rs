//! Pure inspection policy over ranges validated at the detector boundary.
use super::{Weak, worker::Hit};
use crate::{
    domain::{Decision, Finding},
    tuning::{Effective, Matchers, Model},
};

pub(super) struct Policy<'a> {
    pub effective: &'a Effective,
    pub personal: &'a Matchers,
    pub git: bool,
    pub weak: Weak,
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

impl Policy<'_> {
    pub fn rules(&self, text: &str, mut hits: Vec<Finding>) -> Result<Vec<Finding>, ()> {
        if hits
            .iter()
            .any(|h| h.start >= h.end || text.get(h.start..h.end).is_none())
        {
            return Err(());
        }
        hits.retain(|h| {
            if h.category != "credential" {
                return true;
            }
            let range = h.value_range(text);
            !self
                .effective
                .ignores(self.personal, text, range.start, range.end)
        });
        Ok(hits)
    }

    pub fn worker_findings(
        &self,
        hits: Vec<Hit>,
        text: &str,
        model_only: bool,
    ) -> Result<Vec<Finding>, ()> {
        let weak = if self.git { self.weak } else { Weak::Review };
        let mut out = vec![];
        for h in hits {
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
                && self.effective.ignores(self.personal, text, h.start, h.end)
            {
                continue;
            }
            if h.source == "model"
                && category == "model_secret"
                && self
                    .effective
                    .ignores_prediction(self.personal, text, h.start, h.end)
            {
                continue;
            }
            out.push(Finding {
                category,
                start: h.start,
                end: h.end,
                model_prediction: h.source == "model",
                decision: if self.git
                    && h.source == "model"
                    && self.effective.model == Model::Strict
                {
                    Decision::Block
                } else {
                    decision
                },
            });
        }
        Ok(out)
    }
}
