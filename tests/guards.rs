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
    assert!(run(d, &["mode", "notify"], "").status.success());
    assert_eq!(invoke("broken\n"), Some(23));
    assert_eq!(fs::read_to_string(d.join("received")).unwrap(), "broken\n");
    assert!(run(d, &["mode", "block"], "").status.success());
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

fn checked(dir: &Path, args: &[&str]) -> String {
    let output = git(dir, args);
    assert!(output.status.success(), "git {}", args[0]);
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

fn snapshot(dir: &Path, body: &str) -> String {
    std::fs::write(dir.join("notes"), body).unwrap();
    checked(dir, &["add", "notes"]);
    checked(dir, &["commit", "-qm", "snapshot"]);
    checked(dir, &["rev-parse", "HEAD"])
}

#[test]
fn git_inspects_only_new_lines_and_tracks_line_numbers() {
    let repo = tempfile::tempdir().unwrap();
    let dir = repo.path();
    checked(dir, &["init", "-q"]);
    let old = concat!("-----BEGIN ", "PRIVATE KEY-----\nold\nend\n");
    snapshot(dir, old);
    let staged = || run(dir, &["git", "staged"], "");
    let change = |text| {
        std::fs::write(dir.join("notes"), text).unwrap();
        checked(dir, &["add", "notes"]);
        staged()
    };
    assert!(change(old.replace("old", "ordinary")).status.success());
    assert!(change(old.replace("old\n", "")).status.success());
    let result = change(old.replace("old", concat!("+++ -----BEGIN ", "PRIVATE KEY-----")));
    assert_eq!(result.status.code(), Some(1));
    let err = String::from_utf8(result.stderr).unwrap();
    assert!(err.contains("line 2") && !err.contains("line 1"));
    assert!(change(old.to_owned()).status.success());
    checked(dir, &["mv", "notes", "new name"]);
    assert!(staged().status.success());
    checked(dir, &["mv", "new name", ".env"]);
    assert_eq!(staged().status.code(), Some(1));
}

#[test]
fn push_scans_introduced_lines_even_when_later_removed() {
    let repo = tempfile::tempdir().unwrap();
    let dir = repo.path();
    checked(dir, &["init", "-q"]);
    let old = concat!("-----BEGIN ", "PRIVATE KEY-----\n");
    let base = snapshot(dir, old);
    let clean = snapshot(dir, &format!("{old}ordinary\n"));
    let push = |tip: &str, remote: &str| {
        let line = format!("refs/heads/topic {tip} refs/heads/topic {remote}\n");
        run(dir, &["git", "push"], &line)
    };
    assert!(push(&clean, &base).status.success());
    snapshot(dir, &format!("{old}ordinary\n{old}"));
    let final_tip = snapshot(dir, &format!("{old}ordinary\n"));
    assert_eq!(push(&final_tip, &clean).status.code(), Some(1));
    checked(dir, &["remote", "add", "origin", "/test/unused"]);
    checked(dir, &["update-ref", "refs/remotes/origin/main", &base]);
    assert!(run(dir, &["init", "git"], "").status.success());
    let mut child = Command::new(dir.join(".git/hooks/pre-push"))
        .args(["origin", "unused"])
        .env("HOME", dir)
        .current_dir(dir)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    writeln!(
        child.stdin.take().unwrap(),
        "refs/heads/topic {clean} refs/heads/topic {}",
        "0".repeat(40)
    )
    .unwrap();
    assert!(child.wait().unwrap().success());
}

#[test]
fn git_policy_applies_only_to_weak_signals_and_only_in_the_named_project() {
    use std::{fs, os::unix::fs::PermissionsExt};
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    checked(d, &["init", "-q"]);
    let conf = d.join(".config/ai-privacy-guard");
    fs::create_dir_all(&conf).unwrap();
    let worker = d.join("worker");
    let policy = |section: &str| {
        fs::write(
            conf.join("config.toml"),
            format!(
                "git_worker='{}'\n[git]\nweak='block'\n[git.projects.'{}']\nweak='report'\n",
                worker.display(),
                section
            ),
        )
        .unwrap();
    };
    let inspect = |source: &str, rule: &str| {
        let reply = json!({"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000","items":[{"status":"complete","id":"1","findings":[{"category":"TOKEN","rule_id":rule,"source":source,"start":0,"end":4}]}]});
        fs::write(
            &worker,
            format!("#!/bin/sh\ncat >/dev/null\nprintf '%s' '{reply}'\n"),
        )
        .unwrap();
        fs::set_permissions(&worker, fs::Permissions::from_mode(0o700)).unwrap();
        run(d, &["git", "staged"], "")
    };
    fs::write(d.join("notes"), "ordinary").unwrap();
    checked(d, &["add", "notes"]);
    policy("/elsewhere");
    assert_eq!(inspect("rule", "entropy").status.code(), Some(1));
    policy(d.canonicalize().unwrap().to_str().unwrap());
    let advisory = inspect("rule", "entropy");
    assert!(advisory.status.success());
    assert!(String::from_utf8_lossy(&advisory.stderr).contains("report"));
    fs::write(d.join("notes"), concat!("-----BEGIN ", "PRIVATE KEY-----")).unwrap();
    checked(d, &["add", "notes"]);
    assert_eq!(inspect("rule", "entropy").status.code(), Some(1));
}

#[test]
fn merge_skips_inherited_lines_but_checks_conflict_resolution() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    checked(d, &["init", "-q"]);
    let key = concat!("-----BEGIN ", "PRIVATE KEY-----\n");
    let left = snapshot(d, &format!("{key}common\n"));
    let right = snapshot(d, "common\nright\n");
    checked(d, &["checkout", "-q", "--detach", &left]);
    std::fs::write(d.join(".git/MERGE_HEAD"), format!("{right}\n")).unwrap();
    let inspect = |suffix: &str| {
        std::fs::write(d.join("notes"), format!("{key}common\nright\n{suffix}")).unwrap();
        checked(d, &["add", "notes"]);
        run(d, &["git", "staged"], "")
    };
    assert!(inspect("resolved\n").status.success());
    assert_eq!(inspect(key).status.code(), Some(1));
}

#[test]
fn git_worker_and_gitleaks_never_receive_unchanged_or_removed_lines() {
    use std::{fs, os::unix::fs::PermissionsExt};
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    checked(d, &["init", "-q"]);
    snapshot(d, "unchanged\nremoved\nunchanged\n");
    let config = d.join(".config/ai-privacy-guard");
    fs::create_dir_all(&config).unwrap();
    let tool = d.join("detector");
    fs::write(
        config.join("config.toml"),
        format!("git_worker='{0}'\ngitleaks='{0}'\n", tool.display()),
    )
    .unwrap();
    fs::write(&tool, r#"#!/bin/sh
set -eu
text=$(cat)
case "$text" in *unchanged*|*removed*) exit 7 ;; *added*) ;; *) exit 8 ;; esac
if [ "$#" = 0 ]; then
  touch "$HOME/model-ran"
  echo '{"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000","items":[{"status":"complete","id":"1","findings":[]}]}'
else
  touch "$HOME/gitleaks-ran"
fi
"#).unwrap();
    fs::set_permissions(&tool, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(d.join("notes"), "unchanged\nadded\nunchanged\n").unwrap();
    checked(d, &["add", "notes"]);
    assert!(run(d, &["git", "staged"], "").status.success());
    assert!(d.join("model-ran").exists() && d.join("gitleaks-ran").exists());
}

