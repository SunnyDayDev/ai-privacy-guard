## MODIFIED Requirements

### Requirement: Review BB false positives

The user MUST be able to override a single inspected submission in block mode and suppress or restore a recorded finding.

#### Scenario: User explicitly sends a benign example

- **WHEN** the user submits a draft through this plugin's one-time send action
- **THEN** the BB guard permits this submission only and suppresses matching user input when recorded
- **AND** the same text in a tool result or a later ordinary send has no exemption
- **AND** an incomplete required inspection cannot be overridden

#### Scenario: Keep one-time sends separate from automatic reviews

- **WHEN** a reviewer sends an ordinary finding mention with a one-time override
- **THEN** the normal inspection and one-time send rules apply
- **AND** the override cannot authorize a scoped Explain or Explain all request or dismiss the source finding

#### Scenario: Dismiss a recorded finding

- **WHEN** the user marks a finding as not secret
- **THEN** it remains in Suppressed across scans and contributes no badge or header alert
- **AND** restoring it returns it to the active list

#### Scenario: Dismiss or restore a group of repeated findings

- **WHEN** a reviewer acts on a collapsed group of repeated findings
- **THEN** the button shows the number of occurrences and changes only those in that group in the selected tab
- **AND** expanding the code keeps the group action with individual dismissal or restoration available through a compact menu

#### Scenario: Repeat a dismissed value

- **WHEN** a new occurrence matches a value marked as not secret in the same thread
- **THEN** it joins Suppressed without an alert while a matching dismissal remains in the report
- **AND** existing active occurrences and individual restores stay active across history scans
- **AND** restoring the last matching dismissal returns future occurrences to normal review
- **AND** one-time submissions, failed inspections and findings without comparable values cannot suppress repeats
- **AND** dispatch checks and other threads remain independent
