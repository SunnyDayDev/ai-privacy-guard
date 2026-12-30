//! Reader requests are a separate operation allowlist. Only a public key
//! and an HPKE challenge are needed to demonstrate possession.
use super::*;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields, tag = "action", rename_all = "snake_case")]
pub enum Intent {
    Enroll,
    Reveal { id: Uuid },
    Approve { request: Uuid, confirm: String },
}
impl Intent {
    fn label(&self) -> String {
        match self {
            Self::Enroll => "enroll".into(),
            Self::Reveal { id } => format!("reveal/{id}"),
            Self::Approve { request, confirm } => format!("approve/{request}/{confirm}"),
        }
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pending {
    generation: Uuid,
    created: u64,
    public: String,
    intent: Intent,
    digest: String,
    proven: bool,
}
impl Pending {
    fn valid(&self, generation: Uuid, at: u64) -> bool {
        generation == self.generation && at.checked_sub(self.created).is_some_and(|age| age < 300)
    }
}
fn pending(s: &Store, id: Uuid) -> Result<Pending> {
    let p: Pending = s.get(&format!("p:{id}"))?.ok_or(Denied)?;
    if !p.valid(s.header.generation, now()?) {
        return Err(Denied);
    }
    Ok(p)
}
fn target(s: &Store, id: Uuid, confirm: &str) -> Result<Vec<u8>> {
    let p = pending(s, id)?;
    let pk = decode(&p.public)?;
    if !matches!(p.intent, Intent::Enroll)
        || !p.proven
        || fingerprint(&pk) != confirm
        || s.header.recipients.iter().any(|r| r.public == p.public)
    {
        return Err(Denied);
    }
    Ok(pk)
}
fn context(vault: Uuid, g: Uuid, id: Uuid, pk: &[u8], intent: &Intent) -> String {
    format!(
        "proof/v1/{vault}/{g}/{id}/{}/{}",
        fingerprint(pk),
        intent.label()
    )
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Begin {
    vault: Uuid,
    public: String,
    intent: Intent,
}
fn begin(s: &mut Store, b: Begin) -> Result<Value> {
    let h = &s.header;
    if b.vault != h.id || b.public.len() != 88 {
        return Err(Denied);
    }
    let pk = decode(&b.public)?;
    let known = h.recipients.iter().find(|r| r.public == b.public);
    if known.is_some() == matches!(b.intent, Intent::Enroll) {
        return Err(Denied);
    }
    let generation = h.generation;
    let approval = if let Intent::Approve {
        request,
        ref confirm,
    } = b.intent
    {
        let target = target(s, request, confirm)?;
        Some(
            json!({"target":encode(&target),"slot":known.ok_or(Denied)?.wrapped,"master":h.master}),
        )
    } else {
        None
    };
    let created = now()?;
    let mut count = 0;
    for k in s.keys("p:")? {
        let p: Pending = s.get(&k)?.ok_or(Invalid)?;
        if p.valid(generation, created) {
            count += 1;
            if p.proven && p.public == b.public {
                return Err(Conflict);
            }
        } else {
            s.remove(&k)?
        }
    }
    if count >= 64 {
        return Err(Conflict);
    }
    let id = Uuid::new_v4();
    let secret = random(32)?;
    let aad = context(b.vault, generation, id, &pk, &b.intent);
    let sealed = seal(&pk, aad.as_bytes(), &secret)?;
    s.put(
        &format!("p:{id}"),
        &Pending {
            generation,
            created,
            public: b.public,
            intent: b.intent,
            digest: fingerprint(&secret),
            proven: false,
        },
    )?;
    Ok(json!({"challenge":id,"generation":generation,"sealed":encode(&sealed),"approval":approval}))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Finish {
    vault: Uuid,
    challenge: Uuid,
    proof: String,
    wrapped: Option<String>,
}
fn finish(s: &mut Store, f: Finish) -> Result<Value> {
    let mut p = pending(s, f.challenge)?;
    if f.vault != s.header.id
        || p.proven
        || f.proof.len() != 44
        || fingerprint(&decode(&f.proof)?) != p.digest
    {
        return Err(Denied);
    }
    let name = format!("p:{}", f.challenge);
    if matches!(p.intent, Intent::Enroll) {
        p.proven = true;
        p.digest.clear();
        s.put(&name, &p)?;
        return Ok(
            json!({"request":f.challenge,"fingerprint":fingerprint(&decode(&p.public)?),"expires":p.created+300}),
        );
    }
    s.remove(&name)?;
    let h = &mut s.header;
    let r = h
        .recipients
        .iter_mut()
        .find(|r| r.public == p.public)
        .ok_or(Denied)?;
    r.verified = true;
    match p.intent {
        Intent::Enroll => Err(Invalid),
        Intent::Reveal { id } => {
            let slot = r.wrapped.clone();
            let row = find(s, id)?;
            Ok(
                json!({"slot":slot,"record":row,"aad":encode(&row.aad(&s.header)?),"blob":encode(&row.sealed(s)?)}),
            )
        }
        Intent::Approve { request, confirm } => {
            let pk = target(s, request, &confirm)?;
            let wrapped = f.wrapped.ok_or(Invalid)?;
            if s.header.recipients.len() >= 32 || decode(&wrapped)?.len() != 113 {
                return Err(Invalid);
            }
            s.header.recipients.push(Recipient {
                public: encode(&pk),
                wrapped,
                verified: true,
            });
            s.remove(&format!("p:{request}"))?;
            status(s)
        }
    }
}
pub fn dispatch(s: &mut Store, op: &str, params: Value) -> Result<Value> {
    match op {
        "begin" => begin(s, serde_json::from_value(params)?),
        "finish" => finish(s, serde_json::from_value(params)?),
        _ => Err(Denied),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Challenge {
    challenge: Uuid,
    generation: Uuid,
    sealed: String,
    approval: Option<Approval>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Approval {
    target: String,
    slot: String,
    master: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Delivery {
    slot: String,
    record: Record,
    aad: String,
    blob: String,
}

#[derive(clap::Args)]
pub struct Connection {
    /// Preconfigured, host-key-verified SSH destination.
    #[arg(long, requires = "vault")]
    pub host: Option<String>,
    /// Expected vault UUID. Required for remote requests.
    #[arg(long)]
    pub vault: Option<Uuid>,
}
impl Connection {
    fn send(&self, op: &str, params: Value) -> Result<Value> {
        match &self.host {
            None => transaction(|s| dispatch(s, op, params)),
            Some(host) => super::transport::send(host, op, params),
        }
    }
    pub fn authorize(&self, key: &dyn KeyProvider, intent: Intent) -> Result<Value> {
        self.authorize_scoped(key, intent, false)
    }
    pub fn authorize_scoped(
        &self,
        key: &dyn KeyProvider,
        intent: Intent,
        match_only: bool,
    ) -> Result<Value> {
        let vault = match self.vault {
            Some(id) => id,
            None if self.host.is_none() => transaction(|s| Ok(s.header.id))?,
            _ => return Err(Invalid),
        };
        let pk = key.public();
        let reply = self.send(
            "begin",
            json!({"vault":vault,"public":encode(&pk),"intent":intent}),
        )?;
        let c: Challenge = serde_json::from_value(reply)?;
        let aad = context(vault, c.generation, c.challenge, &pk, &intent);
        let proof = key.open(aad.as_bytes(), &decode(&c.sealed)?)?;
        let ctx = slot_context(vault, c.generation, &pk);
        let wrapped = if let Intent::Approve { ref confirm, .. } = intent {
            let approval = c.approval.ok_or(Invalid)?;
            let target = decode(&approval.target)?;
            if fingerprint(&target) != *confirm {
                return Err(Denied);
            }
            let master = FileKey::from_bytes(&key.open(ctx.as_bytes(), &decode(&approval.slot)?)?)?;
            if encode(&master.public()) != approval.master {
                return Err(Denied);
            }
            Some(Recipient::new(&target, &master, vault, c.generation, true)?.wrapped)
        } else {
            None
        };
        let result = self.send(
            "finish",
            json!({"vault":vault,"challenge":c.challenge,"proof":encode(&proof),"wrapped":wrapped}),
        )?;
        match intent {
            Intent::Reveal { id } => {
                let d: Delivery = serde_json::from_value(result)?;
                let aad = serde_json::to_vec(&(1, vault, c.generation, &d.record))?;
                if d.record.id != id || !d.record.evidence || decode(&d.aad)? != aad {
                    return Err(Denied);
                }
                let master = FileKey::from_bytes(&key.open(ctx.as_bytes(), &decode(&d.slot)?)?)?;
                let e = serde_json::from_slice(&unprotect(&master, &aad, &decode(&d.blob)?)?)?;
                drop(master);
                terminal(e, match_only)?;
                Ok(Value::Null)
            }
            Intent::Enroll => {
                if result["fingerprint"] != fingerprint(&pk)
                    || result["request"] != c.challenge.to_string()
                {
                    return Err(Denied);
                }
                Ok(
                    json!({"request":c.challenge,"fingerprint":fingerprint(&pk),"expires":result["expires"].as_u64().ok_or(Invalid)?}),
                )
            }
            Intent::Approve { confirm, .. } => {
                if result["id"] != vault.to_string()
                    || !result["recipients"]
                        .as_array()
                        .is_some_and(|rows| rows.iter().any(|r| r["fingerprint"] == confirm))
                {
                    return Err(Denied);
                }
                Ok(json!({"approved":confirm,"id":vault}))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn expiration_and_generation() {
        let g = Uuid::new_v4();
        let p = Pending {
            generation: g,
            created: 10,
            public: String::new(),
            digest: String::new(),
            proven: false,
            intent: Intent::Enroll,
        };
        assert!(p.valid(g, 309));
        assert!(!p.valid(g, 310));
        assert!(!p.valid(g, 9));
        assert!(!p.valid(Uuid::new_v4(), 10));
    }
}
