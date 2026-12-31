//! Storage API v1. The private pipe carries opaque rows, never host keys.
use super::{
    Error::*,
    Result,
    crypto::{decode, encode},
    database::{MAX_ROW, Rows},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::os::{fd::OwnedFd, unix::net::UnixStream};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use uuid::Uuid;
use wait_timeout::ChildExt;
use zeroize::Zeroizing;

const LIMIT: usize = 12 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(5);
const PAGE: usize = 256;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, bound(deserialize = "T: Deserialize<'de>"))]
struct Reply<T> {
    version: u8,
    id: String,
    // A get may return explicit null. A missing result is always malformed.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    result: T,
}

pub struct Program {
    child: Child,
    pipe: UnixStream,
}

impl Drop for Program {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn remaining(until: Instant) -> Result<Duration> {
    until
        .checked_duration_since(Instant::now())
        .ok_or(Unavailable)
}

impl Program {
    pub fn begin(path: &Path, dir: &Path, create: bool) -> Result<Self> {
        let (pipe, provider) = UnixStream::pair()?;
        let child = Command::new(path)
            .current_dir(dir)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .stdin(OwnedFd::from(provider.try_clone()?))
            .stdout(OwnedFd::from(provider))
            .stderr(Stdio::null())
            .spawn()?;
        let program = Self { child, pipe };
        program.ack(json!({"op":"begin","create":create}))?;
        Ok(program)
    }

    fn request<T: DeserializeOwned>(&self, mut frame: Value) -> Result<T> {
        let id = Uuid::new_v4().to_string();
        frame["version"] = json!(1);
        frame["id"] = json!(id);
        let mut input = Zeroizing::new(serde_json::to_vec(&frame)?);
        input.push(b'\n');
        if input.len() > LIMIT {
            return Err(Invalid);
        }
        // A trickle of bytes cannot extend a single exchange indefinitely.
        let until = Instant::now() + TIMEOUT;
        let mut pipe = &self.pipe;
        let mut bytes = input.as_slice();
        while !bytes.is_empty() {
            pipe.set_write_timeout(Some(remaining(until)?))?;
            let n = pipe.write(bytes)?;
            if n == 0 {
                return Err(Unavailable);
            }
            bytes = &bytes[n..];
        }
        let mut output = Zeroizing::new(Vec::new());
        let mut chunk = Zeroizing::new([0u8; 8192]);
        loop {
            pipe.set_read_timeout(Some(remaining(until)?))?;
            let n = pipe.read(&mut *chunk)?;
            if n == 0 {
                return Err(Unavailable);
            }
            if output.len() + n > LIMIT {
                return Err(Invalid);
            }
            output.extend_from_slice(&chunk[..n]);
            if let Some(i) = chunk[..n].iter().position(|b| *b == b'\n') {
                if i + 1 != n {
                    return Err(Invalid);
                }
                break;
            }
        }
        remaining(until)?;
        // Serde also accepts positional arrays for structs. The wire is an object.
        if !output.trim_ascii_start().starts_with(b"{") {
            return Err(Invalid);
        }
        let reply: Reply<T> = serde_json::from_slice(&output)?;
        if reply.id != id || reply.version != 1 {
            return Err(Incompatible);
        }
        Ok(reply.result)
    }

    fn ack(&self, frame: Value) -> Result<()> {
        if !self.request::<bool>(frame)? {
            return Err(Invalid);
        }
        Ok(())
    }

    pub fn finish(mut self, commit: bool) -> Result<()> {
        self.ack(json!({"op": if commit {"commit"} else {"abort"}}))?;
        if !self
            .child
            .wait_timeout(TIMEOUT)?
            .is_some_and(|s| s.success())
        {
            return Err(Unavailable);
        }
        // The provider must exit after its final response and close all writers.
        self.pipe.set_nonblocking(true)?;
        if self.pipe.read(&mut [0])? != 0 {
            return Err(Invalid);
        }
        Ok(())
    }
}

impl Rows for Program {
    fn get(&self, key: &str) -> Result<Option<Vec<u8>>> {
        let value: Option<String> = self.request(json!({"op":"get","key":key}))?;
        let Some(encoded) = value else {
            return Ok(None);
        };
        let bytes = decode(&encoded)?;
        if bytes.len() > MAX_ROW {
            return Err(Invalid);
        }
        Ok(Some(bytes))
    }

    fn put(&mut self, key: &str, value: &[u8]) -> Result<()> {
        self.ack(json!({"op":"put","key":key,"value":encode(value)}))
    }

    fn remove(&mut self, key: &str) -> Result<()> {
        self.ack(json!({"op":"remove","key":key}))
    }

    fn keys(&self, prefix: &str) -> Result<Vec<String>> {
        let mut keys = Vec::new();
        loop {
            let page: Vec<String> =
                self.request(json!({"op":"keys","prefix":prefix,"after":keys.last()}))?;
            let n = page.len();
            if n > PAGE || keys.len() + n > 1_000_000 {
                return Err(Invalid);
            }
            for key in page {
                if !(1..=128).contains(&key.len())
                    || !key.bytes().all(|c| c.is_ascii_graphic())
                    || !key.starts_with(prefix)
                    || keys.last().is_some_and(|prev| prev >= &key)
                {
                    return Err(Invalid);
                }
                keys.push(key);
            }
            if n < PAGE {
                return Ok(keys);
            }
        }
    }
}
