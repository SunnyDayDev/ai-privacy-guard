mod daemon;
mod domain;
mod git;
mod hooks;
mod scanner;
mod setup;

use clap::{Parser, Subcommand, ValueEnum};
use domain::{Decision, decide};
use scanner::Scanner;
use serde_json::{Value, json};
use std::io::Read;
use std::process::ExitCode;

#[derive(Clone, Copy, PartialEq, ValueEnum)]
enum Host {
    Codex,
    Claude,
}
#[derive(Parser)]
#[command(version, about = "Local credential checks for Git and AI tools")]
struct Cli {
    #[command(subcommand)]
    command: Action,
}
#[derive(Subcommand)]
enum Action {
    /// Check UTF-8 text from stdin. Exit codes 0 clear, 1 findings, 2 incomplete.
    Scan {
        /// Select an isolated detector instead of the configured context scan.
        #[arg(long, value_enum)]
        detector: Option<Detector>,
    },
    /// Add project hooks without overwriting existing policy.
    Init {
        #[arg(value_delimiter = ',', default_value = "git,codex,claude")]
        targets: Vec<setup::Target>,
    },
    /// Manage the optional persistent model connection.
    Daemon {
        #[command(subcommand)]
        command: DaemonCommand,
    },
    /// Show project hooks and the per-user daemon state.
    Status,
    /// Read an agent lifecycle event on stdin.
    Hook { host: Host, event: String },
    /// Inspect staged blobs, or outgoing revisions for pre-push.
    Git {
        #[arg(default_value = "staged")]
        stage: String,
    },
}
#[derive(Subcommand)]
enum DaemonCommand {
    /// Automatically start on the next matching CLI model request.
    Enable,
    /// Disable automatic startup without closing a running connection.
    Disable,
    /// Start a persistent connection using the configured worker.
    Start,
    /// Report daemon state without starting it.
    Status,
    /// Close the connection and stop the daemon without stopping Docker.
    #[command(visible_alias = "kill")]
    Stop,
}
#[derive(Clone, Copy, ValueEnum)]
enum Detector {
    Rules,
    Model,
}

fn input() -> Result<String, ()> {
    let mut s = String::new();
    std::io::stdin()
        .take(4194305)
        .read_to_string(&mut s)
        .map_err(|_| ())?;
    if s.len() > 4194304 {
        return Err(());
    }
    Ok(s)
}
fn run() -> Result<u8, ()> {
    match Cli::parse().command {
        Action::Scan { detector } => {
            let text = input()?;
            let hits = match detector {
                None => Scanner::load()?.scan(&text, false)?,
                Some(Detector::Rules) => Scanner::default().scan(&text, false)?,
                Some(Detector::Model) => Scanner::load()?.model(&text)?,
            };
            println!(
                "{}",
                json!({"status":"complete","decision":decide(&hits),"findings":hits})
            );
            Ok(u8::from(!hits.is_empty()))
        }
        Action::Hook { host, event } => {
            let data = input().and_then(|s| serde_json::from_str::<Value>(&s).map_err(|_| ()));
            println!("{}", hooks::handle(host, &event, data));
            Ok(0)
        }
        Action::Git { stage } => git::check(&stage),
        Action::Init { targets } => setup::configure(&targets),
        Action::Status => setup::configure(&[]),
        Action::Daemon { command } => {
            match command {
                DaemonCommand::Enable => setup::set_autostart(true)?,
                DaemonCommand::Disable => setup::set_autostart(false)?,
                DaemonCommand::Start => daemon::start(&Scanner::load()?.daemon_path()?)?,
                DaemonCommand::Status => (),
                DaemonCommand::Stop => daemon::stop()?,
            }
            println!("{}", setup::daemon_status());
            Ok(0)
        }
    }
}
fn main() -> ExitCode {
    std::panic::set_hook(Box::new(|_| eprintln!("Privacy Guard internal error")));
    match run() {
        Ok(code) => ExitCode::from(code),
        Err(()) => {
            eprintln!(
                "Privacy Guard could not complete the operation. Check input limits, local detectors and project permissions."
            );
            ExitCode::from(2)
        }
    }
}
