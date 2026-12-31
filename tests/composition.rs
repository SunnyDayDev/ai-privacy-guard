use std::fs;
use std::io::Write;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::process::{Command, Output, Stdio};

fn run(home: &Path, args: &[&str]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_privacy-guard"))
        .args(args)
        .env_clear()
        .env("HOME", home)
        .current_dir(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let input: &[u8] = if args.contains(&"hook") {
        br#"{"hook_event_name":"UserPromptSubmit","prompt":"hello"}"#
    } else {
        b"hello"
    };
    let _ = child.stdin.take().unwrap().write_all(input);
    let result = child.wait_with_output().unwrap();
    for stream in [&result.stdout, &result.stderr] {
        assert!(!String::from_utf8_lossy(stream).contains("SyntheticCanary"));
    }
    result
}

#[test]
fn profile_is_scoped_to_one_invocation() {
    let home = tempfile::tempdir().unwrap();
    let account = home.path().join(".config/ai-privacy-guard");
    let profiles = account.join("profiles");
    let profile = profiles.join("lab-2");
    fs::create_dir_all(&profile).unwrap();
    fs::write(account.join("config.toml"), "worker='/nonexistent'").unwrap();
    fs::write(profile.join("config.toml"), "").unwrap();
    fs::write(profile.join("modules.toml"), "version=1").unwrap();
    let scan = |args: &[&str]| run(home.path(), args).status.code();
    std::thread::scope(|s| {
        let other = s.spawn(|| scan(&["scan"]));
        assert_eq!(scan(&["--profile", "lab-2", "scan"]), Some(0));
        assert_eq!(other.join().unwrap(), Some(2));
    });
    assert_eq!(scan(&["scan", "--profile", "lab-2"]), Some(0));
    assert_eq!(scan(&["scan"]), Some(2));
    assert_eq!(
        scan(&["--profile", "missing", "scan", "--profile=lab-2"]),
        Some(2)
    );
    assert_eq!(
        fs::read_to_string(account.join("config.toml")).unwrap(),
        "worker='/nonexistent'"
    );
}

#[test]
fn rejected_selections_cannot_use_another_profile() {
    let home = tempfile::tempdir().unwrap();
    let account = home.path().join(".config/ai-privacy-guard");
    let profiles = account.join("profiles");
    let longest = "a".repeat(64);
    let valid = profiles.join(&longest);
    fs::create_dir_all(&valid).unwrap();
    fs::write(valid.join("config.toml"), "").unwrap();
    symlink(&valid, profiles.join("link")).unwrap();
    let scan = |name: &str| run(home.path(), &["--profile", name, "scan"]).status.code();
    assert_eq!(scan(&longest), Some(0));
    for name in [
        "",
        ".",
        "..",
        "_private",
        "invalid.dot",
        "link",
        "missing",
        "../other",
        "x/y",
        "тест",
        &"a".repeat(65),
    ] {
        assert_eq!(scan(name), Some(2));
    }
    let file = valid.join("modules.toml");
    for invalid in [
        "version=true",
        "version=2",
        "typo='SyntheticCanary'",
        "[storage",
        "inspection=[]",
        "[unknown]",
        &" ".repeat(65537),
    ] {
        fs::write(&file, invalid).unwrap();
        assert_eq!(scan(&longest), Some(2));
    }
    fs::write(&file, " ".repeat(65536)).unwrap();
    assert_eq!(scan(&longest), Some(0));
    symlink(file, account.join("modules.toml")).unwrap();
    assert_eq!(run(home.path(), &["scan"]).status.code(), Some(2));
    assert!(run(home.path(), &["mode"]).status.success());
}

#[test]
fn unavailable_profile_preserves_hook_notification() {
    let home = tempfile::tempdir().unwrap();
    let account = home.path().join(".config/ai-privacy-guard");
    fs::create_dir_all(&account).unwrap();
    fs::write(account.join("mode"), "notify\n").unwrap();
    let result = run(
        home.path(),
        &["--profile", "missing", "hook", "codex", "UserPromptSubmit"],
    );
    assert!(result.status.success());
    let json: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(
        json["systemMessage"],
        "Privacy Guard inspection incomplete. Notify only."
    );
    assert!(json.get("decision").is_none());
    let git = run(home.path(), &["--profile", "missing", "git", "staged"]);
    assert!(git.status.success());
    assert!(String::from_utf8_lossy(&git.stderr).contains("incomplete. Notify only."));
}
