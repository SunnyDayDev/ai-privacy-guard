//! Owner-only filesystem operations shared by account state and file readers.
use super::{
    Error::*,
    Result,
    crypto::{FileKey, Secret, public_pem},
};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

pub(super) fn no_links(p: &Path) -> Result<()> {
    if p.ancestors().any(Path::is_symlink) {
        return Err(Unsafe);
    }
    Ok(())
}
pub(super) fn check(m: &fs::Metadata, dir: bool) -> Result<()> {
    if m.uid() != rustix::process::geteuid().as_raw()
        || m.mode() & 0o077 != 0
        || if dir {
            !m.is_dir()
        } else {
            !m.is_file() || m.nlink() != 1
        }
    {
        return Err(Unsafe);
    }
    Ok(())
}
pub(super) fn options() -> OpenOptions {
    let mut o = OpenOptions::new();
    o.read(true)
        .custom_flags((rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32)
        .mode(0o600);
    o
}
pub fn write_new(path: &Path, bytes: &[u8]) -> Result<()> {
    no_links(path)?;
    let mut f = options().write(true).create_new(true).open(path)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(())
}
pub(super) fn read(path: &Path, private: bool) -> Result<Secret> {
    no_links(path)?;
    let f = options().open(path)?;
    let m = f.metadata()?;
    if private {
        check(&m, false)?
    }
    if !m.is_file() || m.len() > 16384 {
        return Err(Invalid);
    }
    let mut b = Zeroizing::new(Vec::new());
    f.take(16385).read_to_end(&mut b)?;
    if b.len() > 16384 {
        return Err(Invalid);
    }
    Ok(b)
}
pub fn reader(path: &Path) -> Result<FileKey> {
    FileKey::from_pem(std::str::from_utf8(&read(path, true)?).map_err(|_| Invalid)?)
}
pub fn public(path: &Path) -> Result<Vec<u8>> {
    public_pem(std::str::from_utf8(&read(path, false)?).map_err(|_| Invalid)?)
}

pub fn acquire(dir: &Path) -> Result<File> {
    if !dir.try_exists()? {
        return Err(Unconfigured);
    }
    check(&fs::symlink_metadata(dir)?, true)?;
    let guard = options().write(true).open(dir.join("lock"))?;
    check(&guard.metadata()?, false)?;
    let start = Instant::now();
    loop {
        match guard.try_lock() {
            Ok(()) => break,
            Err(std::fs::TryLockError::WouldBlock)
                if start.elapsed() < Duration::from_millis(750) =>
            {
                std::thread::sleep(Duration::from_millis(10))
            }
            _ => return Err(Conflict),
        }
    }
    if guard.metadata()?.ino() != fs::symlink_metadata(dir.join("lock"))?.ino() {
        return Err(Conflict);
    }
    Ok(guard)
}
