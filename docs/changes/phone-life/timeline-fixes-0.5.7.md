# 0.5.7 — five timeline-driven fixes

## Evidence base (read-only event DB analysis, 4736 events)

- 133 attempts: VERIFIED 13 (10%), ACKNOWLEDGED_OUTCOME_UNKNOWN 110; `INPUT_NOT_FOCUSED`/`INPUT_VISUAL_PROOF_REQUIRED` 14; 2601/2621 phone-attention events on 10-20 were `added=0,gap=true` poll echoes; `无法确认旧设备进程树已终止` appeared twice; `experience-learning-rejected` ×8 all '学习需要真实经验事件ID' (fabricated evidence ids).

## Changes

1. **No-effect tap marking** (`execution-progress.ts observe`): when a tap's before/after fingerprint AND visualFingerprint are identical, `verification` gets an explicit no-effect hint and the `execution-observed` event carries `noEffect:true`. Progress values are unchanged on purpose: the original plan ("label navigation-arrived as VERIFIED") was rejected during implementation — identical-screen pixels are a negative signal, not positive arrival evidence, and faking VERIFIED would poison the stagnation-blocking rule that counts `progress!=='unknown'` as measurable progress. Covered by a runtime-seam test.
2. **Canvas chat one-append** (`semantic_input._compose`): when the only positive focus proof is an OS IME node (self-drawn WeChat/QQ editor, Portal IME transport, no readable text candidates), exactly one Portal append is allowed instead of `needs-draft-proof`; ack-without-readable-draft returns `input-acknowledged, verified:false, requiresVisualVerification:true, automaticRetryAllowed:false`. Password/numeric/ambiguous/activity-guarded cases and the own-IME native path keep their stricter probes. Two old tests updated to the new relaxation semantics; 28/28 pass.
3. **Gap coalescing** (`attention.ts`): `phone-attention` now writes on real arrivals immediately; pure gap polls coalesce to one event per 10 minutes with an internal counter (`attentionGapNotice`). Runtime wake-on-count behavior untouched (attention array still drains to the same brain).
4. **Controller recovery** (`controller.ts start`): `terminationUncertain` now only blocks while the child is still registered; once the exit listener has cleared `child`, the flag resets and the next call spawns fresh. No automatic process kills beyond the existing tree-kill attempt.
5. **Evidence-ID hard constraint** (prompt): learning.evidence may only copy integer eventId/resultEventId values literally listed in this round's experience data; the 8-rejection fabricating loop should stop at the source.

## Validation

- tsc clean; full TS suite 331→332 pass / 0 fail (one new case added); Python controller suite 220/222 (two errors are this machine's missing optional `fitz` PDF dependency, pre-existing and unrelated).
- Host-only packaging; phone APK unchanged; live load needs full DSH restart.

## Honest limitations

No-effect hints and one-append still cannot prove delivery inside self-drawn canvases — the brain must screenshot-verify. Gap coalescing does not fix the underlying stream churn (a resident Clash notification re-registering streams); it stops the log flood only. The taskkill recovery depends on Windows eventually reporting the child exit.