#[test]
fn upgrades_previous_push_hook_in_place() {
    use std::{fs, os::unix::fs::PermissionsExt};
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    checked(d, &["init", "-q"]);
    let hook = d.join(".git/hooks/pre-push");
    let bin = env!("CARGO_BIN_EXE_privacy-guard");
    let legacy = format!("#!/bin/sh\n# AI Privacy Guard v1\n'{bin}' git push || exit $?\n");
    fs::write(&hook, &legacy).unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).unwrap();
    let status = run(d, &["status"], "");
    assert!(status.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&status.stdout).unwrap()["pre-push"],
        "outdated"
    );
    assert_eq!(fs::read_to_string(&hook).unwrap(), legacy);
    for _ in 0..2 {
        assert!(run(d, &["init", "git"], "").status.success());
    }
    let body = fs::read_to_string(&hook).unwrap();
    assert_eq!(body.matches("APG_PUSH_REMOTE=").count(), 1);
    assert_eq!(body.matches("git push").count(), 1);
}

#[test]
fn shared_policy_uses_staged_contents_and_local_exact_trust() {
    let repo = tempfile::tempdir().unwrap();
    let dir = repo.path();
    checked(dir, &["init", "-q"]);
    let file = dir.join(".ai-privacy-guard.toml");
    let policy = |args: &[&str]| {
        let out = run(dir, &[&["git", "policy"][..], args].concat(), "");
        assert!(out.status.success());
        serde_json::from_slice::<Value>(&out.stdout).unwrap()
    };
    let stage = |text| {
        std::fs::write(&file, text).unwrap();
        checked(dir, &["add", ".ai-privacy-guard.toml"]);
    };
    std::fs::write(&file, "[git]\nweak='block'\n").unwrap();
    assert_eq!(policy(&[])["effective"], "review");
    stage("[git]\nweak='block'\n");
    std::fs::write(&file, "[git]\nweak='report'\n").unwrap();
    assert_eq!(policy(&[])["effective"], "block");
    checked(dir, &["add", ".ai-privacy-guard.toml"]);
    let info = policy(&[]);
    assert_eq!(info["personal"], "review");
    assert_eq!(info["shared"], "report");
    assert_eq!(info["effective"], "review");
    let blob = info["blob"].as_str().unwrap();
    assert_eq!(policy(&["--trust", blob])["effective"], "report");
    assert_eq!(policy(&[])["trusted"], true);
    stage("# edited\n[git]\nweak='report'\n");
    assert!(
        !run(dir, &["git", "policy", "--trust", blob], "")
            .status
            .success()
    );
    assert_eq!(policy(&[])["effective"], "review");
    stage("[git]\nweak='report'\n");
    assert_eq!(policy(&["--revoke"])["effective"], "review");
    assert_eq!(policy(&[])["trusted"], false);
}

#[test]
fn shared_policy_is_strictly_data_only() {
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    checked(d, &["init", "-q"]);
    let path = d.join(".ai-privacy-guard.toml");
    for invalid in [
        "worker='SyntheticCanary'\n[git]\nweak='report'\n",
        "[worker]\ncontainer='demo'\n",
        "[model]\ndecoder='viterbi'\nsensitivity='precise'\n",
        "[git]\nweak='off'\n",
        "[git]\nweak='report'\n[git.projects.dir]\nweak='block'\n",
        &format!("[git]\nweak='report'\n#{}", "x".repeat(16384)),
    ] {
        std::fs::write(&path, invalid).unwrap();
        checked(d, &["add", ".ai-privacy-guard.toml"]);
        assert_eq!(run(d, &["git", "staged"], "").status.code(), Some(2));
    }
    std::fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink("missing-file", &path).unwrap();
    checked(d, &["add", ".ai-privacy-guard.toml"]);
    assert_eq!(run(d, &["git", "staged"], "").status.code(), Some(2));
}

#[test]
fn push_uses_each_commits_policy_not_the_index() {
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    checked(d, &["init", "-q"]);
    let base = snapshot(d, "ordinary");
    std::fs::write(d.join(".ai-privacy-guard.toml"), "invalid").unwrap();
    checked(d, &["add", ".ai-privacy-guard.toml"]);
    let bad = snapshot(d, "next");
    checked(d, &["rm", "-q", ".ai-privacy-guard.toml"]);
    let tip = snapshot(d, "last");
    let input = format!("refs/heads/topic {tip} refs/heads/topic {base}\n");
    assert_eq!(run(d, &["git", "push"], &input).status.code(), Some(2));
    let input = format!("refs/heads/topic {tip} refs/heads/topic {bad}\n");
    assert!(run(d, &["git", "push"], &input).status.success());
}

#[test]
fn fallback_presets_apply_only_without_an_active_list() {
    use std::fs;
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    let scan = |s: &str| run(d, &["scan", "--detector", "rules"], s).status.code();
    let mode = "token=drwxr-xr-x@";
    let path = "token=/tmp/demo";
    let hash = format!("token={}", "ab12".repeat(10));
    assert_eq!(scan(&hash), Some(0));
    assert_eq!(scan(&format!("token='{}'", "cd34".repeat(16))), Some(0));
    assert_eq!(scan(mode), Some(0));
    assert_eq!(scan("token='os.getenv(\"DEMO\")'"), Some(0));
    assert_eq!(scan("token='${{ secrets.DEMO }}'"), Some(0));
    assert_eq!(scan("token=refs/heads/demo"), Some(0));
    assert_eq!(scan(&format!("token=sha256:{}", "a".repeat(64))), Some(0));
    for input in [
        path,
        "token=CHANGE_ME",
        "token=abcdef1",
        "token='   '",
        "token=00000000-0000-4000-8000-000000000001",
        &format!("token={}", "abC1".repeat(10)),
        &format!("token={}", "a".repeat(41)),
        &format!("Bearer {}", "a".repeat(40)),
        "token=drwxr-xr-x@\npassword=SyntheticCanary",
    ] {
        assert_eq!(scan(input), Some(1));
    }

    checked(d, &["init", "-q"]);
    let policy = |args: &[&str]| {
        let out = run(d, &[&["git", "policy"][..], args].concat(), "");
        assert!(out.status.success());
        serde_json::from_slice::<Value>(&out.stdout).unwrap()
    };
    let config = d.join(".config/ai-privacy-guard");
    fs::create_dir_all(&config).unwrap();
    let personal = config.join("config.toml");
    fs::write(&personal, "[ignore]\nregex=['demo-[0-9]+']").unwrap();
    assert_eq!(scan(mode), Some(0));
    assert_eq!(scan("token=demo-12"), Some(0));
    let shared = ".ai-privacy-guard.toml";
    fs::write(d.join(shared), "[ignore]\npresets=[]").unwrap();
    checked(d, &["add", shared]);
    let untrusted = policy(&[]);
    assert_eq!(untrusted["pending_tuning"], true);
    assert_eq!(untrusted["profiles"]["ignore_count"], 11);
    assert_eq!(
        untrusted["profiles"]["default_presets"]
            .as_array()
            .unwrap()
            .len(),
        10
    );
    assert_eq!(scan(mode), Some(0));
    let trusted = policy(&["--trust", untrusted["blob"].as_str().unwrap()]);
    assert_eq!(trusted["profiles"]["default_presets"], json!([]));
    assert_eq!(trusted["profiles"]["ignore_count"], 1);
    assert_eq!(scan(&hash), Some(1));
    assert_eq!(scan(mode), Some(1));
    assert_eq!(scan("token=demo-12"), Some(0));

    fs::write(&personal, "[ignore]\npresets=['simple_file_path']").unwrap();
    assert_eq!(scan(path), Some(0));
    assert_eq!(scan(mode), Some(1));
    policy(&["--revoke"]);
    fs::write(&personal, "[ignore]\npresets=[]").unwrap();
    assert_eq!(scan(mode), Some(1));
    assert_eq!(scan(path), Some(1));
}

