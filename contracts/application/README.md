# Application API

The CLI package maintains the Rust library `privacy_guard`. This is a
source interface versioned with the package. External providers use the
[wire contracts](../README.md) and do not link the library.

```rust
use privacy_guard::{Decision, Finding, Inspection};

let report = Inspection::run("αβ", |_| Ok::<_, ()>(vec![Finding {
    start: 0, end: 2, category: "credential",
    decision: Decision::Review, model_prediction: false,
}])).unwrap();
assert_eq!(report.decision(), Decision::Review);
assert!(!report.record(|_, _, _| false));
assert_eq!(report.decision(), Decision::Review);
```

The caller supplies text and a synchronous detection function. Text must
be at most 512 KiB and contain no NUL. Empty text is valid. Invalid input
skips detection. A detector returns either the complete ordered Findings
or an error. Category labels are static identifiers and must contain no
input. Each range is nonempty and half-open, in UTF-8 bytes within the
original text. A split character, bad range or detector error yields only
`Incomplete`. Overlaps are allowed. The strongest Decision wins in the
order block, review, allow. An empty result allows.

`Inspection` borrows the input. Calling `record` with no Findings returns
true without invoking the recorder. Otherwise the recorder receives the
original input, selected Findings and complete candidate slice once per call.
Use the final slice solely for masking, including repeated neighbors. False signals a recording
failure. The caller owns side effects, timeouts, retries and idempotence.
The library has no I/O, registry, persistent state or background tasks.

For explicit strategy modes, call `strategy::Policy::next` with the
completed passes. Start with both absent. A required rule failure ends
inspection. Pass an isolated model failure as `Some(Err(()))`. Execute
`Configured` once or continue until `Done`. Use the reported coverage.
For two passes supply the rule Findings first, then model predictions
with `model_prediction = true`. Use `combine` or supply alternative indexes.
Run inspection on the complete candidate set. Apply the indexes through
`Inspection::select` to validate them and retain the original masking set. See [strategy semantics](../../docs/strategies.md).
The host owns the accuracy of the pass and provenance information.

The initial source interface introduced `Inspection`, `Finding`, `Decision`
and strategy policy. Run `cargo test --locked --test application` for
[synthetic conformance examples](../../tests/application.rs). Run
`cargo test --locked --doc` for the example above.
