//! Local Git review shared by the terminal, BB and other clients.
use super::{Response, digest, git};
use serde::{Deserialize, Serialize};
use std::process::Command;

mod store;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Target {
    name: String,
    endpoint: String,
}

fn oid(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|c| c.is_ascii_hexdigit())
}

impl Target {
    pub fn from_hook(remote: &str, reference: &str) -> Result<Self, ()> {
        let endpoint = std::env::var("APG_PUSH_TARGET").unwrap_or_default();
        if !endpoint.is_empty() && !oid(&endpoint) {
            return Err(());
        }
        let name = match reference.strip_prefix("refs/heads/") {
            Some(branch) if !remote.is_empty() => format!("{remote}/{branch}"),
            _ => format!("ref-{}", digest(reference.as_bytes())?),
        };
        if !valid_label(&name) {
            return Err(());
        }
        Ok(Self { name, endpoint })
    }

    fn selected(name: String) -> Result<Self, ()> {
        let (remote, branch) = name.split_once('/').ok_or(())?;
        if !valid_label(&name)
            || remote.starts_with('-')
            || !git(&["remote"])?.lines().any(|r| r == remote)
        {
            return Err(());
        }
        git(&["check-ref-format", &format!("refs/heads/{branch}")])?;
        let url = git(&["remote", "get-url", "--push", "--all", remote])?;
        let url = url.strip_suffix('\n').ok_or(())?;
        if url.is_empty() || url.contains('\n') {
            return Err(());
        }
        Ok(Self {
            name,
            endpoint: digest(url.as_bytes())?,
        })
    }
}

fn valid_label(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 512
        && !name
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == ':')
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Mark {
    pub category: String,
    pub blob: String,
    pub line: usize,
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Serialize, Deserialize)]
struct Record {
    id: String,
    revision: String,
    context: String,
    // A staged tree is matched to its resulting commit using this binding.
    binding: Option<String>,
    target: Option<Target>,
    findings: Vec<Mark>,
    approved: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct State {
    reviews: Vec<Record>,
    awaiting: Option<Record>,
}

impl Record {
    fn identify(&mut self) -> Result<(), ()> {
        self.id = self.identity()?;
        Ok(())
    }

    fn identity(&self) -> Result<String, ()> {
        // A combined grant adds its destination after the staged request was
        // identified. Only the resulting push request binds the destination.
        let target = if self.commit() {
            None
        } else {
            self.target.as_ref()
        };
        hash(&(
            &self.revision,
            &self.context,
            &self.binding,
            target,
            &self.findings,
        ))
    }

    fn commit(&self) -> bool {
        self.binding.is_some()
    }

    fn validate(&self) -> bool {
        oid(&self.id)
            && oid(&self.revision)
            && oid(&self.context)
            && self.binding.as_deref().is_none_or(oid)
            && self
                .target
                .as_ref()
                .is_none_or(|t| valid_label(&t.name) && oid(&t.endpoint))
            && !self.findings.is_empty()
            && self.findings.iter().all(|f| {
                oid(&f.blob)
                    && f.line > 0
                    && f.start < f.end
                    && f.category.len() <= 64
                    && f.category
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b == b'_')
            })
    }
}

pub fn hash(data: &impl Serialize) -> Result<String, ()> {
    digest(&serde_json::to_vec(data).map_err(|_| ())?)
}

fn binding(tree: &str, parents: &str) -> Result<String, ()> {
    let branch = Command::new("git")
        .args(["symbolic-ref", "-q", "HEAD"])
        .output()
        .map_err(|_| ())?;
    if !matches!(branch.status.code(), Some(0 | 1)) {
        return Err(());
    }
    hash(&(
        tree,
        parents.split_whitespace().collect::<Vec<_>>(),
        branch.stdout,
    ))
}

pub fn staged_binding(tree: &str) -> Result<String, ()> {
    binding(
        tree,
        &git(&["rev-parse", "--revs-only", "HEAD", "MERGE_HEAD"])?,
    )
}

#[derive(Default)]
pub struct Batch(Vec<Record>);

impl Batch {
    pub fn add(
        &mut self,
        revision: &str,
        context: String,
        binding: Option<String>,
        target: Option<Target>,
        findings: Vec<Mark>,
    ) -> Result<(), ()> {
        let mut r = Record {
            id: String::new(),
            revision: revision.to_owned(),
            context,
            binding,
            target,
            findings,
            approved: false,
        };
        r.identify()?;
        if !self.0.iter().any(|item| item.id == r.id) {
            self.0.push(r);
        }
        Ok(())
    }

