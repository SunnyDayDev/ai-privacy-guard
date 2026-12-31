# Inspection strategies

Use `privacy-guard scan` for the configured detector set. Use
`privacy-guard strategy` to choose a mode for one inspection and see which
passes completed. Both work without BB. Neither requires an external
strategy. For example, with only built-in rules installed, a negative first
pass in confirmation mode can finish without a model.

```sh
privacy-guard strategy <<'JSON'
{"version":1,"text":"ordinary example","mode":"confirm"}
JSON
```

```json
{"version":1,"status":"complete","mode":"confirm","coverage":"rules","decision":"allow","findings":[]}
```

## CLI strategy v1

Send one UTF-8 JSON object on stdin through EOF, up to 4 MiB including
whitespace. Unknown or repeated fields, invalid types and unsupported
versions fail. All ranges are zero-based, half-open UTF-8 byte ranges.

| Field | Type and default |
| --- | --- |
| `version` | Required integer 1 |
| `text` | Required string, at most 524,288 UTF-8 bytes without NUL. Empty is valid. |
| `mode` | One of the modes below. Defaults to `configured`. |
| `fallback` | `stop` by default, or `rules` to permit an isolated model failure |
| `keepStrong` | Boolean, true by default. Controls blocking rules in confirmation modes. |
| `interactive` | Boolean, false by default. True shortens an isolated model's transport budget from six seconds to two. |
| `excluded` | Defaults to `[]`. Up to 32,768 nonempty, disjoint `[start,end]` pairs inside text, in any order. Reserved for masked references. |

### Detector order and reference selection

| Mode | Coverage on success | Reference behavior |
| --- | --- | --- |
| `configured` | `configured` | Run the standard context scan and keep its order, including the configured worker when applicable. |
| `rules` | `rules` | Keep all built-in Findings after normal detector filtering. |
| `model` | `model` | Keep eligible predictions only. Worker rules cannot confirm a built-in rule. |
| `both` | `rules_model` | Keep all rules, then append predictions overlapping no rule. |
| `screen` | `model_rules` | Keep blocking rules, then append predictions overlapping no retained rule. |
| `confirm` | `rules` or `rules_model` | Skip the model if no rule fired or every rule blocks and keepStrong is true. Otherwise confirm rules with the model. |
| `reverse` | `model` or `model_rules` | Skip rules only when there are no predictions and keepStrong is false. Otherwise confirm rules with the model. |

Confirmation keeps rules that share at least one byte with a prediction,
plus blocking rules when `keepStrong` is true. Ranges meeting at a boundary
are disjoint. Both confirmation modes discard standalone predictions.
Coverage identifies successful passes in execution order. `configured`
identifies one configured context scan and makes no claim that a model ran.

When an isolated model is missing, times out or returns invalid results,
only `fallback: "rules"` permits a result. Coverage becomes
`rules_fallback`, including for an empty list. All rules must succeed and
survive. A configured worker failure, a required rules failure or a strategy
failure always means incomplete inspection.

### Results and BB integration

Exit 0 returns one JSON object with the fields in the example. Read the
Decision even on exit 0. `block` takes precedence over `review`, and only
an empty list yields `allow`. Findings use the category, start, end and
decision fields below, without `prediction`. `APG_SHOW_PRESETS=1` adds
nonempty preset labels as on scan. Exit 2 indicates an incomplete operation
with a safe diagnostic and no inspection result. The command records no
history. Ordinary `scan` still exits 0 for allow, 1 for Findings and 2 for
failure. Only explicit `scan --record` can record its final Findings.

BB sends one request with the selected dispatch or audit mode. Off skips
inspection. The interactive CLI budget is 1.2 seconds for rules or configured
and 3.2 seconds for model modes. Background inspections have ten seconds.
BB limits each CLI reply to 1 MiB. A timeout, unsupported CLI or invalid
reply stops block-mode dispatch, warns in notify mode and marks the audit
event incomplete. A successful rules fallback remains visible on each
surface. Upgrade the CLI before BB. Older clients can still call `scan`.
Rolling back the CLI alone leaves new BB inspections unavailable.