#[test]
fn ignore_rules_are_bounded_exact_and_trusted() {
    use std::fs;
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    checked(d, &["init", "-q"]);
    let conf = d.join(".config/ai-privacy-guard");
    fs::create_dir_all(&conf).unwrap();
    let personal = conf.join("config.toml");
    fs::write(&personal, "[ignore]\nregex=['demo-[0-9]+']\n").unwrap();
    let scan = |s: &str| run(d, &["scan", "--detector", "rules"], s).status.code();
    assert_eq!(scan("🔑 token='demo-42'"), Some(0));
    assert_eq!(scan("token=demo-42x"), Some(1));
    let uuid = "00000000-0000-4000-8000-000000000001";
    let input = format!("token={uuid}");
    let file = d.join(".ai-privacy-guard.toml");
    fs::write(&file, "[ignore]\npresets=['uuid']\n").unwrap();
    checked(d, &["add", ".ai-privacy-guard.toml"]);
    assert_eq!(scan(&input), Some(1));
    let blob = checked(d, &["rev-parse", ":.ai-privacy-guard.toml"]);
    assert!(
        run(d, &["git", "policy", "--trust", blob.trim()], "")
            .status
            .success()
    );
    assert_eq!(scan(&input), Some(0));
    assert_eq!(scan("token=drwxr-xr-x@"), Some(1));
    assert_eq!(scan("token=demo-1"), Some(0));
    let event = json!({"hook_event_name":"UserPromptSubmit","prompt":input});
    let hook = run(
        d,
        &["hook", "codex", "UserPromptSubmit"],
        &event.to_string(),
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&hook.stdout).unwrap(),
        json!({})
    );
    assert_eq!(scan("token=demo-1\npassword=SyntheticCanary"), Some(1));
    assert_eq!(scan("https://example.invalid/?password=demo-1"), Some(1));
    assert_eq!(scan(&format!("Bearer {uuid}")), Some(1));
    fs::write(&file, "[ignore]\npresets=['uuid']\n# edit").unwrap();
    assert_eq!(scan(&input), Some(0));
    checked(d, &["add", ".ai-privacy-guard.toml"]);
    assert_eq!(scan(&input), Some(1));
    for bad in [
        "[ignore]\nregex=['SyntheticCanary(']",
        "[ignore]\nregex=['.*']",
        &format!("[ignore]\nregex=['{}']", "a".repeat(257)),
        &format!("[ignore]\npresets=[{}]", "'uuid',".repeat(33)),
        "[ignore]\npresets=['unknown']",
        "[profiles]\nmodel='off'",
        "[profiles]\ngitleaks='off'",
    ] {
        fs::write(&personal, bad).unwrap();
        assert_eq!(scan("ok"), Some(2));
    }
}

#[test]
fn profiles_follow_trust_and_gitleaks_cannot_be_ignored() {
    use std::{fs, os::unix::fs::PermissionsExt};
    let repo = tempfile::tempdir().unwrap();
    let d = repo.path();
    checked(d, &["init", "-q"]);
    let detector = d.join("detector");
    let script = r#"#!/bin/sh
cat >/dev/null
case "$*" in
  "stdin --no-banner --redact --exit-code 42 --ignore-gitleaks-allow --max-decode-depth 10") exit 42 ;;
  "stdin --no-banner --redact --exit-code 42 --ignore-gitleaks-allow") exit 0 ;;
  *) exit 5 ;;
esac
"#;
    fs::write(&detector, script).unwrap();
    fs::set_permissions(&detector, fs::Permissions::from_mode(0o700)).unwrap();
    let conf = d.join(".config/ai-privacy-guard");
    fs::create_dir_all(&conf).unwrap();
    let config = format!(
        "gitleaks='{}'\n[profiles]\nmodel='strict'\ngitleaks='strict'\n[ignore]\nregex=['(?s).+']\n",
        detector.display()
    );
    fs::write(conf.join("config.toml"), config).unwrap();
    fs::write(
        d.join(".ai-privacy-guard.toml"),
        "[profiles]\ngitleaks='deep'\n",
    )
    .unwrap();
    checked(d, &["add", ".ai-privacy-guard.toml"]);
    let policy = |args: &[&str]| -> Value {
        let out = run(d, &[&["git", "policy"][..], args].concat(), "");
        serde_json::from_slice(&out.stdout).unwrap()
    };
    let before = policy(&[]);
    assert_eq!(before["profiles"]["gitleaks"], "strict");
    assert_eq!(before["pending_tuning"], true);
    assert_eq!(run(d, &["git", "staged"], "").status.code(), Some(0));
    let after = policy(&["--trust", before["blob"].as_str().unwrap()]);
    assert_eq!(after["profiles"]["model"], "strict");
    assert_eq!(after["profiles"]["gitleaks"], "deep");
    assert_eq!(run(d, &["git", "staged"], "").status.code(), Some(1));
    policy(&["--revoke"]);
    assert_eq!(run(d, &["git", "staged"], "").status.code(), Some(0));
}

#[test]
fn format_presets_are_specific_and_case_sensitive() {
    use std::fs;
    let home = tempfile::tempdir().unwrap();
    let d = home.path();
    let config = d.join(".config/ai-privacy-guard");
    fs::create_dir_all(&config).unwrap();
    fs::write(
        config.join("config.toml"),
        r#"[ignore]
presets = ["git_hash", "git_short_hash", "git_ref", "checksum", "env_ref_extended", "unix_permissions",
           "ci_ref", "template_ref", "placeholder", "docker_digest", "ulid", "invisible_chars"]
"#,
    )
    .unwrap();
    let scan = |value: &str| run(d, &["scan"], &format!("token='{value}'")).status.code();
    for value in [
        &"ab34".repeat(10),
        &"ab34".repeat(16),
        "refs/heads/feature/example",
        "drwxr-xr-x@",
        "drwxr-xr-x",
        "-rw-r--r--",
        "lrwxrwxrwx@",
        "-rwsr-Sr--",
        "drwxrwxrwt",
        "drwxrwxr-T",
        " \t\u{a0}\u{200b}\u{feff}",
        "os.getenv(\"DEMO\")",
        "os.environ[\"DEMO\"]",
        "System.getenv(\"DEMO\")",
        "${{ secrets.DEMO }}",
        "${{ vars.DEMO }}",
        "{{ .Values.example }}",
        "<YOUR_TOKEN>",
        "YOUR_SERVICE_TOKEN",
        "<YOUR_ACCESS_TOKEN>",
        "REPLACE_DATABASE_PASSWORD",
        "<REPLACE_CLIENT_SECRET>",
        "CHANGE_ME",
        "REPLACE_WITH_PASSWORD",
        &format!("sha256:{}", "a".repeat(64)),
        &"0".repeat(26),
    ] {
        assert_eq!(scan(value), Some(0));
    }
    for value in [
        &"ab3A".repeat(10),
        &"ABCD".repeat(16),
        "34Ea23BA",
        "34ea23ba",
        "refs/heads/",
        "rwxr-xr-x",
        "qrwxr-xr-x",
        "drwxr-xr-x@@",
        "drwxr-xr-x@extra",
        "dwrxr-xr-x",
        "drwtr-xr-x",
        "drwxr-xr-s",
        " \u{200b}!\u{feff} ",
        "\u{200b}🔑\u{fe0f}",
        "os.getenv(\"DEMO\", \"fallback\")",
        "${{ secrets.DEMO || other }}",
        "{{ a + b }}",
        "CHANGE_ME_extra",
        "YOUR_",
        "YOUR__TOKEN",
        "REPLACE_KEY_",
        "YOUR_key",
        "YOUR_KEY2",
        "<YOUR_TOKEN",
        "REPLACE_TOKEN>",
        "<REPLACE_TOKEN> extra",
        "sha256:abcd",
        &"Z".repeat(26),
    ] {
        assert_eq!(scan(value), Some(1));
    }
}

