# 0.5.14 — humanity audit: shelving instead of sentencing everywhere

## Audit scope

Owner asked to hunt for more "permanent ban"-style machinery. Reviewed every hard rule in runtime/social/execution/memory:

| Mechanism | Verdict |
|---|---|
| Goal action-budget exhaustion → `abandoned` | **Not human** — twin of the permanent method seal. Fixed: → `paused` + `goal-budget-paused` event ("先搁下，想起还能捡起来"). The goal stays resumable by her (new goal with same intent) or owner (resume-goal UI). |
| 0.5.13 leftover prompt wording ("已封存/禁止再碰") | **Contradicts shelving**. Reworded: 搁着时别原地重复；到期允许再试一轮看看界面或权限变没变. |
| socialCooldown 60s / hourly 12 / quiet hours | Human-like restraint (no spam, sleeps-ish night). Keep. |
| battery<20% / temp>42°C cooling | Body limits. Keep. |
| budget exhaustion → budget-paused | "Out of money" — keep. |
| maxActiveMinutes → 60s micro-rest | Human fatigue break. Keep. |
| memory: episodic decay only when importance<0.3 AND >30d, events capped 20k, weekly consolidation | Matches forgetting curve. Keep. |
| inputHint 10min / stuckNotice 10min expiry | Already time-relaxing. Keep. |
| attention gap coalescing 1/10min | "Not checking the phone every 3s" — human. Keep. |

## Tests

`core.test.ts` budget-exhaustion case now asserts `paused` (not `abandoned`) with the autonomous goal restored; full suite 341/341, tsc clean.

## Compatibility

`abandoned` remains a valid model-chosen outcome (a person CAN give up) — only the machine-enforced budget kill was removed. Existing abandoned rows untouched. No schema change.
