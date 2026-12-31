//! Inspection adapters own the exact field boundaries. No evidence is read
//! from files or reconstructed from a destination.
use super::*;
use crate::domain::{Decision, Finding};
use std::ops::Range;

pub struct Capture<'a> {
    pub origin: &'a str,
    pub session: Option<&'a str>,
    pub event: Option<&'a str>,
    pub kind: &'a str,
    pub exposure: bool,
    pub fields: &'a [Range<usize>],
}
pub fn identifier(id: &str) -> Result<&str> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
    {
        return Err(Invalid);
    }
    Ok(id)
}
pub fn decision(d: Decision) -> String {
    match d {
        Decision::Block => "block",
        Decision::Review => "review",
        Decision::Allow => "allow",
    }
    .into()
}
impl Capture<'_> {
    pub fn record(&self, text: &str, hits: &[Finding], all: &[Finding], explicit: bool) -> bool {
        if hits.is_empty() {
            return true;
        }
        let result = transaction(|s| {
            if !s.header.enabled {
                return Err(Paused);
            }
            let session = match self.session {
                None => Uuid::new_v4(),
                Some(id) => session_id(s, self.origin, identifier(id)?)?,
            };
            let event_id = match self.event {
                None => Uuid::new_v4().to_string(),
                Some(id) => identifier(id)?.to_owned(),
            };
            let event = format!("{}:{event_id}", self.kind);
            let mut complete = true;
            let time = now()?;
            for h in hits {
                let Some((i, field)) = self
                    .fields
                    .iter()
                    .enumerate()
                    .find(|(_, f)| f.start <= h.start && f.end >= h.end)
                else {
                    complete = false;
                    continue;
                };
                let Ok(e) = evidence::select(text, field.clone(), h, all) else {
                    complete = false;
                    continue;
                };
                let identity =
                    serde_json::to_vec(&(session, &event, i, h.category, h.start, h.end))?;
                let lookup = format!("i:{}", s.index(&identity)?);
                if let Some((_, tag)) = s.get::<(Uuid, String)>(&lookup)? {
                    if tag != s.index(e.value.as_bytes())? {
                        return Err(Conflict);
                    }
                    continue;
                }
                let row = Record {
                    id: Uuid::new_v4(),
                    origin: self.origin.to_owned(),
                    session,
                    recorded: time,
                    event: event.clone(),
                    field: i as u32,
                    category: h.category.to_owned(),
                    decision: decision(h.decision),
                    start: h.start,
                    end: h.end,
                    exposure: self.exposure,
                    evidence: true,
                };
                row.save(s, Some(&e))?;
                s.put(&lookup, &(row.id, s.index(e.value.as_bytes())?))?;
            }
            Ok(complete)
        });
        match result {
            Err(Unconfigured | Paused) => !explicit,
            Ok(ok) => ok,
            _ => false,
        }
    }
}
pub fn session_id(s: &mut Store, origin: &str, id: &str) -> Result<Uuid> {
    let name = format!("s:{}", s.index(&serde_json::to_vec(&(origin, id))?)?);
    if let Some(session) = s.get(&name)? {
        return Ok(session);
    }
    let session = Uuid::new_v4();
    s.put(&name, &session)?;
    Ok(session)
}