#[test]
fn placeholder_filter_keeps_independent_detections() {
    let home = tempfile::tempdir().unwrap();
    let d = home.path();
    let placeholder = "YOUR_SERVICE_TOKEN";
    let scan = |prefix: &str| {
        run(
            d,
            &["scan", "--detector", "rules"],
            &format!("{prefix}{placeholder}"),
        )
        .status
        .code()
    };
    assert_eq!(scan("token="), Some(1));
    let config = d.join(".config/ai-privacy-guard");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("config.toml"),
        "[ignore]\npresets=['placeholder']",
    )
    .unwrap();
    assert_eq!(scan("token="), Some(0));
    assert_eq!(scan("Bearer "), Some(1));
    assert_eq!(scan("https://example.test/?api_key="), Some(1));
}

#[test]
fn file_path_is_an_opt_in_whole_value_exception() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path();
    let config = dir.join(".config/ai-privacy-guard");
    let scan = |value: &str| {
        run(dir, &["scan"], &format!("token='{value}'"))
            .status
            .code()
    };
    let path = "/private/tmp/SyntheticCanary";
    assert_eq!(scan(path), Some(1));
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("config.toml"),
        "[ignore]\npresets=['file_path']\n",
    )
    .unwrap();
    for path in [
        "/private/tmp/",
        path,
        "/tmp/demo.txt",
        "/var/tmp/demo",
        "/private/var/folders/ab/demo",
        "/Users/demo/",
        "/users/demo/src/test.rs",
        "/home/пример/.config/demo",
        "~/.cache/demo",
        "/root/demo",
        "/opt/bin/demo",
        "/usr/local/bin/demo",
        "/etc/hosts",
    ] {
        assert_eq!(scan(path), Some(0));
    }
    for value in [
        "/Users//demo",
        "/home/",
        "/Users/name with spaces/demo",
        "/tmp/../demo",
        "prefix/tmp/demo",
        "https://example.test/tmp/demo",
        "/tmp/demo?key=value",
        "/tmp/demo#fragment",
        "/tmpx/demo",
        "/unknown/demo",
        "/tmp/demo extra",
    ] {
        assert_eq!(scan(value), Some(1));
    }
    let out = run(dir, &["scan"], &format!("token={path}\nBearer {path}"));
    assert_eq!(out.status.code(), Some(1));
    let body: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(body["decision"], "block");
    assert_eq!(body["findings"].as_array().unwrap().len(), 1);
}

#[test]
fn file_path_modes_ignore_only_the_matching_finding() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path();
    let config = dir.join(".config/ai-privacy-guard");
    std::fs::create_dir_all(&config).unwrap();
    let scan = |text: &str| run(dir, &["scan"], text).status.code();
    for preset in ["file_path", "simple_file_path", "full_file_path"] {
        std::fs::write(
            config.join("config.toml"),
            format!("[ignore]\npresets=['{preset}']\n"),
        )
        .unwrap();
        // The unquoted assignment rule reports only the first word.
        assert_eq!(scan("token=/private/tmp/two path/some extra"), Some(0));
        let input = "token=/tmp/demo password=SyntheticCanary";
        let out = run(dir, &["scan"], input);
        assert_eq!(out.status.code(), Some(1));
        let report: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(report["findings"].as_array().unwrap().len(), 1);
        assert_eq!(
            report["findings"][0]["start"],
            input.find("SyntheticCanary").unwrap()
        );
        assert_eq!(
            scan("token='/private/tmp/two path/some SyntheticCanary'"),
            Some(1)
        );
        assert_eq!(scan("token=/private/tmp/two\n"), Some(0));
        assert_eq!(scan("token='ref=/Users/demo/.cache/references;'"), Some(0));
        assert_eq!(
            scan("token='-f /private/tmp/demo.Ab12Cd34/archive.tgz'"),
            Some(0)
        );
        assert_eq!(scan("token='-x /tmp/demo'"), Some(0));
        assert_eq!(scan("token='--full=/tmp/demo'"), Some(0));
        assert_eq!(scan("token='--full /tmp/demo SyntheticCanary'"), Some(1));
        assert_eq!(
            scan("token='--full=/tmp/demo' password=SyntheticCanary"),
            Some(1)
        );
        assert_eq!(
            scan("token='ref=/Users/demo/.cache/references; SyntheticCanary'"),
            Some(1)
        );
        let extended = if preset == "full_file_path" {
            Some(0)
        } else {
            Some(1)
        };
        assert_eq!(scan("token='/private/tmp/two path/some'"), extended);
        assert_eq!(scan("token='--full ./src/main.rs'"), extended);
        assert_eq!(scan(r"token=C:\Users\demo\file.txt"), extended);
        assert_eq!(scan("token=./src/main.rs"), extended);
        assert_eq!(
            scan("token='./two path/some' password=SyntheticCanary"),
            Some(1)
        );
    }
}

#[test]
fn explicit_authentication_values_are_covered_without_a_worker() {
    let dir = tempfile::tempdir().unwrap();
    for (prefix, value, suffix) in [
        ("🔑 Пароль от Wi-Fi у нас ", "DemoPass42", ""),
        ("Ключ для входа — ", "demo6789", ""),
        ("Пароль от архива: «", "два слова 52", "»"),
        ("Парольная фраза — ", "три слова здесь", "\nПодробнее"),
        ("Use “", "alpha beta 42", "” as the password."),
        ("Use ", "demo-4567", " as the signing secret"),
        ("Service key:\n```\n", "demo-token", "\n```"),
        ("Код подтверждения: ", "491 002", "."),
        ("", "490002", " — ваш одноразовый код"),
        ("Your verification code is ", "7491", "."),
        ("", "654 987", " is your sign-in code"),
        ("Set-Cookie: sid=", "DemoValue", "; HttpOnly"),
        ("Cookie: lang=fr; session_id=", "DemoValue", "; theme=dark"),
        ("curl -u demo:", "DemoValue", " https://service.invalid/"),
        ("tool --api-key ", "DemoValue", " sync"),
        ("WIFI:T:WPA;S:Guest;P:", "DemoValue", ";;"),
        ("redis://:", "DemoValue", "@cache.invalid/"),
    ] {
        let out = run(
            dir.path(),
            &["scan", "--detector", "rules"],
            &format!("{prefix}{value}{suffix}"),
        );
        let response: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(out.status.code(), Some(1));
        assert!(
            response["findings"]
                .as_array()
                .unwrap()
                .iter()
                .any(|h| h["start"] == prefix.len() && h["end"] == prefix.len() + value.len())
        );
        assert_eq!(
            response["decision"],
            if prefix == "redis://:" {
                "block"
            } else {
                "review"
            }
        );
    }
    for text in [
        "Как изменить пароль от WiFi на устройстве?",
        "HTTP status code: 404",
        "Код ошибки 12345",
        "Cookie: theme=dark",
        "curl -u demo:$PASS https://service.invalid",
        "tool --api-key ${EXAMPLE}",
        "Please use a password manager",
        "Update the service key tomorrow",
    ] {
        assert!(
            run(dir.path(), &["scan", "--detector", "rules"], text)
                .status
                .success()
        );
    }
}

