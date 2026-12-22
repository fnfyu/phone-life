# 0.5.13 — shelving with reopen instead of permanent method bans

## Why

Owner challenged the sealed-method design: "人类觉得这条路不行过几天可能也会再这样试几次，但是会有记忆试了多少次了，不能直接把这个封了，不让试吧。" The old rule (two no-progress attempts ⇒ the method key stays in `executionBlockedMethods` forever) is a permanent blacklist that never relaxes, so her persistence died at the second failure even though UIs and permissions change over time.

## Design — shelf, not prison

`ExecutionProgress.assess` capability-gap path rewritten:

- Blocked entry consulted first. If `retryAt` is in the future: refused (unchanged anti-storm behaviour), still bumping `proposalCount`. If `retryAt` elapsed **or missing** (legacy pre-0.5.13 rows): the method is removed from the shelf and its key stamped into `methodReopen {key:at}` — one fresh trial round granted.
- New shelf decision counts only attempts at/after the reopen stamp: two fresh no-progress attempts shelf again. `failCount` (cumulative across reopen rounds, persisted in `methodShelfState`, capped 300 keys) drives exponential shelf length `min(7d, 30min·4^(floor(failCount/2)−1))`: ≈30m → 2h → 8h → 1.3d → 5.3d → 7d. Never permanent.
- Shelf reason is plain language with memory: "已尝试…累计N次没有可测进展…先搁到 <时间>，不是永久封死；到期后可以再试一轮看看界面或权限变没变，现在先换真正不同的入口或其它活动，也可以开QQ把卡点讲给主人".
- `halt` (self-pause trigger) stays false on this path — consistent with 0.5.11 "never self-pause". Budget storm protection now = shelf window refusal + 30s running delay, not mode change.

## Compatibility & migration

- `BlockedMethod` gains optional `failCount`/`retryAt`; old rows (live DB had two with no `retryAt`) take the missing-retryAt branch ⇒ exactly one reopen round on first encounter — verified by the migration assertion in tests.
- No schema change: three new JSON kv keys (`methodShelfState`, `methodReopen`, updated `executionBlockedMethods`), all compacted with the store.
- Prompt line and runtime banner reworded 封存→搁置 (0.5.12 prompt wording for blockedMethods updated).
- Sensitive-repeat (typed text/send replay) guard untouched: replay protection is about not double-sending, not about the shelf.

## Tests

`tests/method-shelving.test.ts` (2 cases, seeds attempts through the real `describe()` so identity keys match): (1) two failures ⇒ refused, `halt` false, failCount=2, retryAt≈+30m, non-permanent wording, refused within window, different method unaffected; (2) expired shelf ⇒ allowed, single post-reopen failure still allowed, second shelf failCount=4 with ≈2h expiry and 累计4次 wording, legacy no-retryAt rows reopen once. Execution-progress suite (21) passes unchanged; full 341/341 (11 opt-in skips), tsc clean.
