//! Version 1 uses RFC 9180 base mode for reader slots and per-record data keys.
use super::{Error::*, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use chacha20poly1305::{
    ChaCha20Poly1305, KeyInit, XChaCha20Poly1305,
    aead::{Aead, Payload},
};
use hpke::{
    Deserializable, Kem, OpModeR, OpModeS, Serializable, aead::ChaCha20Poly1305 as Cipher,
    kdf::HkdfSha256 as Kdf, kem::DhP256HkdfSha256 as Suite,
};
use p256::{
    PublicKey, SecretKey,
    elliptic_curve::sec1::ToSec1Point,
    pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey, LineEnding},
};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub type Secret = Zeroizing<Vec<u8>>;
pub fn random(n: usize) -> Result<Secret> {
    let mut buffer = Zeroizing::new(vec![0; n]);
    getrandom::fill(&mut buffer).map_err(|_| Unavailable)?;
    Ok(buffer)
}
pub fn encode(v: &[u8]) -> String {
    STANDARD.encode(v)
}
pub fn decode(v: &str) -> Result<Vec<u8>> {
    STANDARD.decode(v).map_err(|_| Invalid)
}
pub fn fingerprint(v: &[u8]) -> String {
    Sha256::digest(v)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
pub fn public_pem(pem: &str) -> Result<Vec<u8>> {
    let key = PublicKey::from_public_key_pem(pem).map_err(|_| Invalid)?;
    Ok(key.to_sec1_point(false).as_bytes().to_vec())
}

pub trait KeyProvider {
    fn public(&self) -> Vec<u8>;
    fn open(&self, context: &[u8], message: &[u8]) -> Result<Secret>;
}
pub struct FileKey(SecretKey);
impl FileKey {
    pub fn from_bytes(b: &[u8]) -> Result<Self> {
        if b.len() != 32 {
            return Err(Invalid);
        }
        SecretKey::from_slice(b).map(Self).map_err(|_| Invalid)
    }
    pub fn generate() -> Result<Self> {
        let (key, _) = Suite::gen_keypair();
        Self::from_bytes(&Zeroizing::new(key.to_bytes().to_vec()))
    }
    pub fn from_pem(pem: &str) -> Result<Self> {
        SecretKey::from_pkcs8_pem(pem).map(Self).map_err(|_| Denied)
    }
    pub fn private_pem(&self) -> Result<Zeroizing<String>> {
        self.0.to_pkcs8_pem(LineEnding::LF).map_err(|_| Invalid)
    }
    pub fn public_pem(&self) -> Result<String> {
        self.0
            .public_key()
            .to_public_key_pem(LineEnding::LF)
            .map_err(|_| Invalid)
    }
    pub fn secret(&self) -> Secret {
        Zeroizing::new(self.0.to_bytes().to_vec())
    }
}
const INFO: &[u8] = b"ai-privacy-guard/vault/v1";
impl KeyProvider for FileKey {
    fn public(&self) -> Vec<u8> {
        self.0.public_key().to_sec1_point(false).as_bytes().to_vec()
    }
    fn open(&self, context: &[u8], message: &[u8]) -> Result<Secret> {
        let (enc, data) = message.split_at_checked(65).ok_or(Invalid)?;
        let key = <Suite as Kem>::PrivateKey::from_bytes(&self.secret()).map_err(|_| Invalid)?;
        let encapsulation = <Suite as Kem>::EncappedKey::from_bytes(enc).map_err(|_| Invalid)?;
        hpke::single_shot_open::<Cipher, Kdf, Suite>(
            &OpModeR::Base,
            &key,
            &encapsulation,
            INFO,
            data,
            context,
        )
        .map(Zeroizing::new)
        .map_err(|_| Denied)
    }
}
pub fn seal(public: &[u8], context: &[u8], plain: &[u8]) -> Result<Vec<u8>> {
    let key = <Suite as Kem>::PublicKey::from_bytes(public).map_err(|_| Invalid)?;
    let (enc, body) =
        hpke::single_shot_seal::<Cipher, Kdf, Suite>(&OpModeS::Base, &key, INFO, plain, context)
            .map_err(|_| Invalid)?;
    Ok([enc.to_bytes().as_slice(), &body].concat())
}

// XChaCha uses a fresh 192-bit nonce for each operation with the local metadata key.
pub fn lock(key: &[u8], aad: &[u8], msg: &[u8]) -> Result<Vec<u8>> {
    let nonce = random(24)?;
    let body = XChaCha20Poly1305::new_from_slice(key)
        .map_err(|_| Invalid)?
        .encrypt(
            nonce.as_slice().try_into().map_err(|_| Invalid)?,
            Payload { msg, aad },
        )
        .map_err(|_| Invalid)?;
    Ok([nonce.as_slice(), &body].concat())
}
pub fn unlock(key: &[u8], aad: &[u8], blob: &[u8]) -> Result<Secret> {
    let (n, msg) = blob.split_at_checked(24).ok_or(Invalid)?;
    XChaCha20Poly1305::new_from_slice(key)
        .map_err(|_| Invalid)?
        .decrypt(n.try_into().map_err(|_| Invalid)?, Payload { msg, aad })
        .map(Zeroizing::new)
        .map_err(|_| Denied)
}

// Evidence uses a new data key per encryption. The wire form is compatible with CryptoKit.
pub fn protect(master: &[u8], aad: &[u8], msg: &[u8]) -> Result<Vec<u8>> {
    let key = random(32)?;
    let nonce = random(12)?;
    let wrapped = seal(master, aad, &key)?;
    let data = ChaCha20Poly1305::new_from_slice(&key)
        .map_err(|_| Invalid)?
        .encrypt(
            nonce.as_slice().try_into().map_err(|_| Invalid)?,
            Payload { msg, aad },
        )
        .map_err(|_| Invalid)?;
    Ok([wrapped.as_slice(), &nonce, &data].concat())
}
pub fn unprotect(master: &dyn KeyProvider, aad: &[u8], blob: &[u8]) -> Result<Secret> {
    let (wrapped, data) = blob.split_at_checked(65 + 32 + 16).ok_or(Invalid)?;
    let key = master.open(aad, wrapped)?;
    let (n, msg) = data.split_at_checked(12).ok_or(Invalid)?;
    ChaCha20Poly1305::new_from_slice(&key)
        .map_err(|_| Invalid)?
        .decrypt(n.try_into().map_err(|_| Invalid)?, Payload { msg, aad })
        .map(Zeroizing::new)
        .map_err(|_| Denied)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_selected_recipient_and_record() {
        let a = FileKey::generate().unwrap();
        let b = FileKey::generate().unwrap();
        let master = FileKey::generate().unwrap();
        let wrapped = seal(&a.public(), b"slot", &master.secret()).unwrap();
        assert!(b.open(b"slot", &wrapped).is_err());
        let unlocked = FileKey::from_bytes(&a.open(b"slot", &wrapped).unwrap()).unwrap();
        let blob = protect(&master.public(), b"first", b"example").unwrap();
        assert_eq!(&*unprotect(&unlocked, b"first", &blob).unwrap(), b"example");
        assert!(unprotect(&unlocked, b"second", &blob).is_err());
        assert!(unprotect(&b, b"first", &blob).is_err());
    }
}