    pub fn finish(self, staged: bool) -> Result<bool, ()> {
        if self.0.is_empty() {
            return Ok(true);
        }
        if !staged
            && self
                .0
                .iter()
                .any(|r| r.target.as_ref().is_some_and(|t| t.endpoint.is_empty()))
        {
            eprintln!(
                "Privacy Guard requires review. Update the Git hooks with privacy-guard init git to enable local approvals."
            );
            return Ok(matches!(super::approve(false), Response::Once));
        }
        if self.0.iter().any(|r| !r.validate()) {
            return Err(());
        }
        let ready = store::update(|s| {
            if staged {
                s.reviews.retain(|r| !r.commit() || r.id == self.0[0].id);
            }
            let mut ready = true;
            for req in &self.0 {
                let found = s.reviews.iter().find(|r| r.id == req.id);
                if found.is_none_or(|r| !r.approved) {
                    ready = false;
                    eprintln!(
                        "Privacy Guard requires review. Open Privacy · Git in BB for this worktree, or run privacy-guard git reviews and privacy-guard git approve {:.12}. Retry the same Git command after approval.",
                        req.id
                    );
                    if found.is_none() {
                        s.reviews.push(req.clone());
                    }
                }
            }
            if ready {
                self.consume(s);
            }
            Ok(ready)
        })?;
        if ready {
            return Ok(true);
        }
        let forward = match super::approve(staged) {
            Response::Deny => return Ok(false),
            Response::Once => None,
            Response::WithPush(to) => Some(Target::selected(to)?),
        };
        store::update(|s| {
            if let Some(target) = forward {
                let r = s
                    .reviews
                    .iter_mut()
                    .find(|r| r.id == self.0[0].id)
                    .ok_or(())?;
                r.approved = true;
                r.target = Some(target);
            }
            self.consume(s);
            Ok(true)
        })
    }

    fn consume(&self, s: &mut State) {
        for req in &self.0 {
            if let Some(i) = s.reviews.iter().position(|r| r.id == req.id) {
                let approved = s.reviews.remove(i);
                if approved.commit() && approved.approved && approved.target.is_some() {
                    s.awaiting = Some(approved);
                }
            }
        }
    }
}

pub fn begin_commit() -> Result<(), ()> {
    if store::exists()? {
        store::update(|s| {
            s.awaiting = None;
            Ok(())
        })?;
    }
    Ok(())
}

pub fn post_commit() -> Result<u8, ()> {
    if store::exists()? {
        store::update(|s| {
            if let Some(mut req) = s.awaiting.take() {
                let actual = git(&["log", "-1", "--format=%H%n%T%n%P", "HEAD", "--"])?;
                let mut lines = actual.lines();
                let id = lines.next().ok_or(())?;
                let tree = lines.next().ok_or(())?;
                let check = binding(tree, lines.next().unwrap_or_default())?;
                if req.revision == tree && req.binding.as_ref() == Some(&check) {
                    req.binding = None;
                    req.revision = id.to_owned();
                    req.identify()?;
                    s.reviews.retain(|r| r.id != req.id);
                    s.reviews.push(req);
                }
            }
            Ok(())
        })?;
    }
    Ok(0)
}

/// Resolve a listed request or unused approval. Never accept blob IDs, paths or byte ranges
/// from the caller, or substitute the current index for a temporary one.
pub fn reveal(id: &str, number: usize) -> Result<u8, ()> {
    let state = store::list()?;
    let mut records = state.reviews.iter().filter(|r| r.id == id);
    let (Some(r), None) = (records.next(), records.next()) else {
        return Err(());
    };
    if r.identity()? != id
        || (r.commit() && r.binding.as_ref() != Some(&staged_binding(&r.revision)?))
    {
        return Err(());
    }
    let mark = r.findings.get(number.checked_sub(1).ok_or(())?).ok_or(())?;
    let snippet = super::delta::snippet(&r.revision, r.commit(), mark)?;
    println!("{snippet}");
    Ok(0)
}

pub enum Edit {
    List,
    Clear,
    Approve(String, Option<String>),
    Reject(String),
}

pub fn command(edit: Edit) -> Result<u8, ()> {
    if matches!(edit, Edit::List | Edit::Clear) && !store::exists()? {
        println!("[]");
        return Ok(0);
    }
    if matches!(edit, Edit::List) {
        println!("{}", rows(&store::list()?));
        return Ok(0);
    }
    let rows = store::update(|s| {
        match edit {
            Edit::List => unreachable!(),
            Edit::Clear => *s = State::default(),
            Edit::Reject(id) => {
                let pos = s.reviews.iter().position(|r| r.id == id).ok_or(())?;
                s.reviews.remove(pos);
            }
            Edit::Approve(id, destination) => {
                let mut matches = s
                    .reviews
                    .iter_mut()
                    .filter(|r| id.len() >= 12 && r.id.starts_with(&id));
                let (Some(r), None) = (matches.next(), matches.next()) else {
                    eprintln!(
                        "Use a unique request ID (at least 12 characters) from privacy-guard git reviews."
                    );
                    return Err(());
                };
                if r.approved {
                    eprintln!("Already approved. Retry the original Git operation.");
                    return Err(());
                }
                if r.commit() {
                    if r.binding.as_ref() != Some(&staged_binding(&r.revision)?)
                        || git(&["--no-replace-objects", "cat-file", "-t", &r.revision]).as_deref()
                            != Ok("tree\n")
                    {
                        eprintln!(
                            "Branch, parent or reviewed tree changed. Retry Git to request a fresh review."
                        );
                        return Err(());
                    }
                    r.target = destination.map(Target::selected).transpose()?;
                } else if destination.is_some() {
                    return Err(());
                }
                r.approved = true;
            }
        }
        Ok(rows(s))
    })?;
    println!("{rows}");
    Ok(0)
}

fn rows(s: &State) -> serde_json::Value {
    serde_json::Value::Array(
        s.reviews
            .iter()
            .map(|r| {
                serde_json::json!({
                    "operation":if r.commit(){"commit"}else{"push"}, "revision":r.revision,
                    "id":r.id,"approved":r.approved,"target":r.target.as_ref().map(|t|&t.name),
                    "findings":r.findings
                })
            })
            .collect::<Vec<_>>(),
    )
}
