//! Row authentication is independent of the database. Only an encrypted
//! vault has a reader-wrapped evidence master and a key lifecycle.
use super::{Error::*, Result, crypto::*, evidence::Evidence};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Protection {
    #[default]
    Encrypted,
    Plaintext,
}

pub enum Reader<'a> {
    Registered(&'a dyn KeyProvider),
    Local,
}

fn authenticator(key: &[u8], name: &[u8], plain: &[u8]) -> Result<Hmac<sha2::Sha256>> {
    let mut mac = Hmac::new_from_slice(key).map_err(|_| Invalid)?;
    mac.update(b"plaintext/v1/");
    mac.update(name);
    mac.update(&[0]);
    mac.update(plain);
    Ok(mac)
}

impl Protection {
    pub fn require_encrypted(self) -> Result<()> {
        match self {
            Self::Encrypted => Ok(()),
            Self::Plaintext => Err(Incompatible),
        }
    }

    pub fn wrap(self, key: &[u8], name: &[u8], plain: &[u8]) -> Result<Secret> {
        match self {
            Self::Encrypted => lock(key, name, plain).map(Zeroizing::new),
            Self::Plaintext => {
                let tag = authenticator(key, name, plain)?.finalize().into_bytes();
                Ok(Zeroizing::new([tag.as_slice(), plain].concat()))
            }
        }
    }

    pub fn open(self, key: &[u8], name: &[u8], bytes: &[u8]) -> Result<Secret> {
        match self {
            Self::Encrypted => unlock(key, name, bytes),
            Self::Plaintext => {
                let (tag, plain) = bytes.split_at_checked(32).ok_or(Invalid)?;
                authenticator(key, name, plain)?
                    .verify_slice(tag)
                    .map_err(|_| Denied)?;
                Ok(Zeroizing::new(plain.to_vec()))
            }
        }
    }

    pub fn provision(self, recipient: Option<&[u8]>) -> Result<Header> {
        let id = Uuid::new_v4();
        let generation = Uuid::new_v4();
        let (master, recipients) = match (self, recipient) {
            (Self::Encrypted, Some(pk)) => {
                let key = FileKey::generate()?;
                (
                    encode(&key.public()),
                    vec![Recipient::new(pk, &key, id, generation, false)?],
                )
            }
            (Self::Plaintext, None) => (String::new(), vec![]),
            _ => return Err(Denied),
        };
        Ok(Header {
            version: 1,
            id,
            generation,
            revision: 0,
            enabled: true,
            master,
            index_key: encode(&random(32)?),
            recipients,
        })
    }

    pub fn validate(self, header: &Header) -> Result<()> {
        if header.version != 1 || header.revision == 0 || header.revision == u64::MAX {
            return Err(Incompatible);
        }
        match self {
            Self::Encrypted if !header.recipients.is_empty() && !header.master.is_empty() => Ok(()),
            Self::Plaintext if header.recipients.is_empty() && header.master.is_empty() => Ok(()),
            _ => Err(Invalid),
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Recipient {
    pub public: String,
    pub wrapped: String,
    pub verified: bool,
}
impl Recipient {
    pub fn new(
        pk: &[u8],
        master: &FileKey,
        id: Uuid,
        gen_id: Uuid,
        verified: bool,
    ) -> Result<Self> {
        let ctx = slot_context(id, gen_id, pk);
        Ok(Self {
            public: encode(pk),
            wrapped: encode(&seal(pk, ctx.as_bytes(), &master.secret())?),
            verified,
        })
    }
}
pub fn slot_context(id: Uuid, g: Uuid, pk: &[u8]) -> String {
    format!("slot/v1/{id}/{g}/{}", fingerprint(pk))
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Header {
    pub version: u8,
    pub id: Uuid,
    pub generation: Uuid,
    pub revision: u64,
    pub enabled: bool,
    pub master: String,
    pub index_key: String,
    pub recipients: Vec<Recipient>,
}
impl Header {
    pub(super) fn seal_evidence(&self, aad: &[u8], evidence: &Evidence) -> Result<String> {
        let plain = Zeroizing::new(serde_json::to_vec(evidence)?);
        Ok(encode(&protect(&decode(&self.master)?, aad, &plain)?))
    }

    pub(super) fn open_evidence(
        &self,
        reader: &dyn KeyProvider,
        aad: &[u8],
        sealed: &[u8],
    ) -> Result<Evidence> {
        let master = self.master_key(reader)?;
        let plain = unprotect(&master, aad, sealed)?;
        Ok(serde_json::from_slice(&plain)?)
    }

    pub fn master_key(&self, reader: &dyn KeyProvider) -> Result<FileKey> {
        let pk = reader.public();
        let r = self
            .recipients
            .iter()
            .find(|r| r.public == encode(&pk))
            .ok_or(Denied)?;
        let ctx = slot_context(self.id, self.generation, &pk);
        let key = FileKey::from_bytes(&reader.open(ctx.as_bytes(), &decode(&r.wrapped)?)?)?;
        if encode(&key.public()) != self.master {
            return Err(Denied);
        }
        Ok(key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plaintext_is_readable_but_bound_to_key_and_row() -> Result<()> {
        let key = random(32)?;
        let value = random(64)?;
        let mode = Protection::Plaintext;
        let mut stored = mode.wrap(&key, b"first", &value)?;
        assert!(stored.ends_with(&value));
        assert!(mode.open(&key, b"first", &stored)? == value);
        assert!(mode.open(&key, b"other", &stored).is_err());
        assert!(mode.open(&random(32)?, b"first", &stored).is_err());
        assert!(Protection::Encrypted.open(&key, b"first", &stored).is_err());
        stored[32] ^= 1;
        assert!(mode.open(&key, b"first", &stored).is_err());
        Ok(())
    }
}
