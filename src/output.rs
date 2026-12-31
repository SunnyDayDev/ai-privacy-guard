//! Public scan response, shared by standalone inspection and BB strategy requests.
use crate::{
    domain::{self, decide},
    tuning,
};
use serde_json::{Value, json};

#[derive(serde::Serialize)]
struct ScanFinding<'a> {
    #[serde(flatten)]
    finding: &'a domain::Finding,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    presets: Vec<tuning::Preset>,
}

pub(crate) fn scan_response(text: &str, hits: &[domain::Finding]) -> Value {
    // Opt in so older consumers with a strict JSON schema can still scan.
    let labels = std::env::var("APG_SHOW_PRESETS").as_deref() == Ok("1");
    let findings: Vec<_> = hits
        .iter()
        .map(|finding| {
            let presets = if labels {
                let range = finding.value_range(text);
                tuning::matching_presets(text, range.start, range.end)
            } else {
                vec![]
            };
            ScanFinding { finding, presets }
        })
        .collect();

    json!({"status":"complete","decision":decide(hits),"findings":findings})
}
