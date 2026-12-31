//! Typed personal settings shared by TOML, JSON and Configuration API v1.
use crate::tuning::{Ignore, Matchers, Profiles};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Settings {
    #[serde(default)]
    pub daemon: bool,
    pub worker: Option<Worker>,
    git_worker: Option<Worker>,
    pub gitleaks: Option<PathBuf>,
    #[serde(default)]
    pub gitleaks_rules: crate::gitleaks::Rules,
    #[serde(default)]
    pub git: GitPolicy,
    #[serde(default)]
    pub ignore: Ignore,
    #[serde(default)]
    pub profiles: Profiles,
}

pub(super) type Options = serde_json::Map<String, serde_json::Value>;

#[derive(Deserialize, serde::Serialize)]
#[serde(untagged)]
pub(super) enum Worker {
    Executable(PathBuf),
    Configured(WorkerConfig),
}

#[derive(Deserialize, serde::Serialize)]
#[serde(try_from = "toml::Table")]
pub(super) struct WorkerConfig {
    pub target: Target,
    pub options: Options,
}

#[derive(serde::Serialize)]
pub(super) enum Target {
    Container(String),
    Program(PathBuf),
}

impl TryFrom<toml::Table> for WorkerConfig {
    type Error = &'static str;

    fn try_from(mut table: toml::Table) -> Result<Self, Self::Error> {
        fn valid(value: &toml::Value, depth: usize) -> bool {
            if depth > 8 {
                return false;
            }
            match value {
                toml::Value::Datetime(_) => false,
                toml::Value::Float(f) => f.is_finite(),
                toml::Value::Array(a) => a.iter().all(|v| valid(v, depth + 1)),
                toml::Value::Table(t) => t.values().all(|v| valid(v, depth + 1)),
                _ => true,
            }
        }
        let target = match (table.remove("container"), table.remove("program")) {
            (Some(toml::Value::String(name)), None)
                if name.len() <= 64
                    && name.starts_with(|c: char| c.is_ascii_alphanumeric())
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)) =>
            {
                Target::Container(name)
            }
            (None, Some(toml::Value::String(path)))
                if Path::new(&path).is_absolute() && !path.contains('\0') =>
            {
                Target::Program(path.into())
            }
            _ => return Err("select one worker target"),
        };
        if !table.values().all(|v| valid(v, 1)) {
            return Err("invalid worker option");
        }
        let options = json!(table);
        if options.to_string().len() > 16384 {
            return Err("oversized worker options");
        }
        let serde_json::Value::Object(options) = options else {
            unreachable!()
        };
        Ok(Self { target, options })
    }
}

#[derive(Clone, Copy, Default, Deserialize, serde::Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Weak {
    Report,
    #[default]
    Review,
    Block,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct GitPolicy {
    #[serde(default)]
    pub weak: Weak,
    #[serde(default)]
    policy_source: PolicySource,
    #[serde(default)]
    projects: HashMap<PathBuf, PersonalOverride>,
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PolicySource {
    #[default]
    Snapshot,
    Worktree,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PersonalOverride {
    weak: Option<Weak>,
    policy_source: Option<PolicySource>,
}

impl Settings {
    pub fn validate(&self) -> Result<Matchers, ()> {
        let valid_path =
            |path: &Path| path.is_absolute() && !path.as_os_str().as_encoded_bytes().contains(&0);
        for worker in [&self.worker, &self.git_worker] {
            if let Some(Worker::Executable(path)) = worker
                && !valid_path(path)
            {
                return Err(());
            }
        }
        if self.gitleaks.as_deref().is_some_and(|p| !valid_path(p)) {
            return Err(());
        }
        self.gitleaks_rules.validate()?;
        self.ignore.compile()
    }

    pub fn personal_policy(&self, root: &Path) -> (Weak, PolicySource) {
        let project = self.git.projects.get(root);
        (
            project.and_then(|p| p.weak).unwrap_or(self.git.weak),
            project
                .and_then(|p| p.policy_source)
                .unwrap_or(self.git.policy_source),
        )
    }

    pub fn worker_for(&self, git: bool) -> Option<&Worker> {
        if git {
            self.git_worker.as_ref().or(self.worker.as_ref())
        } else {
            self.worker.as_ref()
        }
    }

    pub fn configured(&self, git: bool) -> Option<&WorkerConfig> {
        match self.worker_for(git) {
            Some(Worker::Configured(worker)) => Some(worker),
            _ => None,
        }
    }

    pub fn target(&self, git: bool) -> Option<&Target> {
        self.configured(git).map(|w| &w.target)
    }
}