#[test]
fn bilingual_disclosures_and_technical_lookalikes() {
    let dir = tempfile::tempdir().unwrap();
    let check = |text: &str| {
        let out = run(dir.path(), &["scan", "--detector", "rules"], text);
        assert!(matches!(out.status.code(), Some(0 | 1)));
        serde_json::from_slice::<Value>(&out.stdout).unwrap()
    };
    for (i, (left, value, right)) in [
        ("Резервная парольная фраза теперь «", "мак и ясень", "»."),
        ("I chose '", "green cloud", "' as my master password"),
        ("The vault passphrase is\n", "soft blue night", "\nThanks"),
        ("Новый токен доступа теперь ", "DemoA4z7Bg", "."),
        (
            "Для синхронизации выдали ",
            "Af2g3h89",
            " в качестве ключа API",
        ),
        ("Login code sent by SMS: ", "231487", "."),
        ("Ваш код из СМС для авторизации — ", "4438", ""),
        ("", "135740", " is your one-time password"),
        ("Код с обратной стороны карты ", "731", "."),
        ("PIN-код для входа: ", "1519", ""),
        ("redis-cli -a ", "CacheExample", " PING"),
        ("docker login -p ", "RegistryExample", " demo.invalid"),
        ("app --access-token ", "ToolExample", " status"),
        (
            "Cookie: lang=fr; theme=dark; auth_session=",
            "DemoValue",
            "; SameSite=Lax",
        ),
        ("curl --cookie 'sid=", "Example", "' https://demo.invalid"),
    ]
    .into_iter()
    .enumerate()
    {
        let result = check(&format!("{left}{value}{right}"));
        assert!(
            result["findings"]
                .as_array()
                .unwrap()
                .iter()
                .any(|h| h["start"].as_u64().unwrap() as usize <= left.len()
                    && h["end"].as_u64().unwrap() as usize >= left.len() + value.len()),
            "case {i}"
        );
    }
    for (i, text) in [
        "The password is required for verification",
        "def use_token(token: str) -> bool:",
        "const secret = await vault.get(name);",
        "enter PIN in 3600 seconds",
        "Код ошибки в приложении 54321",
        "Код страны 1234",
        "Build status code 401",
        "ssh -p 12345 demo.invalid",
        "git add -a file",
        "Поменяй пароль и проверь сборку 20261224",
        "How do I reset my password?",
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(check(text)["decision"], "allow", "benign {i}");
    }
    for value in ["required", "str", "await"] {
        assert_eq!(check(&format!("password={value}"))["decision"], "review");
    }
}

#[test]
fn punctuation_and_context_do_not_truncate_credentials() {
    let dir = tempfile::tempdir().unwrap();
    for (i, (left, value, right)) in [
        ("Добавил ", "Test3.DemoKey12", " в качестве токена."),
        ("Changed the shared key to ", "A5test9", " for the preview"),
        ("Чтобы открыть архив, введите фразу «", "мак поле лес", "»."),
        ("Приложение прислало код ", "812394", "."),
        ("{\"cookies\":{\"sessionid\":\"", "Example", "\"}}"),
        ("Ваш CVV-код: ", "121", "."),
    ]
    .into_iter()
    .enumerate()
    {
        let out = run(dir.path(), &["scan"], &format!("{left}{value}{right}"));
        let response: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert!(
            response["findings"]
                .as_array()
                .unwrap()
                .iter()
                .any(|h| h["start"] == left.len() && h["end"] == left.len() + value.len()),
            "case {i}"
        );
    }
    for text in [
        "Click the password reset button “Continue”",
        "Код ошибки 5041",
        "Cookie: theme=dark",
    ] {
        assert!(run(dir.path(), &["scan"], text).status.success());
    }
}

#[test]
fn references_in_calls_and_authentication_phrases() {
    let dir = tempfile::tempdir().unwrap();
    let check = |text: &str| run(dir.path(), &["scan", "--detector", "rules"], text);
    for text in [
        r#"client.init(api_key=os.getenv("SERVICE_KEY"))"#,
        "ValueError: password is required",
        "Build status code 1045",
        "Код ошибки 504, карта не загружена",
    ] {
        assert_eq!(check(text).status.code(), Some(0));
    }
    for text in [
        r#"api_key=os.getenv("NAME", "fallback")"#,
        r#"api_key=os.getenv("NAME")+suffix"#,
        "пароль=required",
        "На карте сзади есть код, вот он: 724",
        "181 — CVV для тестовой оплаты",
        "Your one-time password for checkout is 342984",
        "код двухфакторной аутентификации: 529204",
        "234879 from the authenticator app",
        "Временный API-ключ для карт — `AB93ExamplE`",
        "Кодовая фраза от старой копии — «проба проверки»",
        "I used `many short words` as my password",
    ] {
        assert_eq!(check(text).status.code(), Some(1));
    }
}

#[test]
fn additional_provider_formats_need_a_body() {
    let dir = tempfile::tempdir().unwrap();
    for (prefix, size) in [("npm_", 36), ("glpat-", 20), ("AIza", 35)] {
        let scan = |value| run(dir.path(), &["scan"], value);
        assert_eq!(scan(prefix).status.code(), Some(0));
        assert_eq!(
            scan(&format!("{prefix}{}", "x".repeat(size))).status.code(),
            Some(1)
        );
    }
}

