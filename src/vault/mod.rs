mod access;
mod bb;
mod capture;
mod crypto;
mod database;
mod files;
mod maintenance;
mod program;
mod protection;
mod protocol;
mod selection;
mod transport;
pub use capture::Capture;
mod evidence;

#[derive(Debug, Clone, Copy)]
pub(crate) enum Error {
    Invalid,
    Unsafe,
    Unavailable,
    Incompatible,
    Denied,
    Conflict,
    Unconfigured,
    Paused,
}
type Result<T> = std::result::Result<T, Error>;
impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        Self::Unavailable
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::Invalid
    }
}

mod records;
mod store;
use Error::*;
use crypto::*;
use files::{public, reader, write_new};
use protection::*;
use records::*;
use selection::Target;
use serde_json::{Value, json};
use std::io::{IsTerminal, Write};
use std::path::PathBuf;
use store::*;
use uuid::Uuid;

#[derive(clap::Subcommand)]
pub enum Command {
    /// Read one local version 1 JSON request on stdin.
    Request,
    /// Preview or confirm logical deletion of selected records.
    Clear(maintenance::Clear),
    /// Re-encrypt all evidence under a new master.
    Rotate(maintenance::Rotation),
    /// Remove one recipient and re-encrypt for the survivors.
    Revoke {
        fingerprint: String,
        #[command(flatten)]
        rotation: maintenance::Rotation,
    },
    /// Permanently discard an unrecoverable vault and all registrations.
    Reset {
        #[arg(long)]
        confirm: Option<Uuid>,
    },
    /// Handle one authenticated reader frame. No ingestion or deletion.
    Reader,
    /// Prove possession and request registration of a second device.
    Enroll {
        #[arg(long)]
        private_key: PathBuf,
        #[command(flatten)]
        connection: access::Connection,
    },
    /// Approve a pending device after independently comparing its fingerprint.
    Approve {
        request: Uuid,
        #[arg(long)]
        private_key: PathBuf,
        #[arg(long)]
        confirm: String,
        #[command(flatten)]
        connection: access::Connection,
    },
    /// Generate a reader pair. Neither file may exist.
    Keygen {
        #[arg(long)]
        public_key: PathBuf,
        #[arg(long)]
        private_key: PathBuf,
    },
    /// Show a public key fingerprint for independent verification.
    Fingerprint {
        #[arg(long)]
        public_key: PathBuf,
    },
    /// Enable encrypted capture or deliberately initialize a named plaintext store.
    Init {
        #[arg(long, required_unless_present = "plaintext")]
        public_key: Option<PathBuf>,
        /// Anyone with file access can read retained evidence. Confirm the store name.
        #[arg(long, conflicts_with = "public_key")]
        plaintext: bool,
        #[arg(long)]
        confirm: String,
    },
    /// Show capture status and registered public fingerprints.
    Status,
    Enable,
    Disable,
    /// List metadata without unlocking evidence.
    List {
        #[arg(long)]
        session: Option<Uuid>,
        #[arg(long, default_value_t = 50)]
        limit: usize,
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Display a single Finding in a private terminal for ten seconds.
    Reveal {
        #[command(flatten)]
        connection: access::Connection,
        /// Finding UUID or match:UUID for a value without context.
        id: String,
        #[arg(long, required_unless_present = "plaintext")]
        private_key: Option<PathBuf>,
        /// Display one local plaintext record on the controlling terminal.
        #[arg(long, conflicts_with_all = ["private_key", "host", "vault"])]
        plaintext: bool,
    },
}
fn status(s: &Store) -> Result<Value> {
    let mut recipients = vec![];
    for r in &s.header.recipients {
        recipients
            .push(json!({"fingerprint":fingerprint(&decode(&r.public)?),"verified":r.verified}));
    }
    let mut result = json!({"version":1,"id":s.header.id,"revision":s.header.revision+u64::from(s.dirty),"generation":s.header.generation,
    "status":if s.header.enabled{"enabled"}else{"paused"},"recipients":recipients});
    if s.protection == Protection::Plaintext {
        result["protection"] = json!(s.protection);
    }
    Ok(result)
}
fn terminal(mut e: evidence::Evidence, match_only: bool) -> Result<()> {
    if match_only {
        use zeroize::Zeroize;
        e.before.zeroize();
        e.after.zeroize();
    }
    let mut tty = std::fs::OpenOptions::new().write(true).open("/dev/tty")?;
    if !tty.is_terminal() {
        return Err(Denied);
    }
    let clean = |s: &str| {
        zeroize::Zeroizing::new(
            s.chars()
                .map(|c| if c.is_control() { '�' } else { c })
                .collect::<String>(),
        )
    };
    write!(
        tty,
        "\x1b[?1049h\x1b[2J\x1b[H{}\x1b[7m{}\x1b[0m{}",
        clean(&e.before).as_str(),
        clean(&e.value).as_str(),
        clean(&e.after).as_str()
    )?;
    tty.flush()?;
    drop(e);
    std::thread::sleep(std::time::Duration::from_secs(10));
    write!(tty, "\x1b[0m\x1b[2J\x1b[?1049l")?;
    Ok(())
}
fn execute(cmd: Command) -> Result<Value> {
    use Command::*;
    // Do not open a reader key, connect, ingest a frame or run an unsupported
    // mutation for an account-only store.
    if matches!(
        &cmd,
        Request
            | Reader
            | Rotate(_)
            | Revoke { .. }
            | Enroll { .. }
            | Approve { .. }
            | Reveal {
                plaintext: false,
                ..
            }
    ) {
        Target::resolve()?.protection().require_encrypted()?;
    }
    match cmd {
        Clear(c) => transaction(|s| c.execute(s)),
        Rotate(r) => transaction(|s| r.execute(s, None)),
        Revoke {
            fingerprint,
            rotation,
        } => transaction(|s| rotation.execute(s, Some(fingerprint))),
        Reset { confirm } => maintenance::reset(confirm),
        Request => protocol::request(false),
        Reader => protocol::request(true),
        Enroll {
            private_key,
            connection,
        } => connection.authorize(&reader(&private_key)?, access::Intent::Enroll),
        Approve {
            request,
            private_key,
            confirm,
            connection,
        } => connection.authorize(
            &reader(&private_key)?,
            access::Intent::Approve { request, confirm },
        ),
        Keygen {
            public_key,
            private_key,
        } => {
            if public_key == private_key || public_key.try_exists()? || private_key.try_exists()? {
                return Err(Conflict);
            }
            let k = FileKey::generate()?;
            write_new(&private_key, k.private_pem()?.as_bytes())?;
            write_new(&public_key, k.public_pem()?.as_bytes())?;
            Ok(json!({"fingerprint":fingerprint(&k.public())}))
        }
        Fingerprint { public_key } => Ok(json!({"fingerprint":fingerprint(&public(&public_key)?)})),
        Init {
            public_key,
            plaintext,
            confirm,
        } => {
            let target = Target::resolve()?;
            if plaintext {
                target.confirm_plaintext(&confirm)?;
                return init(target, None);
            }
            target.protection().require_encrypted()?;
            let pk = public(&public_key.ok_or(Invalid)?)?;
            if fingerprint(&pk) != confirm {
                return Err(Denied);
            }
            init(target, Some(&pk))
        }
        Status => match transaction(|s| status(s)) {
            Err(Unconfigured) => {
                let mut result = json!({"status":"unconfigured","version":1});
                if Target::resolve()?.protection() == Protection::Plaintext {
                    result["protection"] = json!(Protection::Plaintext);
                }
                Ok(result)
            }
            r => r,
        },
        Enable | Disable => transaction(|s| {
            let enabled = matches!(cmd, Enable);
            s.dirty = s.header.enabled != enabled;
            s.header.enabled = enabled;
            status(s)
        }),
        List {
            session,
            limit,
            cursor,
        } => transaction(|s| list(s, session, limit, cursor.as_deref())),
        Reveal {
            id,
            plaintext,
            private_key,
            connection,
        } => {
            if !std::io::stdout().is_terminal() || !std::io::stdin().is_terminal() {
                return Err(Denied);
            }
            let match_only = id.starts_with("match:");
            let id = id
                .strip_prefix("match:")
                .unwrap_or(&id)
                .parse()
                .map_err(|_| Invalid)?;
            if plaintext {
                let evidence = transaction(|s| find(s, id)?.reveal(s, protection::Reader::Local))?;
                terminal(evidence, match_only)?;
                return Ok(Value::Null);
            }
            let k = reader(&private_key.ok_or(Invalid)?)?;
            if connection.host.is_some() || connection.vault.is_some() {
                return connection.authorize_scoped(&k, access::Intent::Reveal { id }, match_only);
            }
            let e = transaction(|s| {
                let e = find(s, id)?.reveal(s, protection::Reader::Registered(&k))?;
                for r in &mut s.header.recipients {
                    if r.public == encode(&k.public()) && !r.verified {
                        r.verified = true;
                        s.dirty = true;
                    }
                }
                Ok(e)
            })?;
            drop(k);
            terminal(e, match_only)?;
            Ok(Value::Null)
        }
    }
}
pub fn run(cmd: Command) -> u8 {
    match execute(cmd) {
        Ok(value) => {
            if !value.is_null() {
                println!("{value}")
            }
            0
        }
        Err(err) => {
            eprintln!("Privacy Guard vault: {err:?}");
            2
        }
    }
}
