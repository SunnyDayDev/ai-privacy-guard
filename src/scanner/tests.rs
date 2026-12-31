use super::*;
use serde_json::json;

impl Scanner {
    fn from_config(raw: &str) -> Result<Self, ()> {
        Self::from_settings(toml::from_str(raw).map_err(|_| ())?, None)
    }
}

#[test]
fn rejects_partial_or_invalid_offsets_and_identifiers_before_filtering() {
    let scanner = Scanner::default();
    let accepts = |batch: serde_json::Value| {
        scanner
            .worker_findings(&serde_json::to_vec(&batch).unwrap(), "🔑", true, false)
            .is_ok()
    };
    assert!(!accepts(json!({"version":1,"status":"partial"})));
    let batch = |start: usize, rule_id: &str| {
        json!({
            "version":1,"status":"complete","engine_version":"1.0.0",
            "policy_version":"0000000000000000",
            "items":[{"status":"complete","id":"1","findings":[
                {"category":"SECRET","rule_id":rule_id,"source":"rule","start":start,"end":4}
            ]}]
        })
    };
    assert!(accepts(batch(0, &"a".repeat(64))));
    assert!(accepts(batch(0, "test-1_x.y")));
    assert!(!accepts(batch(1, "test")));
    for id in ["", "not valid", "α", &"a".repeat(65)] {
        assert!(!accepts(batch(0, id)));
    }
}

#[test]
fn worker_url_assignments_keep_their_range_and_decision() {
    let mut scanner = Scanner::from_config("[ignore]\nregex=['(?s).+']").unwrap();
    let inspect = |s: &Scanner, prefix: &str, span: &str, suffix: &str, source: &str| {
        let text = format!("{prefix}{span}{suffix}");
        let start = prefix.len();
        let end = start + span.len();
        let hit = json!({"category":"SECURE_URL","rule_id":"url","source":source,"start":start,"end":end});
        let batch = json!({"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000",
            "items":[{"id":"1","status":"complete","findings":[hit]}]});
        let results = s
            .worker_findings(&serde_json::to_vec(&batch).unwrap(), &text, false, true)
            .unwrap();
        results
            .into_iter()
            .map(|h| {
                assert_eq!((h.start, h.end), (start, end));
                (h.category, h.decision)
            })
            .collect::<Vec<_>>()
    };
    for (span, suffix) in [
        ("token=", "REPLACE_WITH_PASSWORD"),
        ("token=CHANGE_ME", ""),
        ("API_KEY=SyntheticCanary", ""),
    ] {
        assert_eq!(
            inspect(&scanner, "📝 ", span, suffix, "model"),
            [("credential", Decision::Review)]
        );
    }
    for source in ["model", "rule"] {
        for (prefix, span) in [
            ("", "https://example.test/a?token=SyntheticCanary"),
            ("", "example.test/a?X-Amz-Signature=SyntheticCanary"),
            ("", "/link?api_key=SyntheticCanary"),
            ("https://example.test/?", "token=SyntheticCanary"),
            ("?a=b&", "key=SyntheticCanary"),
            ("#", "access_token=SyntheticCanary"),
        ] {
            assert_eq!(
                inspect(&scanner, prefix, span, "", source),
                [("signed_url", Decision::Review)]
            );
        }
        assert!(inspect(&scanner, "", "https://example.test/?page=1", "", source).is_empty());
    }
    scanner.effective.model = Model::Strict;
    assert_eq!(
        inspect(&scanner, "", "token=CHANGE_ME", "", "model"),
        [("credential", Decision::Block)]
    );
}

