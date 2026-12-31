//! Versioned BB snapshots. Only a successful commit publishes staged pages
//! and sealed occurrences. A newer writer, cleanup or rotation fences retries.
use super::*;
use crate::domain::{Decision, Finding};
use maintenance::Scope;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const PAGE: usize = 256;
const NS: Uuid = Uuid::from_u128(0x8b80c0547c1b461a863087fc2f8a7407);

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Location {
    event_id: String,
    source: String,
    line: u32,
    start: usize,
    end: usize,
    size: usize,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Issue {
    seq: u64,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    location: Option<Location>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    presets: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vault: Option<String>,
}
const KINDS: [&str; 11] = [
    "credential",
    "authorization",
    "private_key",
    "provider_token",
    "url_credentials",
    "token",
    "model_secret",
    "license_key",
    "signed_url",
    "password",
    "otp",
];
impl Issue {
    fn key(&self) -> Result<String> {
        let l = self.location.as_ref();
        Ok(serde_json::to_string(&(
            self.seq,
            &self.kind,
            l.map(|x| &x.event_id),
            l.map(|x| x.start),
            l.map(|x| x.end),
        ))?)
    }
    fn id(&self, thread: &str) -> Result<Uuid> {
        Ok(Uuid::new_v5(
            &NS,
            &serde_json::to_vec(&(thread, self.key()?))?,
        ))
    }
    fn validate(&self) -> Result<()> {
        if self.seq > 9007199254740991
            || self.tag.as_ref().is_some_and(|x| {
                x.len() != 81
                    || x.as_bytes()[16] != b'.'
                    || !x
                        .bytes()
                        .enumerate()
                        .all(|(i, c)| i == 16 || c.is_ascii_hexdigit())
            })
            || self
                .presets
                .as_ref()
                .is_some_and(|v| v.len() > 32 || v.iter().any(|p| capture::identifier(p).is_err()))
        {
            return Err(Invalid);
        }
        if let Some(l) = &self.location {
            if !KINDS.contains(&self.kind.as_str())
                || l.event_id.is_empty()
                || l.event_id.len() > 1024
                || l.event_id.chars().any(char::is_control)
                || l.line == 0
                || !matches!(
                    l.source.as_str(),
                    "Message"
                        | "Tool input"
                        | "Tool output"
                        | "Assistant"
                        | "Diff"
                        | "Error"
                        | "Event"
                )
                || l.start >= l.end
                || l.end > l.size
                || l.size > 524288
            {
                return Err(Invalid);
            }
        } else if self.kind != "incomplete" && !KINDS.contains(&self.kind.as_str()) {
            return Err(Invalid);
        }
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Report {
    cursor: u64,
    incomplete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    legacy_truncated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    invalid_exceptions: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    storage_incomplete: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fallbacks: Option<u64>,
}
#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Page {
    issues: Vec<Issue>,
    history: Vec<Issue>,
    decisions: Vec<(String, Value)>,
    #[serde(default)]
    withheld: Vec<u64>,
}
impl Page {
    fn append(&mut self, mut page: Page) {
        self.issues.append(&mut page.issues);
        self.history.append(&mut page.history);
        self.decisions.append(&mut page.decisions);
        self.withheld.append(&mut page.withheld);
    }
    fn pages(&self) -> usize {
        self.issues
            .len()
            .max(self.history.len())
            .max(self.decisions.len())
            .max(self.withheld.len())
            .div_ceil(PAGE)
            .max(1)
    }
    fn page(&self, i: usize) -> Self {
        fn part<T: Clone>(v: &[T], i: usize) -> Vec<T> {
            v.get(i * PAGE..)
                .unwrap_or_default()
                .iter()
                .take(PAGE)
                .cloned()
                .collect()
        }
        Self {
            issues: part(&self.issues, i),
            history: part(&self.history, i),
            decisions: part(&self.decisions, i),
            withheld: part(&self.withheld, i),
        }
    }
}
#[derive(Serialize, Deserialize)]
struct Head {
    epoch: Uuid,
    version: Uuid,
    report: Report,
    seen: u64,
    cut: u64,
    pages: usize,
    thread: String,
}
impl Head {
    fn load(&self, s: &Store, id: Uuid) -> Result<Page> {
        let mut data = Page::default();
        for i in 0..self.pages {
            data.append(s.get(&format!("d:{id}:{i}"))?.ok_or(Invalid)?)
        }
        Ok(data)
    }
    fn save(&mut self, s: &mut Store, id: Uuid, data: &Page) -> Result<()> {
        self.version = Uuid::new_v4();
        self.pages = data.pages();
        discard(s, &format!("d:{id}:"))?;
        for i in 0..self.pages {
            s.put(&format!("d:{id}:{i}"), &data.page(i))?
        }
        s.put(&format!("b:{id}"), self)
    }
}
pub fn discard(s: &mut Store, prefix: &str) -> Result<()> {
    for k in s.keys(prefix)? {
        s.remove(&k)?
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hit {
    issue: Issue,
    field: [usize; 2],
    decision: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    text: String,
    hits: Vec<Hit>,
}
#[derive(Serialize, Deserialize)]
struct Prepared {
    row: Record,
    blob: String,
    tag: String,
}
fn prepare(s: &mut Store, id: Uuid, thread: &str, event: Event) -> Result<()> {
    let text = zeroize::Zeroizing::new(event.text);
    if text.len() > 524288 || event.hits.is_empty() {
        return Err(Invalid);
    }
    let hits = event
        .hits
        .iter()
        .map(|h| {
            h.issue.validate()?;
            let loc = h.issue.location.as_ref().ok_or(Invalid)?;
            if loc.size != text.len() || text.get(loc.start..loc.end).is_none() {
                return Err(Invalid);
            }
            Ok(Finding {
                category: KINDS.iter().find(|k| **k == h.issue.kind).ok_or(Invalid)?,
                start: loc.start,
                end: loc.end,
                decision: match h.decision.as_str() {
                    "block" => Decision::Block,
                    "review" => Decision::Review,
                    _ => return Err(Invalid),
                },
                model_prediction: false,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    for (h, hit) in event.hits.iter().zip(&hits) {
        let uuid = h.issue.id(thread)?;
        let e = evidence::select(&text, h.field[0]..h.field[1], hit, &hits)?;
        let key = format!("m:{uuid}");
        let old = s.get::<Record>(&key)?;
        let tag = s.index(e.value.as_bytes())?;
        if let Some(prev) = &old {
            if prev.session != id {
                return Err(Conflict);
            }
            if prev.evidence {
                if s.get::<String>(&format!("v:{uuid}"))?.as_ref() != Some(&tag) {
                    return Err(Conflict);
                }
                continue;
            }
        }
        let row = Record {
            id: uuid,
            session: id,
            origin: "bb".into(),
            event: h.issue.seq.to_string(),
            recorded: old.map_or(now()?, |r| r.recorded),
            field: h.field[0] as u32,
            category: h.issue.kind.clone(),
            decision: capture::decision(hit.decision),
            start: hit.start,
            end: hit.end,
            evidence: true,
            exposure: true,
        };
        let blob = row.seal(s, &e)?;
        s.put(&format!("t:{id}:e:{uuid}"), &Prepared { row, blob, tag })?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    vault: Uuid,
    thread: String,
    version: Option<Uuid>,
    index: usize,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Stage {
    target: Target,
    batch: Uuid,
    page: Page,
    events: Vec<Event>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Commit {
    target: Target,
    batch: Uuid,
    report: Report,
    backfill: bool,
    tip: u64,
}
#[derive(Serialize, Deserialize, PartialEq)]
struct Batch {
    batch: Uuid,
    version: Option<Uuid>,
    index: usize,
}
impl Target {
    fn open(&self, s: &mut Store) -> Result<(Uuid, Option<Head>)> {
        if self.vault != s.header.id || self.index > 100000 {
            return Err(Conflict);
        }
        let id = capture::session_id(s, "bb", capture::identifier(&self.thread)?)?;
        let head = s.get::<Head>(&format!("b:{id}"))?;
        if (self.version.is_some() || self.index != 0)
            && head.as_ref().map(|h| h.version) != self.version
        {
            return Err(Conflict);
        }
        Ok((id, head))
    }
    fn check(&self, s: &Store, id: Uuid, batch: Uuid) -> Result<()> {
        if s.get::<Batch>(&format!("t:{id}:batch"))?
            != Some(Batch {
                batch,
                version: self.version,
                index: self.index,
            })
        {
            return Err(Conflict);
        }
        Ok(())
    }
}
pub fn dispatch(s: &mut Store, op: &str, params: Value) -> Result<Value> {
    match op {
        "bb.get" => {
            let target: Target = serde_json::from_value(params)?;
            let (id, head) = target.open(s)?;
            let Some(h) = head else {
                return Ok(Value::Null);
            };
            if target.index >= h.pages {
                return Err(Invalid);
            }
            let page: Page = s.get(&format!("d:{id}:{}", target.index))?.ok_or(Invalid)?;
            Ok(
                json!({"session":id,"epoch":h.epoch,"version":h.version,"pages":h.pages,"report":h.report,"seen":h.seen,"cut":h.cut,"page":page}),
            )
        }
        "bb.stage" => {
            let Stage {
                target,
                batch,
                page,
                events,
            } = serde_json::from_value(params)?;
            let (id, h) = target.open(s)?;
            if s.get::<bool>(&format!("deleted:{id}"))?.is_some()
                || target.version != h.map(|x| x.version)
                || batch.is_nil()
                || page.pages() != 1
                || page
                    .withheld
                    .iter()
                    .any(|seq| !page.issues.iter().any(|i| i.seq == *seq))
            {
                return Err(Conflict);
            }
            if target.index == 0 {
                discard(s, &format!("t:{id}:"))?
            } else {
                target.check(s, id, batch)?
            }
            for i in page.issues.iter().chain(&page.history) {
                i.validate()?
            }
            for (key, value) in &page.decisions {
                if key.len() > 2048
                    || !(matches!(value.as_str(), Some("once" | "restored"))
                        || value.as_u64().is_some_and(|x| x <= 9007199254740991))
                {
                    return Err(Invalid);
                }
            }
            if !events.is_empty() && !s.header.enabled {
                return Err(Paused);
            }
            for e in events {
                prepare(s, id, &target.thread, e)?
            }
            s.put(&format!("t:{id}:{}", target.index), &page)?;
            s.put(
                &format!("t:{id}:batch"),
                &Batch {
                    batch,
                    index: target.index + 1,
                    version: target.version,
                },
            )?;
            Ok(json!(batch))
        }
        "bb.commit" => commit(s, serde_json::from_value(params)?),
        "bb.forget" => {
            let target: Target = serde_json::from_value(params)?;
            let (id, _) = target.open(s)?;
            let mut ids = HashSet::new();
            for k in s.keys("m:")? {
                let r: Record = s.get(&k)?.ok_or(Invalid)?;
                if r.session == id {
                    ids.insert(r.id);
                }
            }
            maintenance::purge(s, &ids)?;
            discard(s, &format!("d:{id}:"))?;
            discard(s, &format!("t:{id}:"))?;
            s.remove(&format!("b:{id}"))?;
            s.put(&format!("deleted:{id}"), &true)?;
            Ok(json!(true))
        }
        _ => Err(Invalid),
    }
}
fn commit(s: &mut Store, c: Commit) -> Result<Value> {
    let (id, head) = c.target.open(s)?;
    c.target.check(s, id, c.batch)?;
    let importing = head.is_none();
    let mut head = head.unwrap_or(Head {
        epoch: Uuid::new_v4(),
        version: Uuid::nil(),
        thread: c.target.thread.clone(),
        seen: c.tip,
        cut: 0,
        pages: 0,
        report: Report::default(),
    });
    let old = head.load(s, id)?;
    let mut data = Page::default();
    for i in 0..c.target.index {
        data.append(s.get(&format!("t:{id}:{i}"))?.ok_or(Invalid)?)
    }
    if !importing && !data.history.is_empty() {
        return Err(Invalid);
    }
    data.history.extend(old.history);
    data.history
        .extend(old.issues.into_iter().filter(|i| i.location.is_some()));
    // A client can request stricter masking for a reported event. It can
    // never remove an existing restriction, including one set by cleanup.
    data.withheld.extend(old.withheld);
    data.withheld.sort_unstable();
    data.withheld.dedup();
    let mut history = HashMap::new();
    for i in &mut data.history {
        i.tag = None;
        i.presets = None;
        history.entry(i.key()?).or_insert(i.location.clone());
    }
    let mut seen = HashSet::new();
    data.history
        .retain(|i| i.key().is_ok_and(|k| seen.insert(k)));
    if !c.backfill {
        data.issues
            .retain(|i| i.seq > head.cut || i.key().is_ok_and(|k| history.contains_key(&k)));
    } else if !s.header.enabled || importing {
        return Err(Paused);
    }
    let mut allowed = HashSet::new();
    for i in data.issues.iter_mut().chain(&mut data.history) {
        let key = i.key()?;
        allowed.insert(key.clone());
        if history.get(&key).is_some_and(|l| l != &i.location) {
            return Err(Conflict);
        }
        let Some(l) = &i.location else { continue };
        let uuid = i.id(&head.thread)?;
        let meta = format!("m:{uuid}");
        let mut row = s.get::<Record>(&meta)?;
        if row.as_ref().is_some_and(|r| r.session != id) {
            return Err(Conflict);
        }
        if !importing
            && (i.seq > head.seen || c.backfill)
            && let Some(p) = s.get::<Prepared>(&format!("t:{id}:e:{uuid}"))?
        {
            if !s.header.enabled {
                return Err(Paused);
            }
            s.put(&meta, &p.row)?;
            s.put(&format!("e:{uuid}"), &p.blob)?;
            s.put(&format!("v:{uuid}"), &p.tag)?;
            row = Some(p.row);
        }
        if row.is_none() {
            Record {
                id: uuid,
                session: id,
                origin: "bb".into(),
                event: i.seq.to_string(),
                recorded: now()?,
                field: 0,
                category: i.kind.clone(),
                decision: "unknown".into(),
                start: l.start,
                end: l.end,
                exposure: true,
                evidence: false,
            }
            .save(s, None)?;
        }
        i.vault = Some(
            if row.is_some_and(|r| r.evidence) {
                "sealed"
            } else {
                "metadata"
            }
            .into(),
        );
    }
    if !importing {
        data.decisions.retain(|(k, _)| allowed.contains(k));
    }
    head.seen = head.seen.max(c.report.cursor);
    head.report = c.report;
    head.save(s, id, &data)?;
    discard(s, &format!("t:{id}:"))?;
    Ok(json!(head.version))
}

pub fn cleanup(
    s: &mut Store,
    scope: &Scope,
    ids: &HashSet<Uuid>,
    apply: bool,
) -> Result<Vec<Uuid>> {
    let mut sessions = Vec::new();
    for key in s.keys("b:")? {
        let id = key[2..].parse().map_err(|_| Invalid)?;
        let mut h: Head = s.get(&key)?.ok_or(Invalid)?;
        let mut data = h.load(s, id)?;
        let full = matches!(scope, Scope::All) || matches!(scope,Scope::Session(x) if *x==id);
        let mut removed = HashSet::new();
        let mut withheld = HashSet::new();
        for i in data.issues.iter().chain(&data.history) {
            if full || ids.contains(&i.id(&h.thread)?) {
                removed.insert(i.key()?);
                withheld.insert(i.seq);
            }
        }
        if removed.is_empty()
            && !(full
                && (!data.decisions.is_empty()
                    || h.report.incomplete
                    || h.report.fallbacks.is_some()))
        {
            continue;
        }
        sessions.push(id);
        if !apply {
            continue;
        }
        if full {
            data = Page::default();
            h.report = Report {
                cursor: h.seen,
                ..Default::default()
            };
        } else {
            data.issues
                .retain(|i| i.key().is_ok_and(|k| !removed.contains(&k)));
            data.history
                .retain(|i| i.key().is_ok_and(|k| !removed.contains(&k)));
            data.decisions.retain(|(k, _)| !removed.contains(k));
            data.withheld.extend(withheld);
        }
        h.cut = h.seen;
        h.epoch = Uuid::new_v4();
        h.save(s, id, &data)?;
    }
    if apply {
        discard(s, "t:")?
    }
    Ok(sessions)
}
