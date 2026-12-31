use super::*;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    All,
    Session(Uuid),
    Before(u64),
}
impl Scope {
    pub fn matches(&self, session: Uuid, recorded: u64) -> bool {
        match self {
            Self::All => true,
            Self::Session(id) => *id == session,
            Self::Before(t) => recorded < *t,
        }
    }
}
#[derive(clap::Args, Deserialize)]
#[serde(deny_unknown_fields)]
#[group(required = true, multiple = false)]
pub struct Clear {
    #[arg(long)]
    #[serde(default)]
    all: bool,
    #[arg(long)]
    session: Option<Uuid>,
    #[arg(long)]
    older_than: Option<u32>,
    #[arg(long)]
    confirm: Option<Uuid>,
}
#[derive(Serialize, Deserialize)]
struct Preview {
    scope: Scope,
    revision: u64,
    created: u64,
    token: Uuid,
}
impl Clear {
    pub fn execute(self, s: &mut Store) -> Result<Value> {
        let at = now()?;
        let (scope, confirmed) = match (self.all, self.session, self.older_than, self.confirm) {
            (true, None, None, None) => (Scope::All, false),
            (false, Some(id), None, None) if !id.is_nil() => (Scope::Session(id), false),
            (false, None, Some(days @ 1..=36500), None) => (
                Scope::Before(at.saturating_sub(u64::from(days) * 86400)),
                false,
            ),
            (false, None, None, Some(token)) => {
                let p: Preview = s.get("clear")?.ok_or(Conflict)?;
                if p.revision != s.header.revision
                    || p.token != token
                    || !matches!(at.checked_sub(p.created), Some(0..300))
                {
                    return Err(Conflict);
                }
                (p.scope, true)
            }
            _ => return Err(Invalid),
        };
        let mut ids = HashSet::new();
        let mut sessions = HashSet::new();
        let mut other = false;
        for key in s.keys("m:")? {
            let record = find(s, key[2..].parse().map_err(|_| Invalid)?)?;
            if scope.matches(record.session, record.recorded) {
                if record.evidence {
                    record.check_evidence(s)?;
                }
                ids.insert(record.id);
                sessions.insert(record.session);
                other |= record.origin != "bb";
            }
        }
        sessions.extend(bb::cleanup(s, &scope, &ids, confirmed)?);
        let mut result = json!({"vault":s.header.id,"scope":scope,"count":ids.len(),"sessions":sessions.len(),"includesOtherOrigins":other,"cleared":confirmed});
        if confirmed {
            purge(s, &ids)?;
            s.remove("clear")?;
        } else if !sessions.is_empty() {
            let token = Uuid::new_v4();
            s.put(
                "clear",
                &Preview {
                    scope,
                    revision: s.header.revision + 1,
                    created: at,
                    token,
                },
            )?;
            result["token"] = json!(token);
            result["expires"] = json!(at + 300);
        }
        Ok(result)
    }
}
pub fn purge(s: &mut Store, ids: &HashSet<Uuid>) -> Result<()> {
    for id in ids {
        s.remove(&format!("e:{id}"))?;
        s.remove(&format!("m:{id}"))?;
        s.remove(&format!("v:{id}"))?;
    }
    for k in s.keys("i:")? {
        let (id, _): (Uuid, String) = s.get(&k)?.ok_or(Invalid)?;
        if ids.contains(&id) {
            // Preserve only an opaque retry marker, never the secret comparison tag.
            s.put(&k, &(Uuid::nil(), ""))?;
        }
    }
    for k in s.keys("p:")? {
        s.remove(&k)?
    }
    Ok(())
}