BB checks the requested mode, coverage, Decision and UTF-8 ranges before
applying any exception. It rejects duplicate JSON fields and inconsistent
early completion. In `reverse`, model-only coverage requires keepStrong
false and no Findings. In `confirm`, rules-only coverage permits an empty
list or, with keepStrong true, exclusively blocking Findings. A fallback
in `confirm` must retain at least one rule that needed a model check. Other
model modes may fall back with no Findings. Fallback requires explicit
opt-in, can only return rule Findings and cannot discard any of them.
Inconsistent replies remain incomplete even for a one-time send.

BB uses the same UTF-8 byte view as the recorded event. An unpaired UTF-16
surrogate becomes U+FFFD. BB replaces recognized references before
inspection. Excluded spans contain only ASCII spaces and line feeds with
an optional leading `[SECRET]`.
Findings wholly inside a single span are omitted before combination. A
Finding extending past a span remains eligible for ordinary inspection.
Exclusions cannot accompany an attributed scope.

For an unchanged attributed message, `APG_BB_CONTEXT` requests the existing
`bb` object with integer `version: 1`, boolean `invalid` and
`matched`, a strictly increasing array of zero-based eligible Finding indexes.
BB requires this object exactly when it sent a scope, including on fallback.
Invalid settings and rules-only or degraded coverage require an empty list.
Eligibility uses the original evidence, including the 32-Finding ceiling,
the unfiltered built-in veto and model provenance. Only surviving eligible predictions
receive remapped indexes. BB applies these exceptions after selection.
Rules-first confirmation cannot grant exceptions because only a built-in
Finding triggers its model check. Eligibility leaves the CLI Decision intact.

When the built-in strategy or a selected program drops any candidate,
`strategy` includes `"withholdContext": true`. Otherwise it omits the field.
No other value is valid. Early completion in confirmation modes and rules
fallback preserve every candidate. A narrowed list of 32 Findings already
exceeds the original eligibility ceiling. Ordinary `scan` keeps its existing
reply shape.

BB also withholds context if it removes an eligible prediction. This
restriction leaves dispatch and coverage unchanged. If any Findings remain
on the event, their locations remain reviewable but the incomplete masking
ranges cannot support a shared excerpt. New adopted evidence includes only
the matched value, without surrounding text.

### Rust callers

The [pure policy](../src/strategy.rs) is available as
`privacy_guard::strategy::Policy`. Start `next` with both passes absent.
Follow the returned step, supplying validated Findings for each completed
pass. A configured step runs the whole context scan once. A failed
isolated model pass is `Some(Err(()))`. Required rules or configured
failures stop inspection. For separate passes concatenate rules then model
predictions, preserving order and provenance. Use `combine` for reference
indexes and `Inspection::select` to validate the selection and retain all
original ranges for masking. `Inspection::narrowed` indicates whether any
candidate was discarded. Validation assumes the coverage determined by
the plan and the original validated evidence.
See the [application checks](../tests/application.rs) for synthetic examples.

## Select another strategy

Run the [conformance checks](../contracts/strategy/check.py) from a checkout
or a copy of the script with Python 3 and a compatible CLI. The first
command checks the reference strategy. The second runs the same checks
with a separately executable program. Substitute your program's path.

```sh
python3 contracts/strategy/check.py --cli target/debug/privacy-guard
python3 contracts/strategy/check.py --cli target/debug/privacy-guard --program examples/strategy/unique.py
```

The checks use temporary homes, synthetic text and a synthetic worker.
They exercise all modes, the input and Finding limits, mandatory evidence, failed
coverage and recovery. The CLI enforces index validation. Results depend
on the strategy's policy, so also test your intended selections.

