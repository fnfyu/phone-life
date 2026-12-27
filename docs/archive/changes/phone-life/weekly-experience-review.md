# 0.5.12 — weekly experience reflection

## Why

Owner asked about human-like learning. Measured reality (read-only): 262 learnable trials, only 1 distilled procedure, 8 rejected learnings (fabricated evidence ids, fixed pre-0.5.11 by prompt constraint). Implicit negative learning (blockedMethods: "此路不通" she genuinely applies across days) works; explicit skill accumulation was missing because learn() only ever fires when the model volunteers it mid-task. Human learning consolidates during rest, not during action — hence a weekly reflection pass instead of nagging the decision prompt.

## Design

`reviewExperience` runs at the maintenance seam (after the daily maintainMemory success + compactLocal, before backup):
- once per 7 days (`experienceReviewAt`); deferral on failure (`experienceReviewDeferredUntil` +6h) that does NOT claim the week;
- source: `ExperienceMemory.reviewSource` — newest-first learnable trials since last review, capped 60, fields: eventId/package/action/status/verification/menu/after/effect conclusion (coordinates already excluded upstream);
- <12 learnable rows → record `experience-review-skipped`, claim the week (no spam of tiny histories);
- one summary-model call (same ask() budget/reservation/redaction path, jsonOnly=false prose channel — the array is JSON-parsed locally, never decision-validated);
- each proposal (max 3) passes an eventId whitelist from this digest, then the REAL learn() validator (steps, no coordinates, protected steps, confirmed/uncertain downgrade by latest verified evidence). Fabricated ids → `experience-learning-rejected` event, others still processed;
- outcome events: `experience-reviewed {sourceCount,proposals,learned}`. Procedures then flow into ordinary decision context via existing experience.recall context — no second brain, no new prompt surface beyond the weekly call itself.

## Tests (tests/experience-review.test.ts, 3 cases via public Runtime.tick)

- distil 3 proposals: 2 real learned (confirmed requires the latest cited trial verified — proven by adjusting fixture verification), 1 fabricated-evidence rejected with whitelist event; week claimed.
- thin history: no model call, skip event recorded, week claimed.
- failing review: 6h deferral, week NOT claimed, daily maintenanceDay still advanced independently.
Full TS suite 339/339 (11 opt-in skips), tsc clean.

## Cost & limits

One extra summary call per week (~2-4k input tokens) ≈ ¥0.005. Budget exhaustion during review propagates as ordinary budget-paused (unchanged semantics). Procedures remain reference prose: never executable scripts or permission grants. Reflection cannot invent evidence: ids whitelisted, learn() re-verifies. No live weekly cycle observed yet at install time (first run within ~7 days or immediately when trials already ≥12 and never reviewed).
