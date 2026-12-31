use super::{
    Error::*,
    Result,
    crypto::decode,
    evidence::Evidence,
    protection::{Header, Protection, Reader},
    store::*,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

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
            self.save_evidence(s, e)?;
        }
        s.put(&format!("m:{}", self.id), self)
    }
    pub fn seal(&self, s: &Store, evidence: &Evidence) -> Result<String> {
        s.protection.require_encrypted()?;
        s.header.seal_evidence(&self.aad(&s.header)?, evidence)
    }

    fn save_evidence(&self, s: &mut Store, evidence: &Evidence) -> Result<()> {
        let key = format!("e:{}", self.id);
        match s.protection {
            Protection::Encrypted => s.put(&key, &self.seal(s, evidence)?),
            Protection::Plaintext => s.put(&key, evidence),
        }
    }

    pub fn sealed(&self, s: &Store) -> Result<Vec<u8>> {
        s.protection.require_encrypted()?;
        if !self.evidence {
            return Err(Denied);
        }
        decode(&s.get::<String>(&format!("e:{}", self.id))?.ok_or(Invalid)?)
    }

    pub fn check_evidence(&self, s: &Store) -> Result<()> {
        match s.protection {
            Protection::Encrypted => self.sealed(s).map(drop),
            Protection::Plaintext => self.reveal(s, Reader::Local).map(drop),
        }
    }

    pub fn reveal(&self, s: &Store, reader: Reader<'_>) -> Result<Evidence> {
        if !self.evidence {
            return Err(Denied);
        }
        match (s.protection, reader) {
            (Protection::Encrypted, Reader::Registered(key)) => {
                s.header
                    .open_evidence(key, &self.aad(&s.header)?, &self.sealed(s)?)
            }
            (Protection::Plaintext, Reader::Local) => {
                s.get(&format!("e:{}", self.id))?.ok_or(Invalid)
            }
            _ => Err(Denied),
        }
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
