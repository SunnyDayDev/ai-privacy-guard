mod delta;
pub mod policy;
pub mod review;
use crate::{
    Decision, Scanner,
    setup::{self, Mode},
};
use privacy_guard::Inspection;
use std::{
    collections::BTreeMap,
    fs::OpenOptions,
    io::{BufRead, Write},
    process::{Command, Stdio},
};

pub fn git(args: &[&str]) -> Result<String, ()> {
    let output = Command::new("git").args(args).output().map_err(|_| ())?;
    if !output.status.success() {
        return Err(());
    }
    String::from_utf8(output.stdout).map_err(|_| ())
}
pub fn digest(data: &[u8]) -> Result<String, ()> {
    let mut child = Command::new("git")
        .args(["hash-object", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ())?;
    let sent = child.stdin.take().ok_or(())?.write_all(data);
    let output = child.wait_with_output().map_err(|_| ())?;
    if !output.status.success() || sent.is_err() {
        return Err(());
    }
    Ok(String::from_utf8(output.stdout)
        .map_err(|_| ())?
        .trim()
        .to_owned())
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

enum Response {
    Deny,
    Once,
    WithPush(String),
}

fn approve(staged: bool) -> Response {
    let Ok(mut tty) = OpenOptions::new().read(true).write(true).open("/dev/tty") else {
        return Response::Deny;
    };
    let prompt = if staged {
        "Type REVIEWED for this commit or REVIEWED PUSH remote/branch to include one push"
    } else {
        "Type REVIEWED for this push"
    };
    if writeln!(tty, "{prompt}. Press Enter to stop.").is_err() {
        return Response::Deny;
    }
    let mut response = String::new();
    if std::io::BufReader::new(tty)
        .read_line(&mut response)
        .is_err()
    {
        return Response::Deny;
    }
    match response.trim() {
        "REVIEWED" => Response::Once,
        s if staged && s.starts_with("REVIEWED PUSH ") => {
            Response::WithPush(s["REVIEWED PUSH ".len()..].to_owned())
        }
        _ => Response::Deny,
    }
}

type Revisions = BTreeMap<String, Vec<Option<review::Target>>>;
fn revisions() -> Result<Revisions, ()> {
    let mut commits = Revisions::new();
    let name = std::env::var("APG_PUSH_REMOTE").unwrap_or_default();
    let known = !name.is_empty()
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        && git(&["remote"])?.lines().any(|r| r == name);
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
            local.to_owned()
        } else {
            format!("{remote}..{local}")
        };
        // A branch can share history with other branches of this remote.
        let list = if known {
            git(&[
                "rev-list",
                &range,
                "--not",
                &format!("--remotes={name}/*"),
                "--",
            ])?
        } else {
            git(&["rev-list", &range, "--"])?
        };
        let target = review::Target::from_hook(if known { &name } else { "" }, parts[2])?;
        for rev in list.lines() {
            commits
                .entry(rev.to_owned())
                .or_default()
                .push(Some(target.clone()));
        }
    }
    Ok(commits.into_iter().collect())
}

pub fn check(staged: bool) -> Result<u8, ()> {
    let mode = setup::mode(None)?;
    let result = inspect(staged, mode);
    if mode == Mode::Block {
        return result;
    }
    if result.is_err() {
        eprintln!("Privacy Guard inspection incomplete. Notify only.");
    }
    Ok(0)
}

