use super::{Error::*, Result, crypto::*, evidence::Evidence, store::*};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Record {
    pub id: Uuid,
    pub session: Uuid,
    pub origin: String,
    pub recorded: u64,
    pub event: String,
    pub field: u32,
    pub category: String,
    pub decision: String,
    pub start: usize,
    pub end: usize,
    pub exposure: bool,
    pub evidence: bool,
}
impl Record {
    pub fn aad(&self, h: &Header) -> Result<Vec<u8>> {
        Ok(serde_json::to_vec(&(1, h.id, h.generation, self))?)
    }
    pub fn save(&self, s: &mut Store, e: Option<&Evidence>) -> Result<()> {
        if let Some(e) = e {
            let plain = Zeroizing::new(serde_json::to_vec(e)?);
            let blob = protect(&decode(&s.header.master)?, &self.aad(&s.header)?, &plain)?;
            s.put(&format!("e:{}", self.id), &encode(&blob))?;
        }
        s.put(&format!("m:{}", self.id), self)
    }
    pub fn sealed(&self, s: &Store) -> Result<Vec<u8>> {
        if !self.evidence {
            return Err(Denied);
        }
        decode(&s.get::<String>(&format!("e:{}", self.id))?.ok_or(Invalid)?)
    }
    pub fn reveal(&self, s: &Store, reader: &dyn KeyProvider) -> Result<Evidence> {
        let master = s.header.master_key(reader)?;
        let plain = unprotect(&master, &self.aad(&s.header)?, &self.sealed(s)?)?;
        Ok(serde_json::from_slice(&plain)?)
    }
}
pub fn find(s: &Store, id: Uuid) -> Result<Record> {
    let row: Record = s.get(&format!("m:{id}"))?.ok_or(Invalid)?;
    if row.id != id || row.start >= row.end || row.end > 524288 {
        return Err(Invalid);
    }
    Ok(row)
}
pub fn list(s: &Store, session: Option<Uuid>, limit: usize, cursor: Option<&str>) -> Result<Value> {
    if !(1..=100).contains(&limit) {
        return Err(Invalid);
    }
    let scope = format!(
        "{}:{}:{}:",
        s.header.id,
        s.header.revision,
        session.unwrap_or_default()
    );
    let offset = match cursor {
        None => 0,
        Some(c) => c
            .strip_prefix(&scope)
            .ok_or(Conflict)?
            .parse::<usize>()
            .map_err(|_| Invalid)?,
    };
    let mut rows = Vec::new();
    for key in s.keys("m:")? {
        let r = find(s, key[2..].parse().map_err(|_| Invalid)?)?;
        if session.is_none_or(|id| r.session == id) {
            rows.push(r)
        }
    }
    rows.sort_unstable_by_key(|r| (std::cmp::Reverse(r.recorded), r.id));
    if offset > rows.len() {
        return Err(Conflict);
    }
    let end = (offset + limit).min(rows.len());
    Ok(
        json!({"records":rows[offset..end],"revision":s.header.revision,
        "next":(end<rows.len()).then(||format!("{scope}{end}"))}),
    )
}
