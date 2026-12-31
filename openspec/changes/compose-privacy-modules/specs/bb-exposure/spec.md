## ADDED Requirements

### Requirement: Withhold context without all neighboring ranges

BB MUST keep the selected occurrence available for review without sharing surrounding content when the masking set is incomplete.

#### Scenario: A strategy or exception removed neighbors

- **WHEN** a strategy indicates withheld context or a scoped exception removes a Finding and another Finding remains on that event
- **THEN** retain only the surviving occurrences in the report and mark the event unavailable for masked usage
- **AND** adopted capture of new evidence includes the matched value with no surrounding text
- **AND** preserve this restriction on adoption and on updates to adopted reports, including when a page omits previous restrictions
- **AND** never use report updates to undo a restriction established by cleanup
