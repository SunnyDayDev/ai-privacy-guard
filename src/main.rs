mod bb;
mod daemon;
mod domain;
mod git;
mod gitleaks;
mod hooks;
mod scanner;
mod setup;
mod tuning;
mod vault;

use clap::{Parser, Subcommand, ValueEnum};
use domain::{Decision, decide};
use scanner::Scanner;
use serde_json::{Value, json};
use setup::Mode;
use std::io::{Read, Write};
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
    /// Manage local encrypted Findings and reader keys.
    Vault {
        #[command(subcommand)]
        command: vault::Command,
    },
    /// Check a synthetic BB exception example from JSON on stdin without inference.
    BbPreview,
    /// Check UTF-8 text from stdin. Exit codes 0 clear, 1 findings, 2 incomplete.
    Scan {
        /// Record final Findings in an explicitly configured local vault.
        #[arg(long)]
        record: bool,
        /// Select an isolated detector instead of the configured context scan.
        #[arg(long, value_enum)]
        detector: Option<Detector>,
    },
    /// Mask UTF-8 stdin. Write only the resulting text, or exit 2 on failure.
    #[command(visible_alias = "mask")]
    Redact,
    /// Read or select personal hook enforcement. Direct scan and redact are unchanged.
    Mode {
        #[arg(value_enum)]
        selection: Option<Mode>,
    },
    /// Add hooks without overwriting existing policy.
    Init {
        /// Install per-user agent hooks without touching Git or project files.
        #[arg(long)]
        global: bool,
        #[arg(value_delimiter = ',')]
        targets: Vec<setup::Target>,
    },
    /// Manage the optional persistent model connection.
    Daemon {
        #[command(subcommand)]
        command: DaemonCommand,
    },
    /// Show project hooks and the per-user daemon state.
    Status {
        #[arg(long)]
        global: bool,
    },
    /// Read an agent lifecycle event on stdin.
    Hook { host: Host, event: String },
    /// Inspect Git additions or manage the repository policy. Defaults to staged.
    Git {
        #[command(subcommand)]
        command: Option<GitCommand>,
    },
}
#[derive(Subcommand)]
enum GitCommand {
    /// Inspect additions staged for commit.
    Staged,
    /// Inspect outgoing commits using Git's pre-push records on stdin.
    Push,
    /// Bind an approved push to the actual commit created by Git.
    PostCommit,
    /// List requests and unused approvals in this worktree.
    Reviews,
    /// Print one sensitive snippet as JSON. Use a full listed request ID and a 1-based finding number.
    Reveal { id: String, number: usize },
    /// Approve one request. Optionally authorize one push of the resulting commit.
    Approve {
        /// Full request ID or a unique prefix of at least 12 characters.
        id: String,
        #[arg(long, value_name = "REMOTE/BRANCH")]
        push_to: Option<String>,
    },
    /// Reject a pending request or revoke one unused approval.
    Reject { id: String },
    /// Remove all requests and approvals for this worktree.
    ClearReviews,
    /// Show the selected .ai-privacy-guard.toml policy and manage local trust.
    Policy {
        /// Trust the exact staged policy blob shown by this command.
        #[arg(long, value_name = "BLOB_ID", conflicts_with = "revoke")]
        trust: Option<String>,
        /// Forget the locally trusted policy.
        #[arg(long)]
        revoke: bool,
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

#[derive(serde::Serialize)]
struct ScanFinding<'a> {
    #[serde(flatten)]
    finding: &'a domain::Finding,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    presets: Vec<tuning::Preset>,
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
    let cli = match Cli::try_parse() {
        Ok(cli) => cli,
        Err(e) if e.use_stderr() && std::env::args_os().nth(1).is_some_and(|x| x == "vault") => {
            eprintln!("Invalid vault arguments. See privacy-guard vault --help.");
            return Ok(2);
        }
        Err(e) => e.exit(),
    };
    match cli.command {
        Action::Vault { command } => Ok(vault::run(command)),
        Action::BbPreview => {
            println!(
                "{}",
                serde_json::to_string(&bb::preview(&input()?)?).map_err(|_| ())?
            );
            Ok(0)
        }
        Action::Redact => {
            let text = input()?;
            let masked = Scanner::load()?.redact(&text)?;
            let mut out = std::io::stdout().lock();
            out.write_all(masked.as_bytes())
                .and_then(|_| out.flush())
                .map_err(|_| ())?;
            Ok(0)
        }
        Action::Scan { detector, record } => {
            let text = input()?;
            let scanner = Scanner::context()?;
            let hits = match detector {
                None => scanner.scan(&text, false)?,
                Some(Detector::Rules) => scanner.rules(&text)?,
                Some(Detector::Model) => scanner.model(&text)?,
            };
            // Opt in so older consumers with a strict JSON schema can still scan.
            let labels = std::env::var("APG_SHOW_PRESETS").as_deref() == Ok("1");
            let findings: Vec<_> = hits
                .iter()
                .map(|finding| {
                    let presets = if labels {
                        let range = finding.value_range(&text);
                        tuning::matching_presets(&text, range.start, range.end)
                    } else {
                        vec![]
                    };
                    ScanFinding { finding, presets }
                })
                .collect();
            let mut response =
                json!({"status":"complete","decision":decide(&hits),"findings":findings});
            if let Ok(context) = std::env::var("APG_BB_CONTEXT") {
                response["bb"] = json!(bb::check(&context, &scanner, &text, &hits)?);
            }
            if record
                && !(vault::Capture {
                    origin: "scan",
                    session: None,
                    event: None,
                    kind: "stdin",
                    exposure: false,
                    fields: std::slice::from_ref(&(0..text.len())),
                })
                .record(&text, &hits, true)
            {
                eprintln!("Privacy Guard vault recording failed.");
            }
            println!("{response}");
            Ok(u8::from(!hits.is_empty()))
        }
        Action::Hook { host, event } => {
            let data = input().and_then(|s| serde_json::from_str::<Value>(&s).map_err(|_| ()));
            println!("{}", hooks::handle(host, &event, data, setup::mode(None)?));
            Ok(0)
        }
        Action::Git { command } => match command.unwrap_or(GitCommand::Staged) {
            GitCommand::Staged => git::check(true),
            GitCommand::Push => git::check(false),
            GitCommand::PostCommit if setup::mode(None)? == Mode::Notify => Ok(0),
            GitCommand::PostCommit => git::review::post_commit(),
            GitCommand::Reveal { id, number } => git::review::reveal(&id, number),
            GitCommand::Reviews => git::review::command(git::review::Edit::List),
            GitCommand::Approve { id, push_to } => {
                git::review::command(git::review::Edit::Approve(id, push_to))
            }
            GitCommand::Reject { id } => git::review::command(git::review::Edit::Reject(id)),
            GitCommand::ClearReviews => git::review::command(git::review::Edit::Clear),
            GitCommand::Policy { trust, revoke } => git::policy::show(trust.as_deref(), revoke),
        },
        Action::Mode { selection } => {
            print!("{}", setup::mode(selection)?.text());
            Ok(0)
        }
        Action::Init {
            mut targets,
            global,
        } => {
            if targets.is_empty() {
                targets.extend([setup::Target::Codex, setup::Target::Claude]);
                if !global {
                    targets.push(setup::Target::Git);
                }
            }
            setup::configure(&targets, global)
        }
        Action::Status { global } => setup::configure(&[], global),
        Action::Daemon { command } => {
            match command {
                DaemonCommand::Enable => setup::set_autostart(true)?,
                DaemonCommand::Disable => setup::set_autostart(false)?,
                DaemonCommand::Start => {
                    let scanner = Scanner::load()?;
                    daemon::start(&scanner.daemon_path()?, scanner.daemon_container())?;
                }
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
