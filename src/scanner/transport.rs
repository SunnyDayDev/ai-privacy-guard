//! Configuration and worker request adapters.
use super::settings::{Settings, Target, Worker};
use crate::process::{invoke_until, run};
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};

pub(super) enum Budget {
    /// Two seconds for the entire isolated model pass, including startup.
    Interactive,
    /// Seconds available for the worker exchange after negotiation.
    Exchange(u64),
}

pub(super) fn configuration(path: &Path, limit: usize) -> Result<Vec<u8>, ()> {
    let mut command = Command::new(path);
    command
        .env_clear()
        .env("HOME", std::env::var_os("HOME").ok_or(())?)
        .env("PATH", "/usr/bin:/bin");
    let deadline = Instant::now() + Duration::from_secs(2);
    let (code, reply) = run(
        command,
        br#"{"version":1,"operation":"load"}"#,
        deadline,
        limit,
    )?;
    (code == 0).then_some(reply).ok_or(())
}

impl Settings {
    fn daemon_uses_git(&self) -> bool {
        // A Git-only program must not replace the default context client.
        (self.worker.is_none() && !matches!(self.target(true), Some(Target::Program(_))))
            || matches!(self.target(false), Some(Target::Program(_)))
    }

    pub fn daemon_container(&self) -> Option<&str> {
        match self.target(self.daemon_uses_git()) {
            Some(Target::Container(name)) => Some(name),
            _ => None,
        }
    }

    pub fn daemon_path(&self) -> Result<PathBuf, ()> {
        let git = self.daemon_uses_git();
        if matches!(self.target(git), Some(Target::Program(_))) {
            return Err(());
        }
        self.worker_path(git)
    }

    fn worker_path(&self, git: bool) -> Result<PathBuf, ()> {
        if let Some(Worker::Executable(path)) = self.worker_for(git) {
            return Ok(path.clone());
        }
        Ok(PathBuf::from(std::env::var_os("HOME").ok_or(())?).join(".local/bin/privacy-filter"))
    }

    pub(super) fn worker_response(
        &self,
        text: &str,
        profile: &str,
        budget: Budget,
    ) -> Result<Vec<u8>, ()> {
        let window = Duration::from_secs(match budget {
            Budget::Interactive => 2,
            Budget::Exchange(seconds) => seconds,
        });
        let pass_deadline = matches!(budget, Budget::Interactive).then(|| Instant::now() + window);
        let git = profile == "git";
        let mut request =
            json!({"version":1,"profile":profile,"mode":"scan","items":[{"id":"1","text":text}]});
        if let Some(worker) = self.configured(git) {
            request["options"] = json!(worker.options);
        }
        let target = self.target(git);
        let path = match target {
            Some(Target::Program(path)) => path.clone(),
            _ => self.worker_path(git)?,
        };
        let container = if let Some(Target::Container(name)) = target {
            request["container"] = json!(name);
            Some(name.as_str())
        } else {
            None
        };
        let data = request.to_string().into_bytes();
        let session = if matches!(target, Some(Target::Program(_))) {
            None
        } else {
            let auto = self.daemon && path == self.daemon_path()?;
            crate::daemon::open(&path, container, auto, pass_deadline)?
        };
        let deadline = pass_deadline
            .or_else(|| Instant::now().checked_add(window))
            .ok_or(())?;
        if let Some(session) = session {
            return session.request(&data, deadline);
        }
        let (code, b) = invoke_until(&path, &[], &data, deadline)?;
        if code != 0 {
            return Err(());
        }
        Ok(b)
    }
}
