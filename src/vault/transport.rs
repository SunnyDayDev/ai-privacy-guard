//! No shell, user-supplied command, forwarded agent or automatic host enrollment.
use super::*;
use serde::Deserialize;
use std::io::Read;
use std::process::{Command, Stdio};
use wait_timeout::ChildExt;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    version: u8,
    id: Uuid,
    outcome: String,
    result: Value,
    revision: u64,
}
pub fn send(host: &str, op: &str, params: Value) -> Result<Value> {
    if host.is_empty()
        || host.len() > 128
        || host.starts_with('-')
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    {
        return Err(Invalid);
    }
    let id = Uuid::new_v4();
    let frame = serde_json::to_vec(&json!({"version":1,"id":id,"op":op,"params":params}))?;
    if frame.len() > 4194304 {
        return Err(Invalid);
    }
    let mut child = Command::new("/usr/bin/ssh")
        .args([
            "-T",
            "-a",
            "-x",
            "-oBatchMode=yes",
            "-oStrictHostKeyChecking=yes",
            "-oClearAllForwardings=yes",
            "-oConnectTimeout=5",
            "--",
            host,
            "privacy-guard vault reader",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut output = child.stdout.take().ok_or(Unavailable)?.take(4194305);
    let mut input = child.stdin.take().ok_or(Unavailable)?;
    let io = std::thread::spawn(move || -> Result<Vec<u8>> {
        input.write_all(&frame)?;
        drop(input);
        let mut b = Vec::new();
        output.read_to_end(&mut b)?;
        Ok(b)
    });
    let Ok(Some(status)) = child.wait_timeout(std::time::Duration::from_secs(20)) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(Unavailable);
    };
    if !status.success() {
        return Err(Unavailable);
    }
    let b = io.join().map_err(|_| Unavailable)??;
    if b.len() > 4194304 {
        return Err(Invalid);
    }
    let reply: Reply = serde_json::from_slice(&b)?;
    if reply.version != 1 || reply.id != id || reply.revision == 0 || reply.outcome != "ok" {
        return Err(Invalid);
    }
    Ok(reply.result)
}