#[test]
fn invisible_predictions_preserve_validation_and_neighboring_spans() {
    let mut scanner = Scanner::default();
    let blank = " ".repeat(36);
    let invisible =
        "\t\r\n\u{a0}\u{ad}\u{200b}\u{200c}\u{200d}\u{202e}\u{2060}\u{feff}\u{fe0f}\u{2800}";
    let mixed = " \u{200b}X\u{200d} ";
    let text = format!("📝{blank}{invisible}{mixed}");
    let hit = |value: &str| {
        let start = text.find(value).unwrap();
        json!({"category":"SECRET","rule_id":"opf.secret","source":"model","start":start,"end":start+value.len()})
    };
    let inspect = |scanner: &Scanner, hits: Vec<serde_json::Value>| {
        let batch = json!({"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000",
            "items":[{"id":"1","status":"complete","findings":hits}]});
        scanner.worker_findings(&serde_json::to_vec(&batch).unwrap(), &text, true, false)
    };
    let hits = vec![hit(&blank), hit(invisible), hit(mixed)];
    for model in [Model::Standard, Model::Contextual, Model::Code] {
        scanner.effective.model = model;
        let kept = inspect(&scanner, hits.clone()).unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(
            (kept[0].start, kept[0].end),
            (text.len() - mixed.len(), text.len())
        );
    }
    assert!(inspect(&scanner, vec![hit(&blank), hit("")]).is_err());
    scanner.effective.model = Model::Strict;
    assert_eq!(inspect(&scanner, hits).unwrap().len(), 3);
}

#[test]
fn profiles_filter_only_eligible_worker_findings() {
    let mut scanner = Scanner::default();
    let uuid = "00000000-0000-4000-8000-000000000001";
    let inspect = |scanner: &Scanner,
                   text: &str,
                   value: &str,
                   source: &str,
                   category: &str,
                   rule: &str| {
        let start = text.find(value).unwrap();
        let reply = json!({"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000",
          "items":[{"id":"1","status":"complete","findings":[{"category":category,"rule_id":rule,"source":source,"start":start,"end":start+value.len()}]}]});
        scanner
            .worker_findings(&serde_json::to_vec(&reply).unwrap(), text, false, true)
            .unwrap()
            .first()
            .map(|h| h.decision)
    };
    let model =
        |s: &Scanner, text: &str, v: &str| inspect(s, text, v, "model", "SECRET", "opf.secret");
    let mode = "drwxr-xr-x@";
    let full = "a".repeat(40);
    assert_eq!(model(&scanner, &full, &full), None);
    let sha256 = "f".repeat(64);
    assert_eq!(model(&scanner, &sha256, &sha256), None);
    assert_eq!(model(&scanner, mode, mode), None);
    assert_eq!(model(&scanner, "commit 34ea23ba", "34ea23ba"), None);
    assert_eq!(
        model(&scanner, "34ea23ba", "34ea23ba"),
        Some(Decision::Review)
    );
    assert_eq!(
        inspect(&scanner, mode, mode, "rule", "TOKEN", "entropy"),
        None
    );
    assert_eq!(
        inspect(&scanner, mode, mode, "rule", "TOKEN", "auth"),
        Some(Decision::Review)
    );
    scanner.effective.model = Model::Strict;
    assert_eq!(model(&scanner, mode, mode), Some(Decision::Block));
    assert_eq!(model(&scanner, &full, &full), Some(Decision::Block));
    scanner.effective.model = Model::Standard;
    scanner.settings.git.weak = Weak::Block;
    assert_eq!(
        inspect(&scanner, mode, mode, "rule", "TOKEN", "entropy"),
        Some(Decision::Block)
    );
    scanner.settings.git.weak = Weak::Review;
    let id = "0123456789";
    let report = format!("📝\nPrivacy Guard • token • blob {id} • line 4 • review\n");
    assert_eq!(model(&scanner, &report, id), None);
    assert_eq!(model(&scanner, id, id), Some(Decision::Review));
    assert_eq!(model(&scanner, uuid, uuid), Some(Decision::Review));
    scanner = Scanner::from_config("[ignore]\npresets=['full_file_path']").unwrap();
    assert_eq!(model(&scanner, mode, mode), Some(Decision::Review));
    let path = "/private/tmp/two path/some";
    assert_eq!(model(&scanner, path, path), None);
    let checksum = format!("{}  {path}\n", "a".repeat(64));
    assert_eq!(model(&scanner, &checksum, path), None);
    for suffix in ["SyntheticCanary42", "Synthetic/Canary42"] {
        let line = format!("{path} {suffix}");
        assert_eq!(model(&scanner, &line, path), None);
        assert_eq!(model(&scanner, &line, &line), Some(Decision::Review));
        assert_eq!(model(&scanner, &line, suffix), Some(Decision::Review));
    }
    scanner = Scanner::from_config("[ignore]\npresets=[]\n[profiles]\nmodel='contextual'").unwrap();
    assert_eq!(model(&scanner, mode, mode), Some(Decision::Review));
    assert_eq!(model(&scanner, uuid, uuid), Some(Decision::Review));
    assert_eq!(model(&scanner, "commit 34ea23ba", "34ea23ba"), None);
    assert_eq!(
        model(&scanner, "34ea23ba", "34ea23ba"),
        Some(Decision::Review)
    );
    assert_eq!(model(&scanner, &full, &full), Some(Decision::Review));
    scanner.effective.model = Model::Code;
    for value in [
        uuid,
        &"a".repeat(40),
        &"1".repeat(64),
        "${DEMO}",
        "[REDACTED]",
    ] {
        assert_eq!(model(&scanner, value, value), None);
    }
    assert_eq!(
        model(&scanner, "token=${DEMO}", "token=${DEMO}"),
        Some(Decision::Review)
    );
    scanner =
        Scanner::from_config("[ignore]\npresets=['uuid']\n[profiles]\nmodel='strict'").unwrap();
    assert_eq!(model(&scanner, uuid, uuid), Some(Decision::Block));
    let rule = |s: &Scanner, r: &str| inspect(s, uuid, uuid, "rule", "TOKEN", r);
    assert_eq!(rule(&scanner, "entropy"), None);
    assert_eq!(rule(&scanner, "auth"), Some(Decision::Review));
    scanner.settings.git.weak = Weak::Block;
    assert_eq!(rule(&scanner, "entropy"), Some(Decision::Block));
}

