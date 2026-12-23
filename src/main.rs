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
    Scan,
    /// Add project hooks without overwriting existing policy.
    Init {
        #[arg(value_delimiter = ',', default_value = "git,codex,claude")]
        targets: Vec<setup::Target>,
    },
    /// Show managed hook registrations for this directory.
    Status,
    /// Read an agent lifecycle event on stdin.
    Hook { host: Host, event: String },
    /// Inspect staged blobs, or outgoing revisions for pre-push.
    Git {
        #[arg(default_value = "staged")]
        stage: String,
    },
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
        Action::Scan => {
            let hits = Scanner::load()?.scan(&input()?, false)?;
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
