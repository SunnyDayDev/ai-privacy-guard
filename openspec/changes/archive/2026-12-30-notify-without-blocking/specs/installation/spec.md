## MODIFIED Requirements

### Requirement: Respond to agent lifecycle events

Codex and Claude hooks MUST return host-specific JSON for the requested
event. An empty object indicates a completed check with no Findings. Stop, deny and replacement responses apply only in block mode.

#### Scenario: Inspect the event payload

- **WHEN** the hook receives a matching UserPromptSubmit, PreToolUse or PostToolUse event
- **THEN** inspection uses the prompt, tool input or tool response respectively
- **AND** the hook command exits 0 and communicates the host action in JSON even when inspection fails
- **AND** for structured tool data with no initial hits, inspection also checks decoded string values
- **AND** a missing required field, mismatched event or invalid JSON produces an incomplete inspection response distinct from a clean result

#### Scenario: Stop a prompt or tool invocation

- **WHEN** the hook finds a credential or cannot complete inspection before submission or tool execution
- **THEN** a prompt receives a block decision and Claude also receives a request to suppress the original prompt
- **AND** a PreToolUse response denies permission without including the input

#### Scenario: Handle a tool result after execution

- **WHEN** PostToolUse detects a credential or cannot complete inspection
- **THEN** Codex receives a block decision
- **AND** Claude receives replacement output for Bash and MCP tools and a stop request for other tools
- **AND** these responses cannot undo an exposure that already occurred

#### Scenario: Inspect structured MCP output

- **WHEN** a PostToolUse event contains a structured response with an escaped credential
- **THEN** a detected credential blocks the Codex response and Claude receives replacement output for an MCP tool
- **AND** a clean response produces an empty JSON object
- **AND** absent or null output is an incomplete inspection even when the arguments are available

### Requirement: Independent integrations

Setup MUST be idempotent and preserve unrelated hooks.

#### Scenario: Repeat installation

- **WHEN** a user initializes the same project twice
- **THEN** only one managed entry per event runs
- **AND** unrelated hook entries survive
- **AND** newly installed handlers follow existing handlers so their trust positions are preserved

#### Scenario: Old managed push hook

- **WHEN** a managed push hook lacks destination metadata
- **THEN** status identifies the hook as outdated without rewriting it
- **AND** BB offers an explicit update before a combined approval can be used
- **AND** the update preserves the existing chained hook

#### Scenario: An existing shell pre-push reads the ref updates

- **WHEN** a managed check accepts the push
- **THEN** the existing executable POSIX shell hook receives the original arguments and the full Git ref stream exactly once
- **AND** a failure of either check stops the push in block mode and notify preserves the chained hook’s own result