#[test]
fn contextual_presets_require_the_right_marker_and_complete_identifier() {
    let conf = r#"[ignore]
presets = ["git_short_hash", "checksum"]
"#;
    let scanner = Scanner::from_config(conf).unwrap();
    let suppressed = |prefix: &str, v: &str, suffix: &str| {
        let start = prefix.len();
        scanner.effective.ignores_prediction(
            &scanner.personal,
            &format!("{prefix}{v}{suffix}"),
            start,
            start + v.len(),
        )
    };
    for prefix in ["commit ", "blob ", "git checkout ", "📝\ncommit "] {
        assert!(suppressed(prefix, "34ea23ba", "\n"));
        assert!(!suppressed(prefix, "34Ea23BA", ""));
        assert!(!suppressed(prefix, "34ea23ba", "123"));
    }
    for prefix in ["password=", "", "uncommit ", "access_token = "] {
        assert!(!suppressed(prefix, "34ea23ba", ""));
    }
    assert!(suppressed("SHA-256: ", &"a".repeat(64), ""));
    assert!(!suppressed("SHA-256: ", &"a".repeat(40), ""));
    assert!(!suppressed("password=", &"a".repeat(64), ""));
}

#[test]
fn container_options_are_opaque_confirmed_and_bound_to_git() {
    let identity = |s: &Scanner| serde_json::to_value(s.git_detectors()).unwrap();
    let config = "[worker]\ncontainer='vendor-1'\nthreshold=0.85\nlanguages=['ru','en']\n[worker.flags]\nstrict=true";
    let scanner = Scanner::from_config(config).unwrap();
    for change in [
        config.replace("0.85", "0.9"),
        config.replace("vendor-1", "vendor-2"),
        config.replace("container='vendor-1'", "program='/bin/demo'"),
        config.replace("true", "false"),
    ] {
        assert_ne!(
            identity(&scanner),
            identity(&Scanner::from_config(&change).unwrap())
        );
    }
    assert_eq!(identity(&Scanner::default()).as_array().unwrap().len(), 4);
    for invalid in [
        "[worker]\nmodel='x'",
        "[worker]\ncontainer='--help'",
        "[git_worker]\ncontainer='../x'",
        "[worker]\ncontainer='test'\nx=inf",
    ] {
        assert!(Scanner::from_config(invalid).is_err());
    }
    let mut batch = json!({"version":1,"status":"complete","engine_version":"1.0.0","policy_version":"0000000000000000",
        "items":[{"id":"1","status":"complete","findings":[]}]});
    let accepts = |b: &serde_json::Value| {
        scanner
            .worker_findings(&serde_json::to_vec(b).unwrap(), "test", true, false)
            .is_ok()
    };
    assert!(!accepts(&batch));
    batch["options"] = json!({"threshold":0.85,"languages":["ru","en"],"flags":{"strict":true}});
    assert!(accepts(&batch));
    batch["options"]["flags"]["strict"] = json!(false);
    assert!(!accepts(&batch));
}