#[derive(clap::Args)]
pub struct Rotation {
    #[arg(long)]
    private_key: PathBuf,
    /// Confirm the vault UUID, or the new fingerprint when replacing a file key.
    #[arg(long)]
    confirm: String,
    #[arg(long, requires = "replacement_key")]
    replace_with: Option<PathBuf>,
    #[arg(long, requires = "replace_with")]
    replacement_key: Option<PathBuf>,
}
impl Rotation {
    pub fn execute(self, s: &mut Store, revoke: Option<String>) -> Result<Value> {
        let current = reader(&self.private_key)?;
        let old = s.header.master_key(&current)?;
        let mut keys = s
            .header
            .recipients
            .iter()
            .map(|r| Ok((decode(&r.public)?, r.verified)))
            .collect::<Result<Vec<_>>>()?;
        let mut verifier = current;
        let old_pk = verifier.public();
        if let (Some(path), Some(private)) = (self.replace_with, self.replacement_key) {
            let next = public(&path)?;
            if revoke.is_some()
                || self.confirm != fingerprint(&next)
                || keys.iter().any(|(pk, _)| *pk == next)
            {
                return Err(Conflict);
            }
            verifier = reader(&private)?;
            if verifier.public() != next {
                return Err(Denied);
            }
            keys.retain(|(pk, _)| *pk != old_pk);
            keys.push((next, true));
        } else if self.confirm != s.header.id.to_string() {
            return Err(Denied);
        }
        if let Some(fp) = revoke {
            let n = keys.len();
            keys.retain(|(pk, _)| fingerprint(pk) != fp);
            if keys.is_empty() || keys.len() == n || fingerprint(&old_pk) == fp {
                return Err(Denied);
            }
        }
        rotate(s, &old, keys, &verifier)?;
        status(s)
    }
}
fn rotate(
    s: &mut Store,
    old: &FileKey,
    keys: Vec<(Vec<u8>, bool)>,
    verifier: &FileKey,
) -> Result<()> {
    let next = FileKey::generate()?;
    let generation = Uuid::new_v4();
    let recipients = keys
        .into_iter()
        .map(|(pk, verified)| {
            Recipient::new(
                &pk,
                &next,
                s.header.id,
                generation,
                verified || pk == verifier.public(),
            )
        })
        .collect::<Result<Vec<_>>>()?;
    let previous = s.header.generation;
    s.header.generation = generation;
    s.header.recipients = recipients;
    s.header.master = encode(&next.public());
    let checked = s.header.master_key(verifier)?;
    for key in s.keys("m:")? {
        let r = find(s, key[2..].parse().map_err(|_| Invalid)?)?;
        if !r.evidence {
            continue;
        }
        let before = serde_json::to_vec(&(1, s.header.id, previous, &r))?;
        let after = r.aad(&s.header)?;
        let plain = unprotect(old, &before, &r.sealed(s)?)?;
        let _: evidence::Evidence = serde_json::from_slice(&plain)?;
        let blob = protect(&next.public(), &after, &plain)?;
        if unprotect(&checked, &after, &blob)? != plain {
            return Err(Invalid);
        }
        s.put(&format!("e:{}", r.id), &encode(&blob))?;
    }
    for prefix in ["p:", "clear", "t:"] {
        for k in s.keys(prefix)? {
            s.remove(&k)?
        }
    }
    s.replace_key(random(32)?)?;
    Ok(())
}

pub fn reset(confirm: Option<Uuid>) -> Result<Value> {
    transaction(|s| {
        let id = s.header.id;
        let Some(confirm) = confirm else {
            return Ok(
                json!({"id":id,"warning":"Permanent loss of all vault history and registrations. Confirm the full vault ID."}),
            );
        };
        if confirm != id {
            return Err(Denied);
        }
        s.reset = true;
        Ok(json!({"id":id,"status":"unconfigured"}))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_cutoff_survives() {
        let id = Uuid::new_v4();
        assert!(Scope::Before(1234).matches(id, 1233));
        assert!(!Scope::Before(1234).matches(id, 1234));
        assert!(!Scope::Session(Uuid::new_v4()).matches(id, 1233));
    }
}
