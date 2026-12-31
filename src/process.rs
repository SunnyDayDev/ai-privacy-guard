//! One-shot subprocess adapter shared by detectors, strategies and configuration.
use rustix::{
    fs::{OFlags, fcntl_setfl},
    process::{Pid, Signal, kill_process_group},
};
use std::{
    io::{ErrorKind, Read, Write},
    os::unix::process::CommandExt,
    path::Path,
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use wait_timeout::ChildExt;

pub(crate) fn invoke(
    path: &Path,
    args: &[&str],
    data: Vec<u8>,
    timeout: u64,
) -> Result<(i32, Vec<u8>), ()> {
    let deadline = Instant::now()
        .checked_add(Duration::from_secs(timeout))
        .ok_or(())?;
    invoke_until(path, args, &data, deadline)
}

pub(crate) fn invoke_until(
    path: &Path,
    args: &[&str],
    data: &[u8],
    deadline: Instant,
) -> Result<(i32, Vec<u8>), ()> {
    let mut command = Command::new(path);
    command.env_remove("APG_BB_CONTEXT").args(args);
    run(command, data, deadline, 4 * 1024 * 1024)
}

pub(crate) fn run(
    mut command: Command,
    data: &[u8],
    deadline: Instant,
    limit: usize,
) -> Result<(i32, Vec<u8>), ()> {
    if !Path::new(command.get_program()).is_absolute() || Instant::now() >= deadline {
        return Err(());
    }
    let mut child = command
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .current_dir("/")
        .spawn()
        .map_err(|_| ())?;
    let response = exchange(&mut child, data, deadline, limit).and_then(|bytes| {
        let remaining = deadline.checked_duration_since(Instant::now()).ok_or(())?;
        let status = child.wait_timeout(remaining).map_err(|_| ())?.ok_or(())?;
        Ok((status, bytes))
    });
    let Ok((status, bytes)) = response else {
        // Keep the leader unreaped until its pipes close. A descendant can
        // otherwise hold either descriptor open long after the leader exits.
        if let Some(pid) = Pid::from_raw(child.id() as i32) {
            let _ = kill_process_group(pid, Signal::KILL);
        }
        let _ = child.kill();
        let _ = child.wait();
        return Err(());
    };
    if Instant::now() >= deadline {
        return Err(());
    }
    Ok((status.code().ok_or(())?, bytes))
}

// Drain and write concurrently under one absolute deadline. Blocking joins
// and per-read timeouts both let an inherited pipe extend a request forever.
fn exchange(
    child: &mut Child,
    mut data: &[u8],
    deadline: Instant,
    limit: usize,
) -> Result<Vec<u8>, ()> {
    let input = child.stdin.take().ok_or(())?;
    let mut output = child.stdout.take().ok_or(())?;
    fcntl_setfl(&input, OFlags::NONBLOCK).map_err(|_| ())?;
    fcntl_setfl(&output, OFlags::NONBLOCK).map_err(|_| ())?;
    let mut input = Some(input);
    let mut bytes = vec![];
    let mut buf = [0; 16384];
    let mut eof = false;
    while !eof || input.is_some() {
        if Instant::now() >= deadline {
            return Err(());
        }
        let mut idle = true;
        if let Some(pipe) = &mut input {
            if !data.is_empty() {
                match pipe.write(data) {
                    Ok(0) => return Err(()),
                    Ok(n) => {
                        data = &data[n..];
                        idle = false;
                    }
                    Err(e) if e.kind() == ErrorKind::WouldBlock => (),
                    Err(_) => return Err(()),
                }
            }
            if data.is_empty() {
                input = None;
            }
        }
        if !eof {
            match output.read(&mut buf) {
                Ok(0) => eof = true,
                Ok(n) if bytes.len() + n <= limit => {
                    bytes.extend_from_slice(&buf[..n]);
                    idle = false;
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => (),
                _ => return Err(()),
            }
        }
        if idle && (!eof || input.is_some()) {
            thread::sleep(Duration::from_millis(1));
        }
    }
    Ok(bytes)
}
