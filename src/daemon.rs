//! Local control and data client. Only the trusted worker owns a Docker connection.
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, ErrorKind, Read, Write},
    os::unix::{
        fs::{FileTypeExt, MetadataExt},
        net::UnixStream,
    },
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const CONTROL: Duration = Duration::from_secs(1);

fn connect() -> Result<Option<UnixStream>, ()> {
    let dir = crate::scanner::config_dir()?.join("run");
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
    match UnixStream::connect(dir.join("guard.sock")) {
        Ok(s) => {
            s.set_read_timeout(Some(CONTROL)).map_err(|_| ())?;
            s.set_write_timeout(Some(CONTROL)).map_err(|_| ())?;
            Ok(Some(s))
        }
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => {
            Ok(None)
        }
        _ => Err(()),
    }
}

fn send(s: &mut UnixStream, cmd: Value) -> Result<Value, ()> {
    writeln!(s, "{cmd}").map_err(|_| ())?;
    let mut reply = String::new();
    BufReader::new(s.take(4096))
        .read_line(&mut reply)
        .map_err(|_| ())?;
    if !reply.ends_with('\n') {
        return Err(());
    }
    serde_json::from_str(&reply).map_err(|_| ())
}

pub fn state() -> &'static str {
    match connect() {
        Ok(None) => "stopped",
        Ok(Some(mut s)) => match send(&mut s, json!({"op":"status"})) {
            Ok(v) if v["state"] == "running" => "running",
            Ok(v) if v["state"] == "disconnected" => "disconnected",
            _ => "unavailable",
        },
        _ => "unavailable",
    }
}

fn open(stream: &mut UnixStream, path: &Path) -> Result<Value, ()> {
    let container = std::env::var("AI_PRIVACY_CONTAINER").ok();
    send(
        stream,
        json!({"op":"open","worker":path,"container":container}),
    )
}

pub fn stop() -> Result<(), ()> {
    if let Some(mut s) = connect()?
        && send(&mut s, json!({"op":"stop"}))?["state"] != "stopped"
    {
        return Err(());
    }
    Ok(())
}

pub fn start(path: &Path, container: Option<&str>) -> Result<(), ()> {
    if !path.is_absolute() {
        return Err(());
    }
    if let Some(mut s) = connect()? {
        return if open(&mut s, path)?["state"] == "ready" {
            Ok(())
        } else {
            Err(())
        };
    }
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
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if let Ok(Some(mut stream)) = connect() {
            if open(&mut stream, path)?["state"] == "ready" {
                return Ok(());
            }
            return Err(());
        }
        if let Ok(Some(status)) = child.try_wait()
            && !status.success()
        {
            return Err(());
        }
        thread::sleep(Duration::from_millis(20));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(())
}

/// None selects the original one-shot transport. Never retry a submitted payload.
pub fn request(
    path: &Path,
    container: Option<&str>,
    auto: bool,
    data: &[u8],
    timeout: u64,
) -> Result<Option<Vec<u8>>, ()> {
    let mut stream = match connect()? {
        Some(s) => s,
        None if auto => {
            start(path, container)?;
            connect()?.ok_or(())?
        }
        None => return Ok(None),
    };
    let reply = open(&mut stream, path)?;
    match reply["state"].as_str() {
        Some("different") => return Ok(None),
        Some("ready") => (),
        _ => return Err(()),
    }
    stream
        .set_read_timeout(Some(Duration::from_secs(timeout)))
        .map_err(|_| ())?;
    stream.write_all(data).map_err(|_| ())?;
    stream.write_all(b"\n").map_err(|_| ())?;
    let mut answer = Vec::new();
    BufReader::new(stream.take(4 * 1024 * 1024 + 1))
        .read_until(b'\n', &mut answer)
        .map_err(|_| ())?;
    if answer.last() != Some(&b'\n') {
        return Err(());
    }
    Ok(Some(answer))
}