fn inspect(staged: bool, mode: Mode) -> Result<u8, ()> {
    let enforcing = mode == Mode::Block;
    let mut warnings = 0usize;
    let mut scanner = Scanner::load()?;
    let policy = policy::Local::load(&scanner)?;
    let revisions = if staged {
        if enforcing {
            review::begin_commit()?;
        }
        BTreeMap::from([(git(&["write-tree"])?.trim().to_owned(), vec![None])])
    } else {
        revisions()?
    };
    let invocation = uuid::Uuid::new_v4().to_string();
    let mut batch = review::Batch::default();
    let mut warned = false;
    for (rev, targets) in &revisions {
        let binding = if staged && enforcing {
            Some(review::staged_binding(rev)?)
        } else {
            None
        };
        let mut findings = Vec::new();
        let selection = policy.resolve(Some(rev))?;
        if selection.needs_trust() && !warned {
            eprintln!(
                "Privacy Guard kept your personal settings for untrusted options. Inspect the staged policy with 'privacy-guard git policy'."
            );
            warned = true;
        }
        scanner.set_git_policy(&selection)?;
        for (index, (path, file)) in delta::changes(rev, staged)?.into_iter().enumerate() {
            let restricted = prohibited(&path);
            let lines = if file.new_path && restricted {
                Default::default()
            } else {
                file.additions()?
            };
            if restricted && (file.new_path || !lines.is_empty()) {
                if !enforcing {
                    warnings += 1;
                    continue;
                }
                eprintln!(
                    "Privacy Guard blocked a restricted path (entry {}).",
                    index + 1
                );
                return Ok(1);
            }
            if lines.is_empty() {
                continue;
            }
            let (text, offsets) = delta::inspection_text(lines);
            let inspection =
                Inspection::run(&text, |text| scanner.scan(text, true)).map_err(|_| ())?;
            let hits = inspection.findings();
            if !hits.is_empty() {
                let mut fields = Vec::new();
                let mut start = 0;
                let mut last = None;
                for (&pos, &line) in &offsets {
                    if last.is_some_and(|prev| line != prev + 1) {
                        fields.push(start..pos - 1);
                        start = pos;
                    }
                    last = Some(line);
                }
                fields.push(start..text.len());
                let unit = format!("{rev}:{}:{index}", file.oid);
                let capture = crate::vault::Capture {
                    origin: "git",
                    session: Some(&invocation),
                    event: Some(&unit),
                    kind: if staged { "staged" } else { "push" },
                    exposure: false,
                    fields: &fields,
                };
                if !inspection.record(|text, hits, all| capture.record(text, hits, all, false)) {
                    eprintln!("Privacy Guard vault recording failed.")
                }
            }
            if !enforcing {
                warnings += hits.len();
                continue;
            }
            let decision = inspection.decision();
            for h in hits.iter().filter(|h| h.decision == decision).take(5) {
                let (_, line) = offsets.range(..=h.start).next_back().ok_or(())?;
                let severity = match h.decision {
                    Decision::Allow => "report",
                    Decision::Review => "review",
                    Decision::Block => "block",
                };
                eprintln!(
                    "Privacy Guard • {} • blob {:.10} • line {} • {}",
                    h.category, file.oid, line, severity
                );
            }
            match decision {
                Decision::Allow => (),
                Decision::Review => {
                    for hit in hits.iter().filter(|h| h.decision == Decision::Review) {
                        let (_, line) = offsets.range(..=hit.start).next_back().ok_or(())?;
                        findings.push(review::Mark {
                            category: hit.category.into(),
                            blob: file.oid.clone(),
                            line: *line,
                            start: hit.start,
                            end: hit.end,
                        });
                    }
                }
                Decision::Block => return Ok(1),
            }
        }
        if !findings.is_empty() {
            let context = review::hash(&(
                env!("CARGO_PKG_VERSION"),
                &selection,
                scanner.git_detectors(),
            ))?;
            for target in targets {
                batch.add(
                    rev,
                    context.clone(),
                    binding.clone(),
                    target.clone(),
                    findings.clone(),
                )?;
            }
        }
        if enforcing
            && staged
            && (git(&["write-tree"])?.trim() != rev
                || Some(review::staged_binding(rev)?) != binding)
        {
            return Err(());
        }
    }
    if !enforcing {
        if warnings > 0 {
            eprintln!("Privacy Guard found {warnings} potential exposure(s). Notify only.");
        }
        return Ok(0);
    }
    if !batch.finish(staged)? {
        return Ok(1);
    }
    if staged && !revisions.contains_key(git(&["write-tree"])?.trim()) {
        return Err(());
    }
    Ok(0)
}