#[test]
fn injected_detectors_obey_the_same_policy_without_an_installed_runtime() {
    let scanner = Scanner::default();
    let text = "αβ";
    let rules = |_: &str| {
        Ok(vec![Finding {
            category: "credential",
            start: 0,
            end: 2,
            decision: Decision::Review,
            model_prediction: false,
        }])
    };
    let worker = |input: &str| {
        assert_eq!(input, text);
        Ok(json!({
            "version":1,"status":"complete","engine_version":"1.0.0",
            "policy_version":"0000000000000000",
            "items":[{"id":"1","status":"complete","findings":[
                {"source":"model","category":"SECRET","rule_id":"synthetic","start":2,"end":4}
            ]}]
        })
        .to_string()
        .into_bytes())
    };
    let detectors = || Detectors {
        builtins: &rules,
        worker: Some(&worker),
        gitleaks: Some(&|_| Ok(true)),
    };
    let hits = scanner.scan_with(text, false, detectors()).unwrap();
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].category, "credential");
    assert!(hits[1].model_prediction);
    assert_eq!(domain::decide(&hits), Decision::Review);
    let git = scanner.scan_with(text, true, detectors()).unwrap();
    assert_eq!(git.len(), 3);
    assert_eq!(domain::decide(&git), Decision::Block);

    let strict = Scanner::from_config("[profiles]\nmodel='strict'").unwrap();
    let mut selected = detectors();
    selected.gitleaks = None;
    let hits = strict.scan_with(text, true, selected).unwrap();
    assert_eq!(hits[1].decision, Decision::Block);
    let mut failed = detectors();
    failed.worker = Some(&|_| Err(()));
    assert!(scanner.scan_with(text, false, failed).is_err());
    let mut invalid = detectors();
    invalid.worker = Some(&|_| Ok(b"{}".to_vec()));
    assert!(scanner.scan_with(text, false, invalid).is_err());
    let mut rejected = detectors();
    rejected.builtins = &|_| {
        Ok(vec![Finding {
            category: "credential",
            start: 0,
            end: 1,
            decision: Decision::Review,
            model_prediction: false,
        }])
    };
    rejected.worker = Some(&|_| panic!("invalid ranges must stop inspection"));
    assert!(scanner.scan_with(text, false, rejected).is_err());
}

#[test]
fn inherited_stdin_is_bounded_even_when_stdout_is_closed() {
    use std::{fs, os::unix::fs::PermissionsExt, time::Instant};
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("busy");
    fs::write(
        &path,
        "#!/usr/bin/env python3\nimport os, time\nos.close(1)\nif not os.fork(): time.sleep(10)\n",
    )
    .unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    let start = Instant::now();
    assert!(crate::process::invoke(&path, &[], vec![b'x'; 2 * 1024 * 1024], 1).is_err());
    assert!(start.elapsed().as_secs() < 5);
}
