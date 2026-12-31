//! Assemble the selected settings, detector adapters and pure inspection policy.
mod inspection;
mod settings;
mod source;
mod transport;
mod worker;

#[cfg(test)]
mod tests;

use crate::domain::{self, Decision, Finding};
use crate::tuning::{Effective, Matchers, Model};
use inspection::Policy;
use privacy_guard::validate_input;
use settings::Settings;
use std::path::{Path, PathBuf};
use transport::Budget;

pub(crate) use settings::{PolicySource, Weak};
pub(crate) use source::writable_toml;

#[derive(Default)]
pub struct Scanner {
    settings: Settings,
    source: Option<source::Identity>,
    personal: Matchers,
    effective: Effective,
    checked_allowlist_version: bool,
}

type Detector<'a, T> = &'a dyn Fn(&str) -> Result<T, ()>;

const DEFAULT_WORKER_BUDGET: Budget = Budget::Exchange(6);

/// A replacement worker returns a Worker API v1 batch. It cannot bypass the
/// same options, range and coverage checks as the installed transports.
pub(crate) struct Detectors<'a> {
    pub builtins: Detector<'a, Vec<Finding>>,
    pub worker: Option<Detector<'a, Vec<u8>>>,
    pub gitleaks: Option<Detector<'a, bool>>,
}

impl Scanner {
    fn from_settings(settings: Settings, source: Option<source::Identity>) -> Result<Self, ()> {
        let personal = settings.validate()?;
        let effective = settings.profiles.personal(&settings.ignore);
        Ok(Self {
            settings,
            source,
            personal,
            effective,
            checked_allowlist_version: false,
        })
    }

    pub fn load() -> Result<Self, ()> {
        let (settings, source) = source::load()?;
        Self::from_settings(settings, source)
    }

    pub fn context() -> Result<Self, ()> {
        let mut scanner = Self::load()?;
        if Path::new(".git").try_exists().map_err(|_| ())? {
            scanner.effective = crate::git::policy::Local::load(&scanner)?
                .resolve(None)?
                .profiles;
        }
        Ok(scanner)
    }

    pub fn personal_policy(&self, root: &Path) -> (Weak, PolicySource) {
        self.settings.personal_policy(root)
    }

    pub fn personal_profiles(&self) -> Effective {
        self.settings.profiles.personal(&self.settings.ignore)
    }

    pub fn gitleaks_rules(&self) -> &crate::gitleaks::Rules {
        &self.settings.gitleaks_rules
    }

