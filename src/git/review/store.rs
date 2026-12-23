//! Serialize short read-modify-write transactions across hook and UI processes.
use super::{State, git};
use rustix::fs::OFlags;
use std::{
    fs::{self, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};
const LIMIT: usize = 768 * 1024;

fn directory() -> Result<PathBuf, ()> {
    let path = git(&["rev-parse", "--absolute-git-dir"])?;
    Ok(PathBuf::from(path.strip_suffix('\n').ok_or(())?).join("ai-privacy-guard"))
}

pub(super) fn exists() -> Result<bool, ()> {
    directory()?
        .join("reviews.json")
        .try_exists()
        .map_err(|_| ())
}

fn validate_directory(dir: &Path) -> Result<(), ()> {
    let meta = dir.symlink_metadata().map_err(|_| ())?;
    if !meta.is_dir()
        || meta.uid() != rustix::process::geteuid().as_raw()
        || meta.mode() & 0o077 != 0
    {
        return Err(());
    }
    Ok(())
}

pub(super) fn list() -> Result<State, ()> {
    let dir = directory()?;
    validate_directory(&dir)?;
    // Writers atomically replace this file. Readers need no lock or writes.
    read(&dir.join("reviews.json")).map(|(state, _)| state)
}

fn read(path: &Path) -> Result<(State, Vec<u8>), ()> {
    let flags = (OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32;
    let mut before = Vec::new();
    let state: State = match OpenOptions::new().read(true).custom_flags(flags).open(path) {
        Ok(f) => {
            let meta = f.metadata().map_err(|_| ())?;
            if !meta.is_file() || meta.mode() & 0o077 != 0 || meta.len() > LIMIT as u64 {
                return Err(());
            }
            f.take(LIMIT as u64 + 1)
                .read_to_end(&mut before)
                .map_err(|_| ())?;
            serde_json::from_slice(&before).map_err(|_| ())?
        }
        Err(e) if e.kind() == ErrorKind::NotFound => State::default(),
        Err(_) => return Err(()),
    };
    if !state
        .reviews
        .iter()
        .chain(&state.awaiting)
        .all(|r| r.validate())
    {
        return Err(());
    }
    Ok((state, before))
}

pub(super) fn update<T>(edit: impl FnOnce(&mut State) -> Result<T, ()>) -> Result<T, ()> {
    let dir = directory()?;
    match fs::DirBuilder::new().mode(0o700).create(&dir) {
        Ok(()) => (),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => (),
        Err(_) => return Err(()),
    }
    validate_directory(&dir)?;
    let flags = (OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(flags)
        .read(true)
        .write(true)
        .open(dir.join("reviews.lock"))
        .map_err(|_| ())?;
    if !lock.metadata().map_err(|_| ())?.is_file() {
        return Err(());
    }
    lock.lock().map_err(|_| ())?;
    let path = dir.join("reviews.json");
    let (mut state, before) = read(&path)?;
    let result = edit(&mut state)?;
    let bytes = serde_json::to_vec(&state).map_err(|_| ())?;
    if bytes.len() > LIMIT {
        return Err(());
    }
    if before != bytes {
        let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|_| ())?;
        tmp.write_all(&bytes).map_err(|_| ())?;
        tmp.persist(path).map_err(|_| ())?;
    }
    Ok(result)
}
