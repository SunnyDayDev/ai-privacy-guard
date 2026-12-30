## ADDED Requirements

### Requirement: Identify agent checks by purpose

Project and global setup MUST provide a descriptive status message for each Guard handler in Codex and Claude.

#### Scenario: Install named checks

- **WHEN** a user initializes Codex or Claude
- **THEN** UserPromptSubmit, PreToolUse and PostToolUse show the respective status messages `Privacy Guard · Checking prompt`, `Privacy Guard · Checking tool input` and `Privacy Guard · Checking tool output` on hosts that display them
- **AND** the messages contain no inspected data

#### Scenario: Upgrade an existing registration

- **WHEN** a registered Guard handler has no status message
- **THEN** status reports it as installed without editing the configuration
- **AND** init adds the message in place, preserving the command, options, other handlers and their order
- **AND** repeated init leaves the registration unchanged and never grants trust

#### Scenario: Keep a custom name

- **WHEN** a user changes only the status message of a registered handler
- **THEN** status still reports it as installed and init preserves its name without adding a second handler
- **AND** copying that name onto an unrelated command does not register Guard
