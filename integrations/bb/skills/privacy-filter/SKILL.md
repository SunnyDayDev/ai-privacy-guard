---
name: privacy-filter
description: Review local AI Privacy Guard hook status and handle potential exposures in BB.
---

Use the Privacy tab to review suspected events and inspect project hooks.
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

For repeated false positives, inspect effective profiles and ignore counts
with `privacy-guard git policy` in the project root. Personal settings live
in `~/.config/ai-privacy-guard/config.toml`. Shared `[ignore]` and `[profiles]`
sections in `.ai-privacy-guard.toml` require exact local trust by default.
BB uses the current ready primary-host worktree, otherwise server defaults.
Use Scan session history after policy changes. Keep approval with the user.
