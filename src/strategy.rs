//! Detector order, coverage, combination and safety constraints. No adapters.
use crate::{Decision, Finding, Incomplete};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Configured,
    Rules,
    Model,
    Both,
    Screen,
    Confirm,
    Reverse,
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fallback {
    #[default]
    Stop,
    Rules,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Coverage {
    Configured,
    Rules,
    Model,
    RulesModel,
    ModelRules,
    RulesFallback,
}

pub enum Step {
    Configured,
    Rules,
    Model,
    Done(Coverage),
}

#[derive(Clone, Copy)]
pub struct Policy {
    pub mode: Mode,
    pub keep_strong: bool,
    pub fallback: Fallback,
}

impl Policy {
    pub const CONFIGURED: Self = Self {
        mode: Mode::Configured,
        keep_strong: true,
        fallback: Fallback::Stop,
    };

    // Missing passes have not run. Only an isolated model failure can degrade.
    pub fn next(
        self,
        rules: Option<&[Finding]>,
        model: Option<Result<&[Finding], ()>>,
    ) -> Result<Step, Incomplete> {
        use Mode::*;
        Ok(match (rules, model) {
            (None, None) => match self.mode {
                Configured => Step::Configured,
                Rules | Both | Confirm => Step::Rules,
                Model | Screen | Reverse => Step::Model,
            },
            (_, Some(Err(()))) => match self.fallback {
                Fallback::Stop => return Err(Incomplete),
                Fallback::Rules if rules.is_none() => Step::Rules,
                Fallback::Rules => Step::Done(Coverage::RulesFallback),
            },
            (Some(hits), None) => match self.mode {
                Rules => Step::Done(Coverage::Rules),
                Confirm if hits.is_empty() || (self.keep_strong && hits.iter().all(block)) => {
                    Step::Done(Coverage::Rules)
                }
                _ => Step::Model,
            },
            (None, Some(Ok(hits))) => match self.mode {
                Model => Step::Done(Coverage::Model),
                Reverse if hits.is_empty() && !self.keep_strong => Step::Done(Coverage::Model),
                _ => Step::Rules,
            },
            (Some(_), Some(Ok(_))) => Step::Done(match self.mode {
                Both | Confirm => Coverage::RulesModel,
                _ => Coverage::ModelRules,
            }),
        })
    }

    pub fn combine(self, coverage: Coverage, hits: &[Finding]) -> Vec<usize> {
        if !matches!(coverage, Coverage::RulesModel | Coverage::ModelRules) {
            return (0..hits.len()).collect();
        }
        // Separate passes are always concatenated rules first.
        let split = hits.partition_point(|hit| !hit.model_prediction);
        let (rules, model) = hits.split_at(split);
        let mut selected = Vec::new();
        if matches!(self.mode, Mode::Confirm | Mode::Reverse) {
            for (i, rule) in rules.iter().enumerate() {
                if (self.keep_strong && block(rule)) || model.iter().any(|m| overlaps(rule, m)) {
                    selected.push(i);
                }
            }
        } else {
            for (i, rule) in rules.iter().enumerate() {
                if matches!(self.mode, Mode::Both) || block(rule) {
                    selected.push(i);
                }
            }
            let retained = selected.len();
            for (i, prediction) in model.iter().enumerate() {
                if !selected[..retained]
                    .iter()
                    .any(|&j| overlaps(&rules[j], prediction))
                {
                    selected.push(split + i);
                }
            }
        }
        selected
    }

    pub fn validate(
        self,
        coverage: Coverage,
        hits: &[Finding],
        indexes: &[usize],
    ) -> Result<(), Incomplete> {
        if indexes.last().is_some_and(|&i| i >= hits.len())
            || indexes.windows(2).any(|p| p[0] >= p[1])
            || (coverage == Coverage::RulesFallback && indexes.len() != hits.len())
        {
            return Err(Incomplete);
        }
        let mandatory = self.keep_strong || !matches!(self.mode, Mode::Confirm | Mode::Reverse);
        if mandatory
            && hits
                .iter()
                .enumerate()
                .any(|(i, h)| block(h) && indexes.binary_search(&i).is_err())
        {
            return Err(Incomplete);
        }
        Ok(())
    }
}

fn block(hit: &Finding) -> bool {
    hit.decision == Decision::Block
}

fn overlaps(a: &Finding, b: &Finding) -> bool {
    a.start < b.end && b.start < a.end
}