After review, select an executable by absolute path in your personal
`~/.config/ai-privacy-guard/modules.toml`, or in the selected personal
`profiles/NAME/modules.toml` for `--profile NAME`. Replace the example
path with a trusted installation outside project control.

```toml
[inspection]
strategy = "/absolute/path/to/unique.py"
```

Omit the entire section for the built-in strategy. Changes apply on the
next invocation. This selection affects configured `scan` and every
`strategy` mode, including BB. Isolated `scan --detector rules` and
`scan --detector model`, Git, agent hooks, exception preview and redaction
keep their existing policies. Switching strategies migrates no history.

The [sample](../examples/strategy/unique.py) keeps every block and the first
review at each exact byte range. It can keep unconfirmed reviews and
partially overlapping predictions that the reference would discard. Any
replacement can change which reviews survive. Review that trade-off before
using one for dispatch or audit.

## Executable selection v1

The CLI starts the selected executable once per completed detector plan,
including empty results and rules fallback. It supplies no arguments, runs
in `/`, and removes `APG_BB_CONTEXT` from the inherited environment. One
UTF-8 JSON object on stdin through EOF is limited to 4 MiB. All fields are
required. The mode, keepStrong and coverage values are defined above.

```json
{
  "version": 1,
  "mode": "both",
  "keepStrong": true,
  "coverage": "rules_model",
  "findings": [
    {"category":"credential","start":6,"end":10,"decision":"review","prediction":false},
    {"category":"model_secret","start":6,"end":10,"decision":"review","prediction":true}
  ]
}
```

Each descriptor contains only the five fields shown. Offsets are integers
with `0 <= start < end <= 524288`. The host checks character boundaries
against the inspected text. `prediction` is true only for a model prediction.
`decision` is `review` or `block`. Categories are `authorization`,
`credential`, `license_key`, `model_secret`, `otp`, `password`,
`private_key`, `provider_token`, `signed_url`, `token` and `url_credentials`.
There are at most 4,096 built-in and 16,000 worker Findings. Separate
passes always put rules before predictions, preserving order within each
pass. Configured scans preserve detector order, including worker rules.

Return one UTF-8 JSON object on stdout, at most 128 KiB including whitespace,
and exit 0 within two seconds. Use compact encoding for large replies.

```json
{"version":1,"indexes":[0]}
```

Only these fields are accepted. Use integer version 1 and strictly
increasing zero-based integer indexes into `findings`. Empty selections
are valid when nothing is mandatory. Include every block unless the mode
is `confirm` or `reverse` with `keepStrong` false. Include every index on
`rules_fallback`. The host reconstructs the original Findings and derives
the Decision. Unknown fields, duplicate keys, invalid indexes, incompatible
versions or excess output fail the entire inspection. Reject unsupported
requests with a nonzero exit. The CLI discards provider stderr and never
retries a failed strategy with the reference implementation.

### Trust, cancellation and compatibility

Treat each call as independent. Concurrent processes can use different
profiles. Return the same selection for the same facts and policy.
Keep no input or persistent state. On timeout the host attempts to stop
the process group. A caller may cancel earlier and discard the result.
Cancellation cannot guarantee that descendants stop or undo side effects.
After a failure, repair or remove the selection and submit a fresh request.

The program receives metadata that can reveal the type, size and position
of a Finding. The CLI withholds inspected text, BB scope, preset labels,
detector settings and exception indexes from the program's request. The
executable runs with account privileges and can access inherited environment
variables and local files. Trust the program and protect its installation.
Detectors still receive the supplied inspection view. A strategy may miss
reviews, and successful inspection cannot establish absence of secrets.

The Privacy Guard CLI maintainers own both contracts. Generation 1
introduces the `strategy` CLI and optional `selection` executable protocols.
Publish replacements with their own package versions and declare
`selection: 1` in the [component manifest](../contracts/installation/README.md).
Strict readers reject additional fields. Incompatible changes require a
new contract generation and coordinated support by affected callers.
