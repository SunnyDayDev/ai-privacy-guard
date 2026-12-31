use privacy_guard::{Decision, Finding, Inspection};

fn evidence(start: usize, end: usize, decision: Decision) -> Finding {
    Finding {
        start,
        end,
        decision,
        category: "credential",
        model_prediction: false,
    }
}

#[test]
fn application_accepts_independent_detection_and_recording() {
    let report = Inspection::run("αβ", |_| {
        Ok::<_, ()>(vec![
            evidence(0, 2, Decision::Block),
            evidence(2, 4, Decision::Review),
        ])
    })
    .unwrap();
    let mut attempted = false;
    assert!(!report.record(|text, hits, all| {
        assert_eq!(all.len(), 2);
        attempted = true;
        assert_eq!(hits.len(), 2);
        assert_eq!(text.len(), 4);
        false
    }));
    assert!(attempted);
    assert_eq!(report.decision(), Decision::Block);
    let clean = Inspection::run("", |_| Ok::<_, ()>(vec![])).unwrap();
    assert_eq!(clean.decision(), Decision::Allow);
    assert!(clean.record(|_, _, _| panic!("clean result cannot create evidence")));
}

#[test]
fn incomplete_inspection_cannot_return_a_decision_or_record() {
    assert!(Inspection::run("α", |_| Err("timeout")).is_err());
    for (a, b) in [(0, 1), (1, 2), (0, 3), (1, 1), (2, 0)] {
        assert!(
            Inspection::run("α", |_| Ok::<_, ()>(vec![
                evidence(0, 2, Decision::Review),
                evidence(a, b, Decision::Review)
            ]))
            .is_err()
        );
    }
    for text in ["\0", &"я".repeat(262145)] {
        assert!(Inspection::run(text, |_| -> Result<_, ()> { panic!("invalid input") }).is_err());
    }
}

#[test]
fn application_and_cli_share_required_evidence_and_fallback() {
    use privacy_guard::strategy::{Coverage, Fallback, Mode, Policy, Step};
    let policy = Policy {
        mode: Mode::Both,
        keep_strong: false,
        fallback: Fallback::Rules,
    };
    let rules = [
        evidence(0, 3, Decision::Block),
        evidence(2, 4, Decision::Review),
    ];
    assert!(matches!(policy.next(None, None), Ok(Step::Rules)));
    assert!(matches!(policy.next(Some(&rules), None), Ok(Step::Model)));
    assert!(matches!(
        policy.next(Some(&rules), Some(Err(()))),
        Ok(Step::Done(Coverage::RulesFallback))
    ));
    assert!(
        policy
            .validate(Coverage::RulesFallback, &rules, &[0])
            .is_err()
    );
    assert!(policy.validate(Coverage::RulesModel, &rules, &[1]).is_err());
    let selected = policy.combine(Coverage::RulesModel, &rules);
    assert_eq!(selected, [0, 1]);
    assert!(
        policy
            .validate(Coverage::RulesModel, &rules, &selected)
            .is_ok()
    );
}

#[test]
fn recording_distinguishes_selected_findings_from_masking_ranges() {
    use privacy_guard::strategy::{Coverage, Policy};
    let scan = || {
        Inspection::run("αβ", |_| {
            Ok::<_, ()>(vec![
                evidence(0, 2, Decision::Review),
                evidence(2, 4, Decision::Block),
            ])
        })
        .unwrap()
    };
    assert!(
        scan()
            .select(Policy::CONFIGURED, Coverage::Configured, &[0])
            .is_err()
    );
    let report = scan()
        .select(Policy::CONFIGURED, Coverage::Configured, &[1])
        .unwrap();
    assert!(report.narrowed());
    assert!(report.record(|text, final_hits, masks| {
        assert_eq!(text, "αβ");
        assert_eq!(final_hits.len(), 1);
        assert_eq!(final_hits[0].start, 2);
        assert_eq!(masks.len(), 2);
        assert_eq!(masks[0].start, 0);
        true
    }));
}
