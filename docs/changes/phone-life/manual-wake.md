# 0.5.2 — explicit manual wake, not an immediate return to long sleep

## Symptom and tight reproduction

Live history showed a rest decision at 15:03 UTC with wakeAt 23:03 UTC, then after the owner's wake another rest at 15:10 with wakeAt 23:10. The timer had been cleared, but the same brain saw no explicit owner-wake intent and chose another eight-hour rest.

`tsx --test tests/manual-wake.test.ts` reproduces the real Runtime.wake → Runtime.tick path without a phone or real model. Initially the eight-hour result persisted for 28,799,972 ms after wake. A second deterministic case also showed an already pending pre-wake model decision could restore long sleep.

## Fix

- Explicit wake uses the existing control transition to cancel the old operation/advance its epoch and resume under existing checks.
- Persist a manualWake marker with the owner-wake timestamp and a fixed ten-minute expiry, and record a manual-wake event.
- Supply only an active marker to the same brain, with a clear instruction to continue activity or companionship, not immediately repeat the old bedtime plan. No second brain or forced phone action.
- Cap voluntary rest proposals at 60 seconds during that window; record manual-wake-rest-shortened and display the actual short-wait reason. Original model reason stays in the decision event.
- The window is not renewed by short rests. When it expires, normal long voluntary rests are possible again. Pause/stop/takeover/emergency clear the marker. Automatic notification wake does not create manual intent. Device, credential, permission, temperature and budget restrictions are unchanged.
- Existing forced cooldown/max-active waits remain separate; this only bounds the model's voluntary rest output.

## Validation

Four isolated regressions pass: sleeping wake then eight-hour proposal, wake from paused plus expiry, pause cancelling wake, and stale model output after a new wake. Nineteen adjacent scheduler/lifecycle/attention/audio cases also passed, as did TypeScript noEmit. No real phone operation or billable model request was needed.

## Why it happened / prevention

A scheduler timer reset is not the same as conveying a new owner intent to the decision brain. Keep the manual intent and its short bounded scheduling consequence explicit, and test both at the public wake/tick boundary. Do not cap all autonomous rest globally or force meaningless phone input as a substitute for intent.
