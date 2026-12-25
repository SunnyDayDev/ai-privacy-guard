---
name: privacy-filter
description: Review local AI Privacy Guard hook status and handle potential exposures in BB.
---

Use Privacy · Context to review suspected events and Privacy · Git for project hooks.
Drag a finding into the composer to mention its location. Privacy Guard
uses `[SECRET]` for inspection. The agent gets the source thread and event.
Click a mention to highlight the finding in Privacy without revealing the
value or expanding a collapsed group.
Explain in Side Chat prepares a question in the side panel. Sending starts
a separate conversation without copying history. Discuss the category and
safe next steps using the supplied metadata. Do not fetch the original value.
The CLI command `privacy-guard status` reads registrations in the current folder.
Install hooks only at the user's request. Check trust in the agent.
Never paste, ask for or print a credential. Use BB Secrets for secure entry.
On a flag, identify the category and event, avoid repeating the value and
recommend rotation if an actual credential reached the conversation.
Do not approve your own exceptions or bypass a blocked operation.

For a pending Git request, direct the reviewer to **Review** beside
**Allow commit** or **Allow push** in Privacy · Git. A separate tab lists the findings.
The reviewer can toggle individual snippets or all of them and approve
from the header. For an unused approval, **Review** remains available
beside **Revoke**. Leave these actions to the reviewer.
Do not invoke the snippet RPC or `git reveal` from an agent.

For repeated false positives, inspect effective profiles and ignore counts
with `privacy-guard git policy` in the project root. Personal settings live
in `~/.config/ai-privacy-guard/config.toml`. Shared `[ignore]` and `[profiles]`
sections in `.ai-privacy-guard.toml` require exact local trust by default.
BB uses the current ready primary-host worktree, otherwise server defaults.
Use Scan session history after policy changes. Keep approval with the user.

Use Privacy · Context → Submissions for recent plugin dispatch blocks and exceptions
in the current project. Entries expire after 15 minutes. A blocked request
may have no thread event. Choose project and plugin IDs to build scope
lists. The BB server reads personal rules from
`~/.config/ai-privacy-guard/bb.toml`. Preview synthetic JSON on stdin with
`privacy-guard bb-preview`. Keep rules disabled until the user approves.
Each rule requires matching project, plugin, boundary, operation, optional
delivery, category, prefix and suffix. Presets and value regexes are
alternatives. A rule for dispatch never implies an audit exception.
