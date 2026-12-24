## Where a rejection happens

BB can create a pending thread before it asks plugins about a dispatch.
One hook may ask BB to wait while another rejects. A rejection ends the
attempt, even if an earlier hook requested a wait. The caller can receive
`409 dispatch_rejected` before a provider sees a turn. A plugin may also
contact an external service directly. Guard has no visibility into that call.

Keep the existing reject decision. Substituting a wait would store the input
in the queue and expose BB's Send now path, which skips dispatch hooks.
Returning proceed only clears Guard's objection. A different plugin can
still wait, cancel its own queued row or reject.

## Personal rule

Use a separate, versioned personal file on the BB server.

```toml
version = 1

[[bb.exceptions]]
projects = ["proj_example"]
plugins = ["example-jobs"]
boundaries = ["dispatch"]
operations = ["startup"]
delivery = ["direct", "queued"]
categories = ["model_secret"]
prefix = '(?:Job|Run) \[v[0-9]+\] · '
presets = ["uuid", "ulid"]
regex = ['REF-[0-9]{6}']
suffix = ''
```

After validating the Finding's half-open UTF-8 byte range, split the
original message at those boundaries. All three checks must pass.

| Slice | Required match |
| --- | --- |
| `text[..start]` | The entire prefix matches `prefix` |
| `text[start..end]` | At least one preset or custom value regex matches the whole Finding |
| `text[end..]` | The entire suffix matches `suffix` |

Use Rust regex syntax and TOML literal strings to preserve backslashes.
Validate each pattern independently before wrapping it in `\A(?:…)\z`.
Never concatenate patterns or search for a different split. Preserve case,
spacing and Unicode as supplied. Both context fields are explicit. An empty
expression matches only an empty slice. For example, `suffix = ''` requires
the identifier to end the message, while `suffix = ' \(rev [0-9]+\)'`
requires a revision such as ` (rev 3)`. Value regexes still cannot match
empty input. Broad context expressions can allow unexpected text. Use
the same matcher for preview and enforcement. Never populate a rule by
saving a rejected message.

Limit the file to 16 KiB, 32 rules and 256 UTF-8 bytes per expression.
Bound regex compilation using the existing Rust size limits. Reject unknown
versions and fields, invalid IDs, malformed expressions and unsupported
formats. Read only a regular personal file without following
symlinks. Missing means no exceptions. On invalid input disable the entire
exception set, report a configuration problem and continue normal inspection.
Do not reuse a stale grant.

## Decision procedure

1. Use BB's current dispatch origin, plugin ID, project ID, pending status
   and attempt kind. Require plugin origin, one ordinary text block equal
   to the aggregate text and no additional resources. For a single queued
   row verify its own origin and content too. Exclude grouped attempts,
   mixed authors, system retries and ambiguous metadata. Recheck each time.
2. Inspect the original message with the selected detectors. Never blank an
   identifier before scanning. A potential template match grants nothing.
3. Keep eligibility in Rust where worker source and the effective model
   profile are known. The current CLI category alone cannot establish
   either. An opt-in versioned response identifies eligible reviewable
   model-sourced `model_secret` Findings outside strict mode. Check built-in rules before filtering or combining results,
   including for model-only scans. An authorization header or signed link
   must veto eligibility. No extra inference call is needed.
4. Require the exact identifier byte range and a complete, non-degraded
   result. Evaluate each final Finding independently.
   Never remove model evidence before a confirmation decision. A rule
   confirmed by a model remains a rule. Absence of eligibility on an older
   CLI keeps normal enforcement. Malformed results remain inspection errors.
5. Require separate audit scope and attribution on the recorded request.
   Leave other events and exposure suppression independent. A queued
   control message may disappear without a recorded turn. A message that
   reaches a provider may warrant review even if it passed dispatch.

## User experience and limits

Provide a short-lived, project-scoped list of recent plugin decisions in
Privacy that can be opened from another thread in that project. Keep only
validated project and plugin IDs, time, outcome, category, line, recognized
format and a fixed reason code. Bound entries and lifetime, restrict reads
to visible projects and clear on unload. Keep history separate from exposure
counts. Never include request excerpts, patterns or values. Do not retry
automatically. Let the user test a manually authored rule on synthetic data
before enabling it and remove it to revoke future use.

Plugin attribution narrows scope. It cannot prove the identifier is harmless.
A plugin could put a real credential of the accepted shape into exactly the
approved slot. Updates that retain the plugin ID can reuse that format.
Review grants after plugin changes. Where attribution or stable template
information is unavailable, keep normal checks and use diagnostics alone.
