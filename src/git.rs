use crate::{Decision, Scanner, decide};
use std::{
    collections::HashSet,
    fs::OpenOptions,
    io::{BufRead, Write},
    process::Command,
};

pub fn git(args: &[&str]) -> Result<String, ()> {
    let output = Command::new("git").args(args).output().map_err(|_| ())?;
    if !output.status.success() {
        return Err(());
    }
    String::from_utf8(output.stdout).map_err(|_| ())
}
fn prohibited(path: &str) -> bool {
    let path = path.to_ascii_lowercase();
    let name = path.rsplit('/').next().unwrap_or("");
    matches!(
        name,
        ".env" | "id_rsa" | "id_ed25519" | "credentials.json" | "startup-config"
    ) || (name.starts_with(".env.") && !matches!(name, ".env.example" | ".env.template"))
        || [".key", ".p12", ".pfx", ".pem"]
            .iter()
            .any(|s| name.ends_with(s))
        || path.split('/').any(|p| matches!(p, "secrets" | "backups"))
}

fn approve(staged: bool) -> bool {
    let action = if staged { "commit" } else { "push" };
    let Ok(mut tty) = OpenOptions::new().read(true).write(true).open("/dev/tty") else {
        return false;
    };
    if write!(
        tty,
        "Possible credential. Type REVIEWED to allow this {action} once: "
    )
    .is_err()
    {
        return false;
    }
    let mut response = String::new();
    std::io::BufReader::new(tty)
        .read_line(&mut response)
        .is_ok()
        && response.trim() == "REVIEWED"
}

fn revisions() -> Result<Vec<String>, ()> {
    let mut commits = HashSet::new();
    for line in crate::input()?.lines() {
        let parts: Vec<_> = line.split_whitespace().collect();
        if parts.len() != 4 {
            return Err(());
        }
        let (local, remote) = (parts[1], parts[3]);
        for oid in [local, remote] {
            if !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(());
            }
        }
        if local.bytes().all(|c| c == b'0') {
            continue;
        }
        let range = if remote.bytes().all(|c| c == b'0') {
            local.to_string()
        } else {
            format!("{remote}..{local}")
        };
        commits.extend(git(&["rev-list", &range])?.lines().map(str::to_owned));
    }
    Ok(commits.into_iter().collect())
}

pub fn check(stage: &str) -> Result<u8, ()> {
    let scanner = Scanner::load()?;
    let staged = stage == "staged";
    let revisions = match stage {
        "staged" => vec![git(&["write-tree"])?.trim().to_owned()],
        "push" => revisions()?,
        _ => return Err(()),
    };
    let mut seen = HashSet::new();
    let mut review = false;
    for rev in &revisions {
        let names = if staged {
            git(&[
                "diff",
                "--cached",
                "--no-renames",
                "--name-only",
                "--diff-filter=ACMT",
                "-z",
            ])?
        } else {
            git(&[
                "diff-tree",
                "--root",
                "-r",
                "-m",
                "--no-commit-id",
                "--no-renames",
                "--diff-filter=ACMT",
                "--name-only",
                "-z",
                rev,
            ])?
        };
        for (index, path) in names.split_terminator('\0').enumerate() {
            if prohibited(path) {
                eprintln!(
                    "Privacy Guard blocked a restricted path (entry {}).",
                    index + 1
                );
                return Ok(1);
            }
            let oid = git(&["rev-parse", "--verify", &format!("{rev}:{path}")])?;
            if !seen.insert(oid.clone()) {
                continue;
            }
            let oid = oid.trim();
            let size = git(&["cat-file", "-s", oid])?
                .trim()
                .parse::<usize>()
                .map_err(|_| ())?;
            if size > 512 * 1024 {
                return Err(());
            }
            let text = git(&["cat-file", "blob", oid])?;
            let hits = scanner.scan(&text, true)?;
            let decision = decide(&hits);
            if decision == Decision::Allow {
                continue;
            }
            for h in hits.iter().take(5) {
                let line = text[..h.start].bytes().filter(|b| *b == b'\n').count() + 1;
                eprintln!(
                    "Privacy Guard • {} • blob {:.10} • line {}",
                    h.category, oid, line
                );
            }
            if decision == Decision::Block {
                return Ok(1);
            }
            review = true;
        }
    }
    if review && !approve(staged) {
        return Ok(1);
    }
    if staged && git(&["write-tree"])?.trim() != revisions[0] {
        return Err(());
    }
    Ok(0)
}
