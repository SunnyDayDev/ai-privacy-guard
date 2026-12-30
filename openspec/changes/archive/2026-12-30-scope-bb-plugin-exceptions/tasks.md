## 1. Establish the boundary

- [x] Reproduce a pending plugin start in the BB test harness with synthetic text and a deterministic worker. Assert rejection before implementation.
- [x] Test safe diagnostics for rejected and incomplete attempts with no recorded event, including expiry and project isolation.

## 2. Implement opt-in matching

- [x] Test and implement the bounded personal file reader and pure template matcher, including invalid versions, removal and UTF-8 ranges.
- [x] Cover independent prefix and suffix regexes, grouped alternatives, escaped punctuation, empty context, trailing newlines, value alternatives and invalid or oversized expressions.
- [x] Test and implement CLI eligibility for each detector path, strict profiles, overlapping rules, malformed replies and compatibility with ordinary scans.
- [x] Test and implement BB origin, block and queue checks, including independent concurrent starts, grouped rows, edited retries and fallback.

## 3. Verify the user workflow

- [x] Exercise diagnostics, synthetic preview and revocation without sending a real message. Verify no input text survives in state, logs or RPC.
- [x] Verify dispatch and audit independently across detector modes. Check that CLI, agent and Git behavior stays unchanged.
- [x] Document configuration and residual risks, run README checks and build the plugin.