#[test]
fn interchange_and_natural_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let check = |text: &str| run(dir.path(), &["scan", "--detector", "rules"], text);
    for (i, (left, value, right)) in [
        ("Пароль к сервису = ", "музыка8192", "."),
        ("Используй ", "Brief.5demo", " как пароль"),
        ("", "Fox!56798", " is my new password"),
        ("Password for the admin panel: ", "Tea.19box", ""),
        ("Пароль на документ: «", "берег моря", "»"),
        ("Unlock phrase for the disk is “", "seed leaf tree", "”"),
        ("", "983-042", " is my verification code"),
        ("Recovery code for login: ", "92834172", ""),
        ("<password>", "City8bridge", "</password>"),
        ("Title,Username,Password\nDemo,test,\"", "City8bridge", "\""),
        ("mysql -uroot -p", "Try67Demo", " database"),
        ("http GET https://demo.invalid -a user:", "Test!123", ""),
        (r#"{"name":"sessionid","value":""#, "Synthetic123", r#""}"#),
        (
            "Authorization: Token ",
            "1234567890123456789012345678901234567890",
            "",
        ),
        (r#"h.Set("X-Api-Key", ""#, "Sample5key", r#"")"#),
    ]
    .into_iter()
    .enumerate()
    {
        let out = check(&format!("{left}{value}{right}"));
        let hits: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert!(
            hits["findings"]
                .as_array()
                .unwrap()
                .iter()
                .any(|h| h["start"].as_u64().unwrap() <= left.len() as u64
                    && h["end"].as_u64().unwrap() >= (left.len() + value.len()) as u64),
            "positive {i}"
        );
    }
    for (i, text) in [
        "password = vault.read(\"dev/credential\")",
        "function auth(password: string): void {}",
        "password=$env:EXAMPLE",
        "password=${KEY:?missing}",
        "password=••••••",
        "password=[hidden]",
        "Title,Username,Password\n",
        "ssh -p22334 host",
        "Нужен пароль для сервиса 2024 года?",
        "Какие требования к паролю для Wi-Fi?",
        "Status code: 443-421",
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(check(text).status.code(), Some(0), "negative {i}");
    }
    for text in [
        "password=${KEY:-fallback}",
        "password=$env:KEY+fragment",
        "password=[hidden]extra",
        "password=vault.read(\"demo\") + secret",
        "password = 'demo example'",
    ] {
        let out = check(text);
        assert_eq!(out.status.code(), Some(1));
        let body: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(body["findings"].as_array().unwrap().len(), 1);
    }
}

#[test]
fn export_columns_and_store_fallbacks() {
    let dir = tempfile::tempdir().unwrap();
    let text = "Username,Password,URL\r\nfirst,Example1,local\r\nsecond,Example2,example";
    let out = run(dir.path(), &["scan"], text);
    let response: Value = serde_json::from_slice(&out.stdout).unwrap();
    let findings = response["findings"].as_array().unwrap();
    assert_eq!(findings.len(), 2);
    for (i, start) in text.match_indices("Example").map(|(i, _)| i).enumerate() {
        assert_eq!(findings[i]["start"], start);
        assert_eq!(findings[i]["end"], start + 8);
    }
    assert_eq!(
        run(
            dir.path(),
            &["scan"],
            "secret = await vault.get(name, 'fallback')"
        )
        .status
        .code(),
        Some(1)
    );
}

#[test]
fn disclosure_context_and_program_expressions() {
    let dir = tempfile::tempdir().unwrap();
    let check = |text: &str| run(dir.path(), &["scan", "--detector", "rules"], text);
    for (i, (left, value, right)) in [
        ("My password for this device remains ", "Task71Demo!", "."),
        ("Пароль от рабочей сети ", "Unknown123!", "."),
        ("Старый пароль пользователя базы «", "гора дом вода", "»"),
        ("This needs a passphrase. Enter “", "lake river sea", "”"),
        ("Recovery phrase: ", "red blue yellow", "\n"),
        ("WPA3 key: ", "mytestwifi", ""),
        ("psk=", "abcd1234", ""),
        ("Login code from the app, ", "653419", ""),
        ("", "423-641", " — код для авторизации"),
        ("Code to sign in on the laptop: ", "234567", ""),
        ("api.setToken('", "exampleToken", "')"),
        ("sshpass -p ", "example", " ssh demo.invalid"),
    ]
    .into_iter()
    .enumerate()
    {
        let response = check(&format!("{left}{value}{right}"));
        let hits: Value = serde_json::from_slice(&response.stdout).unwrap();
        assert!(
            hits["findings"]
                .as_array()
                .unwrap()
                .iter()
                .any(|h| h["start"].as_u64().unwrap() <= left.len() as u64
                    && h["end"].as_u64().unwrap() >= (left.len() + value.len()) as u64),
            "positive {i}"
        );
    }
    for (i, text) in [
        "assert data.token is None",
        "let pwd = await promptPassword();",
        "Reset password on router AC-5678?",
        "Rename the password hint to \"Use 14 characters\"",
        "Поменяй пароль от WiFi на устройстве AB-123456",
        "API key length changed in v2.12.45",
        "Смена пароля на телефоне Galaxy A55",
        "Введите пароль в поле «Значение»",
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(check(text).status.code(), Some(0), "negative {i}");
    }
    for text in [
        "password=None",
        "password = await promptPassword('test')",
        "password=[enter password here]",
    ] {
        assert_eq!(check(text).status.code(), Some(1));
    }
    let conf = dir.path().join(".config/ai-privacy-guard");
    std::fs::create_dir_all(&conf).unwrap();
    std::fs::write(
        conf.join("config.toml"),
        "[ignore]\npresets=['placeholder']",
    )
    .unwrap();
    for text in ["password=[enter password here]", "пароль: [введите пароль]"] {
        assert_eq!(check(text).status.code(), Some(0));
    }
    assert_eq!(
        check("password=[enter password here]suffix").status.code(),
        Some(1)
    );
}

#[test]
fn redact_preserves_unmatched_bytes_and_covers_key_bodies() {
    let dir = tempfile::tempdir().unwrap();
    let input = concat!(
        "🔑 password: \"SyntheticCanary\"\r\n",
        "Bearer ",
        "SyntheticCanary\n",
        "-----BEGIN ",
        "RSA PRIVATE KEY-----\nSyntheticCanary\n-----END RSA PRIVATE KEY-----\r\n",
        "tail"
    );
    let result = run(dir.path(), &["redact"], input);
    assert!(result.status.success());
    assert!(result.stderr.is_empty());
    assert_eq!(
        result.stdout,
        "🔑 password: \"[PASSWORD]\"\r\nBearer [TOKEN]\n[TOKEN]\r\ntail".as_bytes()
    );
    let partial = run(
        dir.path(),
        &["mask"],
        concat!("-----BEGIN ", "PRIVATE KEY-----\nSyntheticCanary"),
    );
    assert_eq!(partial.stdout, b"[TOKEN]");
    let plain = run(dir.path(), &["redact"], "Привет\r\n");
    assert_eq!(plain.stdout, "Привет\r\n".as_bytes());
    for bad in ["a\0b", &"a".repeat(512 * 1024 + 1)] {
        let out = run(dir.path(), &["redact"], bad);
        assert_eq!(out.status.code(), Some(2));
        assert!(out.stdout.is_empty());
    }
}

#[test]
fn redact_combines_one_model_with_rules_and_personal_data() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join(".config/ai-privacy-guard");
    std::fs::create_dir_all(&config).unwrap();
    let worker = Path::new(env!("CARGO_MANIFEST_DIR")).join("examples/local-model/adapter.py");
    std::fs::write(
        config.join("config.toml"),
        format!(
            "[worker]\nprogram='{}'\nmodel='local-demo'\ncase_sensitive=false\n",
            worker.display()
        ),
    )
    .unwrap();
    let result = run(
        dir.path(),
        &["redact"],
        "Я demo_value demo@example.org\nPassword: SyntheticCanary\n",
    );
    assert!(result.status.success());
    assert_eq!(
        result.stdout,
        "Я [SECRET] [EMAIL]\nPassword: [PASSWORD]\n".as_bytes()
    );
    std::fs::write(config.join("config.toml"), "worker='/missing/worker'").unwrap();
    let result = run(dir.path(), &["redact"], "password: SyntheticCanary");
    assert_eq!(result.status.code(), Some(2));
    assert!(result.stdout.is_empty());
}

#[test]
fn redact_validates_all_worker_ranges_before_writing() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join(".config/ai-privacy-guard");
    std::fs::create_dir_all(&config).unwrap();
    let worker = dir.path().join("worker");
    std::fs::write(
        config.join("config.toml"),
        format!("worker='{}'\n[ignore]\nregex=['.+']\n", worker.display()),
    )
    .unwrap();
    std::fs::write(
        &worker,
        r#"#!/usr/bin/env python3
import json, sys
from pathlib import Path
req = json.load(sys.stdin)
assert req["profile"] == "mask" and req["mode"] == "scan"
print((Path.home() / "reply").read_text())
"#,
    )
    .unwrap();
    std::fs::set_permissions(&worker, std::fs::Permissions::from_mode(0o700)).unwrap();
    let hit = |category: &str, start: usize, end: usize| {
        json!({
            "start":start, "end":end, "category":category, "source":"model", "rule_id":"custom"
        })
    };
    let inspect = |item: Value| {
        let reply = json!({"version":1,"status":"complete","engine_version":"1.0.0",
            "policy_version":"0000000000000000","items":[item]});
        std::fs::write(dir.path().join("reply"), reply.to_string()).unwrap();
        run(
            dir.path(),
            &["redact"],
            "Я abcdefgh\npassword: SyntheticCanary",
        )
    };
    let mut item = json!({"id":"1","status":"complete","findings":[
        hit("TOKEN",3,6), hit("PASSWORD",5,8), hit("EMAIL",7,9), hit("PERSON",9,11)
    ]});
    for _ in 0..2 {
        let result = inspect(item.clone());
        assert!(result.status.success());
        assert_eq!(
            result.stdout,
            "Я [PASSWORD][PERSON]\npassword: [PASSWORD]".as_bytes()
        );
        item["findings"].as_array_mut().unwrap().reverse();
    }
    for bad in [
        hit("SECRET", 1, 2),
        hit("CUSTOM", 3, 5),
        hit("EMAIL", 0, 999),
    ] {
        let mut invalid = item.clone();
        invalid["findings"][0] = bad;
        let result = inspect(invalid);
        assert_eq!(result.status.code(), Some(2));
        assert!(result.stdout.is_empty());
    }
    item["redacted_text"] = json!("SyntheticCanary");
    let result = inspect(item);
    assert_eq!(result.status.code(), Some(2));
    assert!(result.stdout.is_empty());
}

