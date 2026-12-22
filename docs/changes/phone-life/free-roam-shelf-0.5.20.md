# 0.5.20 — free life also skips the shelf/fuse machinery

## Ask

Owner, after seeing a capability-gap shelf event while she was fumbling WeChat's profile page: "那我们现在冻结v5.13版本这一套能关嘛，我想了想还是让他自己来吧 … 这个整个都不要了。" The 0.5.13 shelving (and its 0.5.11/0.5.18 relaxations) is still the system deciding "this route is dead" on her behalf. In free-roam that contradicts the whole premise — the owner wants HER judging routes, screen readback after screen readback, consequences on him.

## Change

- `ExecutionProgress.assess`: first line under freeRoam returns `{allowed:true}` — shelf lookup, no-progress counting, capability-gap events, uncertain-repeat and already-present guards all bypassed. The shelf machinery stays fully intact when freeRoam is off (rollback = flip the switch).
- `ExecutionProgress.freeContext()`: the decision context's executionProgress becomes `{attempts:[],blockedMethods:[],interpretation:'自由生活模式：没有搁置清单与熔断…'}` — she can't even see stale shelf rows (old stored blockedMethods from before free-roam become invisible; they remain on disk should freeRoam ever be disabled).
- Decision prompt sentence conditionally switches (template `${c.freeRoam?'…没有搁置清单也没有熔断：同一个地方想再试就再试，每一轮都以画面回读为准；结果由主人承担，不必因此问主人。':'<original blockedMethods paragraph>'}`) so under free life she's not told "开QQ把卡点讲给主人" as an escape hatch either — she owns the loop.
- runtime.ts current-facts: `executionProgress:c.freeRoam?this.executionProgress.freeContext():this.executionProgress.context()`.

## Kept (not policy, geometry/identity)

serial match, on-screen coordinate sanity, budget cap, Android system dialogs.

## Tests

free-roam-shelf.test.ts: 6 seeded dead attempts × 4 assess rounds all allowed, no blockedMethods rows, no capability-gap events, freeContext empty; normal mode still shelves after 2 (regression guard). Full suite 351/351, tsc clean.
