## ADDED Requirements

### Requirement: Withhold context without all neighboring ranges

BB MUST keep the selected occurrence available for review without sharing surrounding content when the masking set is incomplete.

#### Scenario: A strategy or exception removed neighbors

- **WHEN** a strategy indicates withheld context or a scoped exception removes a Finding and another Finding remains on that event
- **THEN** retain only the surviving occurrences in the report and mark the event unavailable for masked usage
- **AND** adopted capture of new evidence includes the matched value with no surrounding text
- **AND** preserve this restriction on adoption and on updates to adopted reports, including when a page omits previous restrictions
- **AND** never use report updates to undo a restriction established by cleanup

### Requirement: Bind BB management to the adopted store

BB MUST verify the current encrypted vault against the thread owner before acting on that thread and keep ownership across changes of selection.

#### Scenario: Another store becomes active

- **WHEN** a thread belongs to vault A and the server selects encrypted vault B
- **THEN** reject adoption, backfill, cleanup preview and confirmation for the thread before acting, even with B's valid cleanup token
- **AND** keep the owner and both histories unchanged, without reverting to an event-based report
- **AND** a refresh after selecting A again can read the thread's original report
- **AND** a pending deletion stays bound to its original vault until that vault can accept it

#### Scenario: Select a plaintext store in BB

- **WHEN** the server selects a plaintext store, including one that has not been initialized
- **THEN** the vault panel explains that BB requires encrypted storage, offers refresh and shows no adoption, backfill, cleanup or reader actions
- **AND** no automatic fallback or transfer changes an adopted thread's ownership
