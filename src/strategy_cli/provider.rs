//! Personal selection and the one-shot strategy v1 process adapter.
use crate::{composition, process};
use privacy_guard::strategy::{Coverage, Mode, Policy};
use privacy_guard::{Decision, Finding};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Provider {
    strategy: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Request<'a> {
    version: u8,
    mode: Mode,
    keep_strong: bool,
    coverage: Coverage,
    findings: Vec<Descriptor<'a>>,
}

#[derive(Serialize)]
struct Descriptor<'a> {
    category: &'a str,
    decision: Decision,
    start: usize,
    end: usize,
    prediction: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Response {
    version: u8,
    indexes: Vec<usize>,
}

impl Provider {
    pub fn selected() -> Result<Option<Self>, ()> {
        let selected = composition::inspection::<Self>()?;
        if selected.as_ref().is_some_and(|p| !p.strategy.is_absolute()) {
            return Err(());
        }
        Ok(selected)
    }

    pub fn combine(
        &self,
        policy: Policy,
        coverage: Coverage,
        hits: &[Finding],
    ) -> Result<Vec<usize>, ()> {
        let request = Request {
            version: 1,
            mode: policy.mode,
            keep_strong: policy.keep_strong,
            coverage,
            findings: hits
                .iter()
                .map(|finding| Descriptor {
                    category: finding.category,
                    decision: finding.decision,
                    start: finding.start,
                    end: finding.end,
                    prediction: finding.model_prediction,
                })
                .collect(),
        };
        let data = serde_json::to_vec(&request).map_err(|_| ())?;
        if data.len() > 4 * 1024 * 1024 {
            return Err(());
        }
        let (code, reply) = process::invoke(&self.strategy, &[], data, 2)?;
        if code != 0 || reply.len() > 128 * 1024 {
            return Err(());
        }
        let response: Response = super::object(&reply)?;
        if response.version != 1 {
            return Err(());
        }
        Ok(response.indexes)
    }
}
