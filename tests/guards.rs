use serde_json::{Value, json};
use std::{
    io::Write,
    path::Path,
    process::{Command, Output, Stdio},
};

fn run(dir: &Path, args: &[&str], input: &str) -> Output {
    let mut c = Command::new(env!("CARGO_BIN_EXE_privacy-guard"))
        .args(args)
        .current_dir(dir)
        .env("HOME", dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    c.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
    let out = c.wait_with_output().unwrap();
    for b in [&out.stdout, &out.stderr] {
        assert!(!String::from_utf8_lossy(b).contains("SyntheticCanary"))
    }
    out
}
#[test]
fn detects_without_echo() {
    let d = tempfile::tempdir().unwrap();
    for s in [
        "password: SyntheticCanary",
        "BOT_TOKEN=SyntheticCanary",
        concat!("Bearer ", "SyntheticCanary"),
        "🔑 \"apiKey\":\"SyntheticCanary\"",
        concat!("-----BEGIN ", "PRIVATE KEY-----"),
    ] {
        let out = run(d.path(), &["scan"], s);
        assert_eq!(out.status.code(), Some(1));
    }
    for s in [
        "bb secret request API_KEY --write-env .env",
        "python3 consume.py",
        "token=${API_TOKEN}",
        "Saved to .env",
        "password: [PASSWORD]",
    ] {
        assert!(run(d.path(), &["scan"], s).status.success(), "{s}");
    }
}
#[test]
fn hooks() {
    let d = tempfile::tempdir().unwrap();
    for kind in ["codex", "claude"] {
        for (event, field) in [
            ("UserPromptSubmit", "prompt"),
            ("PreToolUse", "tool_input"),
            ("PostToolUse", "tool_response"),
        ] {
            let input = json!({"hook_event_name":event,"tool_name":"Bash",field:"PASSWORD=SyntheticCanary"});
            let out = run(d.path(), &["hook", kind, event], &input.to_string());
            let j: Value = serde_json::from_slice(&out.stdout).unwrap();
            if event == "PreToolUse" {
                assert_eq!(j["hookSpecificOutput"]["permissionDecision"], "deny")
            } else if kind == "claude" && event == "PostToolUse" {
                assert!(j["hookSpecificOutput"]["updatedToolOutput"]["stdout"].is_string())
            } else {
                assert_eq!(j["decision"], "block")
            }
        }
    }
}

fn git(dir: &Path, args: &[&str]) -> Output {
    Command::new("git")
        .args(args)
        .env("HOME", dir)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "Test")
        .env("GIT_AUTHOR_EMAIL", "test@example.org")
        .env("GIT_COMMITTER_NAME", "Test")
        .env("GIT_COMMITTER_EMAIL", "test@example.org")
        .current_dir(dir)
        .output()
        .unwrap()
}

#[test]
fn init_preserves_config_and_checks_index() {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    assert!(git(d, &["init", "-q"]).status.success());
    fs::create_dir(d.join(".codex")).unwrap();
    let config = d.join(".codex/hooks.json");
    fs::write(
        &config,
        r#"{"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"echo unrelated"}]}]}}"#,
    )
    .unwrap();
    let hook = d.join(".git/hooks/pre-commit");
    fs::write(&hook, "#!/bin/sh\necho preserved > prior\n").unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    for _ in 0..2 {
        assert!(run(d, &["init"], "").status.success())
    }
    let doc: Value = serde_json::from_slice(&fs::read(config).unwrap()).unwrap();
    let handlers = doc["hooks"]["PreToolUse"].as_array().unwrap();
    assert_eq!(handlers.len(), 2);
    assert_eq!(handlers[0]["hooks"][0]["command"], "echo unrelated");
    let status: Value = serde_json::from_slice(&run(d, &["status"], "").stdout).unwrap();
    assert_eq!(status["daemon"], "stopped");
    for key in ["codex", "claude", "pre-commit", "pre-push"] {
        assert_eq!(status[key], "installed");
    }
    let file = d.join("my file.txt");
    fs::write(
        &file,
        concat!("-----BEGIN ", "PRIVATE KEY-----\nSyntheticCanary"),
    )
    .unwrap();
    assert!(git(d, &["add", "my file.txt"]).status.success());
    fs::write(&file, "ok").unwrap();
    let blocked = git(d, &["commit", "-m", "reject"]);
    assert!(!blocked.status.success());
    assert!(String::from_utf8_lossy(&blocked.stderr).contains("private_key"));
    assert!(!String::from_utf8_lossy(&blocked.stderr).contains("SyntheticCanary"));
    assert!(!d.join("prior").exists());
    assert!(git(d, &["add", "my file.txt"]).status.success());
    assert!(git(d, &["commit", "-m", "accept"]).status.success());
    assert!(d.join("prior").exists());
    fs::write(&file, concat!("-----BEGIN ", "PRIVATE KEY-----")).unwrap();
    git(d, &["add", "my file.txt"]);
    // Simulate imported history which predates hook installation.
    let tree = git(d, &["write-tree"]);
    let tree = String::from_utf8(tree.stdout).unwrap();
    let commit = git(
        d,
        &["commit-tree", tree.trim(), "-p", "HEAD", "-m", "import"],
    );
    let oid = String::from_utf8(commit.stdout).unwrap();
    let input = format!(
        "refs/heads/main {} refs/heads/main {}\n",
        oid.trim(),
        "0".repeat(40)
    );
    assert_eq!(run(d, &["git", "push"], &input).status.code(), Some(1));
}

