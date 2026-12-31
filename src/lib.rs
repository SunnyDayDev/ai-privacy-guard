#![doc = include_str!("../contracts/application/README.md")]
//! Host-independent inspection. Callers supply detectors and an optional
//! recorder. No configuration, runtime or global registry is needed.
use serde::Serialize;

pub mod strategy;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Allow,
    Review,
    Block,
}
#[derive(Clone, Serialize)]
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
            && let Some([q @ (b'\'' | b'"'), .., end]) = text.as_bytes().get(self.start..self.end)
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

/// Inspection could not establish complete, valid coverage. Contains no input.
#[derive(Debug, PartialEq, Eq)]
pub struct Incomplete;

/// Shared input boundary for inspection, isolated passes and masking.
pub fn validate_input(text: &str) -> Result<(), Incomplete> {
    if text.len() > 512 * 1024 || text.contains('\0') {
        return Err(Incomplete);
    }
    Ok(())
}

/// Binds validated Findings to the exact input on which they were located.
/// The borrowed input is deliberately excluded from serialization and Debug.
pub struct Inspection<'a> {
    text: &'a str,
    hits: Vec<Finding>,
    original: Option<Vec<Finding>>,
}

impl<'a> Inspection<'a> {
    /// Invoke one configured detector or strategy and reject a partial or
    /// malformed result as a whole. A failed operation has no Decision.
    pub fn run<E>(
        text: &'a str,
        detect: impl FnOnce(&str) -> Result<Vec<Finding>, E>,
    ) -> Result<Self, Incomplete> {
        validate_input(text)?;
        let hits = detect(text).map_err(|_| Incomplete)?;
        if hits
            .iter()
            .any(|hit| hit.start >= hit.end || text.get(hit.start..hit.end).is_none())
        {
            return Err(Incomplete);
        }
        Ok(Self {
            text,
            hits,
            original: None,
        })
    }

    /// Apply a single validated selection. The complete detection set remains
    /// available to mask neighboring values, even after narrowing.
    pub fn select(
        mut self,
        policy: strategy::Policy,
        coverage: strategy::Coverage,
        indexes: &[usize],
    ) -> Result<Self, Incomplete> {
        if self.original.is_some() {
            return Err(Incomplete);
        }
        policy.validate(coverage, &self.hits, indexes)?;
        if indexes.len() != self.hits.len() {
            let selected = indexes.iter().map(|&i| self.hits[i].clone()).collect();
            self.original = Some(std::mem::replace(&mut self.hits, selected));
        }
        Ok(self)
    }

    pub fn narrowed(&self) -> bool {
        self.original.is_some()
    }

    pub fn findings(&self) -> &[Finding] {
        &self.hits
    }

    pub fn decision(&self) -> Decision {
        decide(&self.hits)
    }

    /// Recording is a separate outcome. Never call a recorder on a clean
    /// result or let an unavailable recorder change the inspection.
    /// The recorder receives the text, selected Findings for persistence
    /// and all validated candidates for masking only.
    #[must_use]
    pub fn record(&self, save: impl FnOnce(&str, &[Finding], &[Finding]) -> bool) -> bool {
        self.hits.is_empty()
            || save(
                self.text,
                &self.hits,
                self.original.as_deref().unwrap_or(&self.hits),
            )
    }
}
