---
name: privacy-filter
description: Review local AI Privacy Guard hook status and handle potential exposures in BB.
---

Use the Privacy tab to review suspected events and inspect project hooks.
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