#[test]
fn unavailable_worker_and_invalid_input_stop() {
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    let config = d.join(".config/ai-privacy-guard");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("config.toml"),
        "worker='/missing/fake-executable'",
    )
    .unwrap();
    assert_eq!(run(d, &["scan"], "SyntheticCanary").status.code(), Some(2));
    for input in [
        "{",
        "{}",
        r#"{"hook_event_name":"UserPromptSubmit","prompt":"SyntheticCanary"}"#,
    ] {
        let result = run(d, &["hook", "codex", "UserPromptSubmit"], input);
        assert_eq!(
            serde_json::from_slice::<Value>(&result.stdout).unwrap()["decision"],
            "block"
        );
    }
}

#[test]
fn symlink_refused() {
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    std::os::unix::fs::symlink(d, d.join(".claude")).unwrap();
    assert!(!run(d, &["init", "claude"], "").status.success());
    assert!(!d.join("settings.local.json").exists());
}

#[test]
fn chain_push_without_consuming_the_previous_hooks_input() {
    use std::{fs, os::unix::fs::PermissionsExt};
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    assert!(git(d, &["init", "-q"]).status.success());
    let path = d.join(".git/hooks/pre-push");
    fs::write(&path,"#!/bin/sh\nset -eu\ntest \"$1\" = origin && test \"$2\" = dest || exit 4\ncat > received\nexit 23\n").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    for _ in 0..2 {
        assert!(run(d, &["init", "git"], "").status.success())
    }
    let invoke = |input: &str| {
        let mut c = Command::new(&path)
            .current_dir(d)
            .env("HOME", d)
            .args(["origin", "dest"])
            .stdin(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        c.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
        c.wait().unwrap().code()
    };
    assert_ne!(invoke("broken\n"), Some(0));
    assert!(!d.join("received").exists());
    for data in [
        "".to_owned(),
        format!(
            "(delete) {} refs/heads/x {}\n",
            "0".repeat(40),
            "1".repeat(40)
        )
        .repeat(2),
    ] {
        assert_eq!(invoke(&data), Some(23));
        assert_eq!(fs::read_to_string(d.join("received")).unwrap(), data);
    }
}
#[test]
fn git_worker_is_scoped() {
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    let config = d.join(".config/ai-privacy-guard");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(config.join("config.toml"), "git_worker='/missing/worker'").unwrap();
    assert!(run(d, &["scan"], "plain").status.success());
    assert!(git(d, &["init", "-q"]).status.success());
    std::fs::write(d.join("sample"), "plain").unwrap();
    assert!(git(d, &["add", "sample"]).status.success());
    assert_eq!(run(d, &["git", "staged"], "").status.code(), Some(2));
}

#[test]
fn separate_rules_from_classifier_predictions() {
    use std::{fs, os::unix::fs::PermissionsExt};
    let d = tempfile::tempdir().unwrap();
    let dir = d.path();
    let input = "token=example";
    let args = ["scan", "--detector", "model"];
    assert_eq!(run(dir, &args, input).status.code(), Some(2));
    fs::create_dir_all(dir.join(".local/bin")).unwrap();
    let path = dir.join(".local/bin/privacy-filter");
    for (source, code) in [("rule", 0), ("model", 1), ("unknown", 2)] {
        let reply = json!({"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000","items":[{"status":"complete","id":"1","findings":[{"category":"SECRET","rule_id":"test","source":source,"start":6,"end":13}]}]});
        fs::write(
            &path,
            format!("#!/bin/sh\ncat >/dev/null\nprintf '%s' '{reply}'\n"),
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(run(dir, &args, input).status.code(), Some(code));
        assert_eq!(
            run(dir, &["scan", "--detector", "rules"], input)
                .status
                .code(),
            Some(1)
        );
    }
}