    pub fn git_detectors(&self) -> impl serde::Serialize + '_ {
        // Preserve the exact four-element legacy binding for default TOML.
        #[derive(serde::Serialize)]
        struct Binding<'a>(
            Option<&'a settings::Worker>,
            Option<&'a Path>,
            &'a crate::tuning::Ignore,
            &'a crate::gitleaks::Rules,
            #[serde(skip_serializing_if = "Option::is_none")] Option<&'a source::Identity>,
        );
        Binding(
            self.settings.worker_for(true),
            self.settings.gitleaks.as_deref(),
            &self.settings.ignore,
            self.gitleaks_rules(),
            self.source.as_ref(),
        )
    }

    pub fn set_git_policy(&mut self, selection: &crate::git::policy::Selection) -> Result<(), ()> {
        if selection.gitleaks_rules.uses_allowlists()
            && !self.checked_allowlist_version
            && let Some(path) = &self.settings.gitleaks
        {
            crate::gitleaks::check_allowlist_version(path)?;
            self.checked_allowlist_version = true;
        }
        self.settings.git.weak = selection.effective;
        self.settings.gitleaks_rules = selection.gitleaks_rules.clone();
        self.effective = selection.profiles.clone();
        Ok(())
    }

    pub fn strict_model(&self) -> bool {
        self.effective.model == Model::Strict
    }

    pub fn autostart(&self) -> bool {
        self.settings.daemon
    }

    pub fn with_autostart(raw: &str, enabled: bool) -> Result<String, ()> {
        source::with_autostart(raw, enabled)
    }

    pub fn daemon_container(&self) -> Option<&str> {
        self.settings.daemon_container()
    }

    pub fn daemon_path(&self) -> Result<PathBuf, ()> {
        self.settings.daemon_path()
    }

    fn policy(&self, git: bool) -> Policy<'_> {
        Policy {
            personal: &self.personal,
            effective: &self.effective,
            git,
            weak: self.settings.git.weak,
        }
    }

    fn decode(&self, bytes: &[u8], text: &str, git: bool) -> Result<Vec<worker::Hit>, ()> {
        let options = self.settings.configured(git).map(|w| &w.options);
        worker::decode(options, bytes, text)
    }

    fn worker_findings(
        &self,
        bytes: &[u8],
        text: &str,
        model_only: bool,
        git: bool,
    ) -> Result<Vec<Finding>, ()> {
        self.policy(git)
            .worker_findings(self.decode(bytes, text, git)?, text, model_only)
    }

    pub fn model(&self, text: &str) -> Result<Vec<Finding>, ()> {
        self.model_with_budget(text, DEFAULT_WORKER_BUDGET)
    }

    pub fn model_interactive(&self, text: &str) -> Result<Vec<Finding>, ()> {
        self.model_with_budget(text, Budget::Interactive)
    }

    fn model_with_budget(&self, text: &str, budget: Budget) -> Result<Vec<Finding>, ()> {
        validate_input(text).map_err(|_| ())?;
        let response = self.settings.worker_response(text, "context", budget)?;
        self.worker_findings(&response, text, true, false)
    }

    pub fn redact(&self, text: &str) -> Result<String, ()> {
        validate_input(text).map_err(|_| ())?;
        let mut masks = domain::mask::builtins(text)?;
        if self.settings.worker.is_some() && !text.is_empty() {
            let response = self
                .settings
                .worker_response(text, "mask", DEFAULT_WORKER_BUDGET)?;
            for hit in self.decode(&response, text, false)? {
                masks.push(domain::mask::Mask::new(hit.start..hit.end, &hit.category)?);
            }
        }
        domain::mask::render(text, masks)
    }

    pub fn rules(&self, text: &str) -> Result<Vec<Finding>, ()> {
        validate_input(text).map_err(|_| ())?;
        self.policy(false).rules(text, domain::inspect(text)?)
    }

    pub fn scan(&self, text: &str, git: bool) -> Result<Vec<Finding>, ()> {
        let worker = |text: &str| {
            let (profile, budget) = if git {
                ("git", Budget::Exchange(170))
            } else {
                ("context", DEFAULT_WORKER_BUDGET)
            };
            self.settings.worker_response(text, profile, budget)
        };
        let gitleaks = |text: &str| {
            let path = self.settings.gitleaks.as_deref().ok_or(())?;
            self.gitleaks_rules()
                .detect(path, self.effective.gitleaks, text)
        };
        self.scan_with(
            text,
            git,
            Detectors {
                builtins: &domain::inspect,
                worker: self.settings.worker_for(git).is_some().then_some(&worker),
                gitleaks: self.settings.gitleaks.is_some().then_some(&gitleaks),
            },
        )
    }

    pub(crate) fn scan_with(
        &self,
        text: &str,
        git: bool,
        detectors: Detectors<'_>,
    ) -> Result<Vec<Finding>, ()> {
        validate_input(text).map_err(|_| ())?;
        let mut hits = self.policy(git).rules(text, (detectors.builtins)(text)?)?;
        if text.is_empty() {
            return Ok(hits);
        }
        if let Some(worker) = detectors.worker {
            hits.extend(self.worker_findings(&worker(text)?, text, false, git)?);
        }
        if git
            && let Some(gitleaks) = detectors.gitleaks
            && gitleaks(text)?
        {
            hits.push(Finding {
                category: "gitleaks",
                model_prediction: false,
                start: 0,
                end: text.len(),
                decision: Decision::Block,
            });
        }
        Ok(hits)
    }
}
