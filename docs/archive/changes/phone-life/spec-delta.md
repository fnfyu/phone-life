# ADDED

### Requirement: one persistent decision brain
#### Scenario: browser closed
- WHEN operator closes the Web document without stopping the DSH backend
- THEN host-owned bounded scheduler continues under saved authorization and budgets.

### Requirement: fail-closed interaction
#### Scenario: unknown UI target
- WHEN target action cannot be established as permitted
- THEN execution is denied and may create an expiring observation-bound single-use request; no reply is never consent.

### Requirement: authoritative manual controls
#### Scenario: emergency stop
- WHEN operator stops through native panel or DSH tool
- THEN state epoch changes, cancellable work aborts, controller terminates and future autonomy remains blocked across restart until explicit resume.

### Requirement: memory and goals
#### Scenario: restart or temporary human goal
- WHEN backend restarts or a temporary human goal ends
- THEN persisted experiences and unfinished goals remain available; prior autonomous activity can resume without overwriting the human goal record.

### Requirement: explicit visual transport
#### Scenario: host image attachments would persist
- WHEN ephemeral screenshot cannot use the existing host image path
- THEN no screenshot is silently persisted; optional separately configured service requires explicit user consent and billed capability probe before image requests.

### Requirement: honest evidence
#### Scenario: real device unavailable
- WHEN automated fixture tests pass without a connected Android device
- THEN report describes automated proof only and real-device acceptance remains unverified.
