//! Local control and data client. Only the trusted worker owns a Docker connection.
use serde_json::{Value, json};
use std::{
    fs,
    io::{ErrorKind, Read, Write},
    os::unix::{
        fs::{FileTypeExt, MetadataExt},
        net::UnixStream,
    },
    path::Path,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const CONTROL: Duration = Duration::from_secs(1);
const STARTUP: Duration = Duration::from_secs(5);

fn remaining(deadline: Instant) -> Result<Duration, ()> {
    deadline.checked_duration_since(Instant::now()).ok_or(())
}

fn connect(deadline: Instant) -> Result<Option<UnixStream>, ()> {
    let dir = crate::composition::account_dir()?.join("run");
    let private = |meta: &fs::Metadata| {
        meta.uid() == rustix::process::geteuid().as_raw() && meta.mode() & 0o077 == 0
    };
    for (p, is_dir) in [(&dir, true), (&dir.join("guard.sock"), false)] {
        let meta = match p.symlink_metadata() {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Ok(m) if private(&m) => m,
            _ => return Err(()),
        };
        if (is_dir && !meta.is_dir()) || (!is_dir && !meta.file_type().is_socket()) {
            return Err(());
        }
    }
    // A full Unix socket backlog can block connect before socket timeouts
    // can be set. Only the socket path goes to this thread, never the batch.
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .spawn(move || {
            let _ = tx.send(UnixStream::connect(dir.join("guard.sock")));
        })
        .map_err(|_| ())?;
    match rx
        .recv_timeout(remaining(deadline)?.min(CONTROL))
        .map_err(|_| ())?
    {
        Ok(s) => Ok(Some(s)),
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => {
            Ok(None)
        }
        _ => Err(()),
    }
}

// Recompute time left after every partial read and write. A per-operation
// socket timeout alone allows a slow peer to extend the pass indefinitely.
fn exchange(
    stream: &mut UnixStream,
    data: &[u8],
    deadline: Instant,
    limit: usize,
) -> Result<Vec<u8>, ()> {
    let write_deadline = deadline.min(Instant::now() + CONTROL);
    for mut bytes in [data, b"\n"] {
        while !bytes.is_empty() {
            stream
                .set_write_timeout(Some(remaining(write_deadline)?))
                .map_err(|_| ())?;
            let n = stream.write(bytes).map_err(|_| ())?;
            if n == 0 {
                return Err(());
            }
            bytes = &bytes[n..];
        }
    }
    let mut reply = Vec::new();
    let mut chunk = [0; 8192];
    loop {
        stream
            .set_read_timeout(Some(remaining(deadline)?))
            .map_err(|_| ())?;
        let n = stream.read(&mut chunk).map_err(|_| ())?;
        if n == 0 || reply.len() + n > limit || Instant::now() >= deadline {
            return Err(());
        }
        reply.extend_from_slice(&chunk[..n]);
        if let Some(end) = chunk[..n].iter().position(|b| *b == b'\n') {
            return (end + 1 == n).then_some(reply).ok_or(());
        }
    }
}

fn send(s: &mut UnixStream, cmd: Value, deadline: Instant) -> Result<String, ()> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Control {
        state: String,
    }

    let deadline = deadline.min(Instant::now() + CONTROL);
    let reply = exchange(s, cmd.to_string().as_bytes(), deadline, 4096)?;
    // A JSON map would silently keep the last of two conflicting states.
    // Derived records also accept positional arrays unless checked here.
    if reply.trim_ascii_start().first() != Some(&b'{') {
        return Err(());
    }
    let response: Control = serde_json::from_slice(&reply).map_err(|_| ())?;
    Ok(response.state)
}

pub fn state() -> &'static str {
    let deadline = Instant::now() + CONTROL;
    match connect(deadline) {
        Ok(None) => "stopped",
        Ok(Some(mut s)) => match send(&mut s, json!({"op":"status"}), deadline) {
            Ok(v) if v == "running" => "running",
            Ok(v) if v == "disconnected" => "disconnected",
            _ => "unavailable",
        },
        _ => "unavailable",
    }
}

pub fn stop() -> Result<(), ()> {
    let deadline = Instant::now() + CONTROL;
    if let Some(mut s) = connect(deadline)?
        && send(&mut s, json!({"op":"stop"}), deadline)? != "stopped"
    {
        return Err(());
    }
    Ok(())
}

pub fn start(path: &Path, container: Option<&str>) -> Result<(), ()> {
    open(path, container, true, None)?.map(drop).ok_or(())
}

pub struct Session(UnixStream);

/// Negotiate once, on the connection that will carry the batch. None selects
/// one-shot delivery even if another profile won the race to start a daemon.
pub fn open(
    path: &Path,
    container: Option<&str>,
    auto: bool,
    pass_deadline: Option<Instant>,
) -> Result<Option<Session>, ()> {
    let startup = Instant::now() + STARTUP;
    let deadline = pass_deadline.map_or(startup, |until| until.min(startup));
    if !path.is_absolute() || Instant::now() >= deadline {
        return Err(());
    }
    let mut stream = match connect(deadline)? {
        Some(s) => s,
        None if auto => launch(path, container, deadline)?,
        None => return Ok(None),
    };
    let inherited = std::env::var("AI_PRIVACY_CONTAINER").ok();
    let hello = json!({"op":"open","worker":path,"container":inherited});
    match send(&mut stream, hello, deadline)?.as_str() {
        "different" => Ok(None),
        "ready" => Ok(Some(Session(stream))),
        _ => Err(()),
    }
}

fn launch(path: &Path, container: Option<&str>, deadline: Instant) -> Result<UnixStream, ()> {
    remaining(deadline)?;
    let mut command = Command::new(path);
    command.env_clear();
    for key in [
        "HOME",
        "PATH",
        "LANG",
        "LC_ALL",
        "TMPDIR",
        "AI_PRIVACY_CONTAINER",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, &value);
            if key == "AI_PRIVACY_CONTAINER" {
                command.env("AI_PRIVACY_LAUNCH_CONTAINER", value);
            }
        }
    }
    let mut child = command
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONSAFEPATH", "1")
        .env("AI_PRIVACY_SERVE_WORKER", path)
        .env(
            "AI_PRIVACY_INITIAL_CONTAINER",
            container.unwrap_or_default(),
        )
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ())?;
    while Instant::now() < deadline {
        if let Ok(Some(stream)) = connect(deadline) {
            return Ok(stream);
        }
        if let Ok(Some(status)) = child.try_wait()
            && !status.success()
        {
            return Err(());
        }
        thread::sleep(
            deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(20)),
        );
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(())
}

impl Session {
    /// Consume the negotiated connection. A failed submission cannot select one-shot.
    pub fn request(mut self, data: &[u8], deadline: Instant) -> Result<Vec<u8>, ()> {
        exchange(&mut self.0, data, deadline, 4 * 1024 * 1024 + 1)
    }
}