#[test]
fn post_tool_use_inspects_mcp_response_independently_of_arguments() {
    let dir = tempfile::tempdir().unwrap();
    for host in ["codex", "claude"] {
        let inspect = |response: Option<Value>| {
            let mut input = json!({
                "hook_event_name": "PostToolUse", "tool_name": "mcp__demo__inspect",
                "tool_input": {"password": "SyntheticCanary"}
            });
            if let Some(value) = response {
                input["tool_response"] = value;
            }
            let out = run(
                dir.path(),
                &["hook", host, "PostToolUse"],
                &input.to_string(),
            );
            assert!(out.status.success());
            serde_json::from_slice::<Value>(&out.stdout).unwrap()
        };
        assert_eq!(inspect(Some(json!({"text":"done"}))), json!({}));
        for missing in [None, Some(Value::Null)] {
            let result = inspect(missing);
            assert!(
                result["systemMessage"]
                    .as_str()
                    .unwrap()
                    .contains("could not complete")
            );
        }
        let result = inspect(Some(
            json!({"content":[{"text":"Bearer\tSyntheticCanary"}]}),
        ));
        assert!(
            result["systemMessage"]
                .as_str()
                .unwrap()
                .contains("detected")
        );
        if host == "claude" {
            assert_eq!(
                result["hookSpecificOutput"]["updatedToolOutput"],
                result["systemMessage"]
            );
        } else {
            assert_eq!(result["decision"], "block");
        }
    }
}

#[test]
fn notify_preserves_scan_contract_and_allows_agent_events() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    assert_eq!(run(d, &["mode"], "").stdout, b"block\n");
    assert!(run(d, &["mode", "notify"], "").status.success());
    assert_eq!(run(d, &["mode"], "").stdout, b"notify\n");
    assert_eq!(
        run(d, &["scan"], "Bearer SyntheticCanary").status.code(),
        Some(1)
    );
    for host in ["codex", "claude"] {
        for (event, field) in [
            ("PreToolUse", "tool_input"),
            ("PostToolUse", "tool_response"),
            ("UserPromptSubmit", "prompt"),
        ] {
            let input = json!({"hook_event_name":event, "tool_name":"Bash", field:"Bearer SyntheticCanary"});
            for (data, warning) in [(input.to_string(), "detected"), ("{}".into(), "incomplete")] {
                let out = run(d, &["hook", host, event], &data);
                assert!(out.status.success());
                let response: Value = serde_json::from_slice(&out.stdout).unwrap();
                assert_eq!(response.as_object().unwrap().len(), 1);
                assert!(
                    response["systemMessage"]
                        .as_str()
                        .unwrap()
                        .contains(warning)
                );
            }
        }
    }
    assert!(run(d, &["mode", "block"], "").status.success());
    assert_eq!(run(d, &["mode"], "").stdout, b"block\n");
}

#[test]
fn notify_git_accepts_review_block_and_failure_without_granting_approval() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    assert!(git(d, &["init", "-q"]).status.success());
    assert!(run(d, &["mode", "notify"], "").status.success());
    assert!(run(d, &["init", "git"], "").status.success());
    for (name, data) in [
        ("a", "password: SyntheticCanary"),
        ("b", "Bearer SyntheticCanary"),
        (".env", "restricted"),
    ] {
        std::fs::write(d.join(name), data).unwrap();
        assert!(git(d, &["add", name]).status.success());
        let out = git(d, &["commit", "-m", "synthetic"]);
        assert!(out.status.success());
        let warning = String::from_utf8_lossy(&out.stderr);
        assert!(warning.contains("Privacy Guard") && !warning.contains("SyntheticCanary"));
        assert_eq!(run(d, &["git", "reviews"], "").stdout, b"[]\n");
    }
    let id = String::from_utf8(git(d, &["rev-parse", "HEAD"]).stdout).unwrap();
    let record = format!(
        "refs/heads/main {} refs/heads/main {}\n",
        id.trim(),
        "0".repeat(40)
    );
    let out = run(d, &["git", "push"], &record);
    assert!(out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("Privacy Guard"));
    std::fs::write(d.join(".config/ai-privacy-guard/config.toml"), "malformed").unwrap();
    for args in [&["git", "staged"], &["git", "push"]] {
        let out = run(d, args, &record);
        assert!(out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("incomplete"));
    }
    assert_eq!(run(d, &["scan"], "clean").status.code(), Some(2));
}

#[test]
fn agent_labels_upgrade_in_place_and_do_not_identify_commands() {
    use std::fs;
    for (scope, claude) in [
        ("", ".claude/settings.local.json"),
        ("--global", ".claude/settings.json"),
    ] {
        let home = tempfile::tempdir().unwrap();
        let d = home.path();
        let invoke = |action: &str| {
            let mut args = vec![action];
            if !scope.is_empty() {
                args.push(scope);
            }
            if action == "init" {
                args.push("codex,claude");
            }
            let output = run(d, &args, "");
            assert!(output.status.success());
            serde_json::from_slice::<Value>(&output.stdout).unwrap()
        };
        invoke("init");
        for (host, file) in [("codex", ".codex/hooks.json"), ("claude", claude)] {
            let path = d.join(file);
            let read = || serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap();
            let mut expected = read();
            for (event, name) in [
                ("UserPromptSubmit", "Privacy Guard · Checking prompt"),
                ("PreToolUse", "Privacy Guard · Checking tool input"),
                ("PostToolUse", "Privacy Guard · Checking tool output"),
            ] {
                let groups = expected["hooks"][event].as_array_mut().unwrap();
                assert_eq!(groups[0]["hooks"][0]["statusMessage"], name);
                groups.push(json!({"hooks":[{"type":"command","command":"echo unrelated","timeout":20,"statusMessage":name}]}));
            }
            expected["hooks"]["PreToolUse"][0]["hooks"][0]["statusMessage"] = json!("My check");
            let mut legacy = expected.clone();
            for event in ["UserPromptSubmit", "PostToolUse"] {
                legacy["hooks"][event][0]["hooks"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("statusMessage");
            }
            let bytes = serde_json::to_vec(&legacy).unwrap();
            fs::write(&path, &bytes).unwrap();
            assert_eq!(invoke("status")[host], "installed");
            assert_eq!(fs::read(&path).unwrap(), bytes);
            for _ in 0..2 {
                invoke("init");
                assert_eq!(read(), expected);
            }
            expected["hooks"]["PostToolUse"][0]["hooks"][0]["command"] = json!("echo unrelated");
            fs::write(&path, expected.to_string()).unwrap();
            assert_eq!(invoke("status")[host], "missing");
        }
    }
}

#[test]
fn global_agent_setup_is_explicit_and_never_uses_the_project_directory() {
    let home = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let invoke = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_privacy-guard"))
            .env("HOME", home.path())
            .current_dir(project.path())
            .args(args)
            .output()
            .unwrap()
    };
    assert!(!invoke(&["init", "--global", "codex,git"]).status.success());
    assert!(!home.path().join(".codex").exists());
    for _ in 0..2 {
        assert!(invoke(&["init", "--global"]).status.success());
    }
    let report: Value = serde_json::from_slice(&invoke(&["status", "--global"]).stdout).unwrap();
    for (host, file) in [
        ("codex", ".codex/hooks.json"),
        ("claude", ".claude/settings.json"),
    ] {
        assert_eq!(report[host], "installed");
        let text = std::fs::read_to_string(home.path().join(file)).unwrap();
        assert_eq!(text.matches(" hook ").count(), 3);
        assert!(!project.path().join(file).exists());
    }
}

#[test]
fn notify_requires_an_explicit_valid_personal_selection() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    let config = d.join(".config/ai-privacy-guard");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(config.join("config.toml"), "# keep this\n").unwrap();
    assert!(!run(d, &["mode", "invalid"], "").status.success());
    let other = d.join("other");
    std::fs::write(&other, "notify").unwrap();
    let path = config.join("mode");
    std::os::unix::fs::symlink(&other, &path).unwrap();
    assert!(!run(d, &["mode"], "").status.success());
    assert!(!run(d, &["mode", "block"], "").status.success());
    assert_eq!(std::fs::read_to_string(other).unwrap(), "notify");
    std::fs::remove_file(&path).unwrap();
    std::fs::write(&path, "notify extra").unwrap();
    assert!(!run(d, &["mode"], "").status.success());
    assert_eq!(
        std::fs::read_to_string(config.join("config.toml")).unwrap(),
        "# keep this\n"
    );
}

#[test]
fn no_vault_by_default() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    let input = "token=SyntheticCanary";
    let scan = run(d, &["scan"], input);
    assert_eq!(scan.status.code(), Some(1));
    let event = json!({"hook_event_name":"UserPromptSubmit","prompt":input});
    let hook = run(
        d,
        &["hook", "codex", "UserPromptSubmit"],
        &event.to_string(),
    );
    let reply: Value = serde_json::from_slice(&hook.stdout).unwrap();
    assert_eq!(reply["decision"], "block");
    assert!(git(d, &["init", "-q"]).status.success());
    std::fs::write(d.join("sample"), input).unwrap();
    assert!(git(d, &["add", "sample"]).status.success());
    assert_eq!(run(d, &["git", "staged"], "").status.code(), Some(1));
    assert!(!d.join(".config/ai-privacy-guard/vault").exists());
}

fn vault_ok(dir: &Path, args: &[&str]) -> Value {
    let out = run(dir, &[&["vault"][..], args].concat(), "");
    assert!(
        out.status.success(),
        "vault {} failed: {}",
        args[0],
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).unwrap()
}

fn setup_vault(dir: &Path) {
    let keys = vault_ok(
        dir,
        &[
            "keygen",
            "--public-key",
            "reader.pub",
            "--private-key",
            "reader.key",
        ],
    );
    let fingerprint = keys["fingerprint"].as_str().unwrap();
    assert_eq!(fingerprint.len(), 64);
    let status = vault_ok(
        dir,
        &[
            "init",
            "--public-key",
            "reader.pub",
            "--confirm",
            fingerprint,
        ],
    );
    assert_eq!(status["status"], "enabled");
}

#[test]
fn record_with_public_key_only() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    setup_vault(d);
    let reader = tempfile::tempdir().unwrap();
    std::fs::rename(d.join("reader.key"), reader.path().join("key")).unwrap();
    let input = "🔒 password='SyntheticCanary'";
    let plain = run(d, &["scan"], input);
    assert_eq!(vault_ok(d, &["list"])["records"], json!([]));
    let capture = run(d, &["scan", "--record"], input);
    assert_eq!(capture.status.code(), Some(1));
    assert_eq!(capture.stdout, plain.stdout);
    assert!(capture.stderr.is_empty());
    let page = vault_ok(d, &["list"]);
    let rows = page["records"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["category"], "credential");
    assert_eq!(rows[0]["origin"], "scan");
    assert_eq!(rows[0]["evidence"], true);
    for f in std::fs::read_dir(d.join(".config/ai-privacy-guard/vault")).unwrap() {
        let path = f.unwrap().path();
        if path.is_file() {
            let bytes = std::fs::read(path).unwrap();
            for hidden in ["SyntheticCanary", "credential", "password="] {
                assert!(!bytes.windows(hidden.len()).any(|s| s == hidden.as_bytes()));
            }
        }
    }
}

#[test]
fn vault_status_and_unsafe_storage() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    assert_eq!(vault_ok(d, &["status"])["status"], "unconfigured");
    setup_vault(d);
    assert_eq!(vault_ok(d, &["disable"])["status"], "paused");
    assert_eq!(vault_ok(d, &["enable"])["status"], "enabled");
    assert!(
        !run(d, &["vault", "list", "--limit", "101"], "")
            .status
            .success()
    );
    assert!(
        !run(
            d,
            &[
                "vault",
                "keygen",
                "--public-key",
                "reader.pub",
                "--private-key",
                "reader.key"
            ],
            ""
        )
        .status
        .success()
    );
    let root = d.join(".config/ai-privacy-guard/vault");
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(run(d, &["vault", "list"], "").status.code(), Some(2));
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
    let file = root.join("vault.redb");
    std::fs::rename(&file, root.join("other")).unwrap();
    std::os::unix::fs::symlink(root.join("other"), &file).unwrap();
    assert_eq!(run(d, &["vault", "list"], "").status.code(), Some(2));
}

#[test]
fn vault_protocol() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    setup_vault(d);
    let id = uuid::Uuid::new_v4();
    let frame = json!({"version":1,"id":id,"op":"list","params":{"limit":5}});
    let call = |v: &Value| run(d, &["vault", "request"], &v.to_string());
    let ok = call(&frame);
    assert!(ok.status.success());
    let reply: Value = serde_json::from_slice(&ok.stdout).unwrap();
    assert_eq!(reply["id"], json!(id));
    assert_eq!(reply["result"]["records"], json!([]));
    for (field, val) in [
        ("version", json!(2)),
        ("id", json!("bad")),
        ("op", json!("shell")),
        ("params", json!({"secret":"SyntheticCanary"})),
        ("other", json!(1)),
    ] {
        let mut bad = frame.clone();
        bad[field] = val;
        assert_eq!(call(&bad).status.code(), Some(2));
    }
}

#[test]
fn vault_adapter_selection() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    let input = "token=SyntheticCanary";
    let missed = run(d, &["scan", "--record"], input);
    assert_eq!(missed.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&missed.stderr).contains("record"));
    setup_vault(d);
    for mode in ["block", "notify"] {
        run(d, &["mode", mode], "");
        for host in ["codex", "claude"] {
            for (event, field) in [
                ("UserPromptSubmit", "prompt"),
                ("PreToolUse", "tool_input"),
                ("PostToolUse", "tool_response"),
            ] {
                let data = json!({"hook_event_name":event,"session_id":"abc","tool_name":"Bash",field:input});
                let out = run(d, &["hook", host, event], &data.to_string());
                assert!(out.status.success());
                assert!(!String::from_utf8_lossy(&out.stdout).contains("recording failed"));
            }
        }
    }
    let rows = vault_ok(d, &["list"]);
    assert_eq!(rows["records"].as_array().unwrap().len(), 12);
    let first = vault_ok(d, &["list", "--limit", "1"]);
    assert_eq!(
        vault_ok(d, &["list", "--cursor", first["next"].as_str().unwrap()])["records"]
            .as_array()
            .unwrap()
            .len(),
        11
    );
    assert!(git(d, &["init", "-q"]).status.success());
    std::fs::write(d.join("sample"), input).unwrap();
    assert!(git(d, &["add", "sample"]).status.success());
    for (mode, code) in [("notify", 0), ("block", 1)] {
        run(d, &["mode", mode], "");
        assert_eq!(run(d, &["git", "staged"], "").status.code(), Some(code));
    }
    assert_eq!(
        vault_ok(d, &["list"])["records"].as_array().unwrap().len(),
        14
    );
    assert!(
        !run(
            d,
            &["vault", "list", "--cursor", first["next"].as_str().unwrap()],
            ""
        )
        .status
        .success()
    );
}

#[test]
fn vault_retry_does_not_replace_a_match() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    setup_vault(d);
    let agent = |value: &str| {
        let data = json!({"hook_event_name":"PostToolUse","session_id":"same","event_id":"event1","tool_response":{"content":format!("token={value}"),"other":"keep out"}});
        let out = run(d, &["hook", "codex", "PostToolUse"], &data.to_string());
        String::from_utf8(out.stdout).unwrap()
    };
    for _ in 0..2 {
        assert!(!agent("SyntheticCanary").contains("recording failed"));
    }
    assert!(agent("SyntheticCanarY").contains("recording failed"));
    assert_eq!(
        vault_ok(d, &["list"])["records"].as_array().unwrap().len(),
        1
    );
}
