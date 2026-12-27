# 0.5.11 — stuck means keep running and ask the owner, never self-pause

## Ownership of the pause (user question answered)

The "能力缺口…该方法已封存…已暂停以避免预算风暴" halt is the system circuit-breaker (ExecutionProgress.assess → `halt:true` → runtime `control('paused')`), not the companion's own choice; the long 已尝试 text is her own decision reasons stitched by the blocker. Per owner directive she must never pause herself: keep running, and when stuck open QQ and ask.

## Change

`runtime.ts` capability-gap/halt branch: no `control('paused')`; persist `stuckNotice {at,until+10min,reason:redact(assessment.reason),alternatives}`, phase stays `running`, friendly banner "这条路已封存；先换别的活动，或开QQ跟主人说清楚卡在哪；保持运行，不自我暂停", delay=30s (storm throttle replaces the pause). Blocked methods remain refused/not dispatched; `execution-capability-gap` event still recorded. Prompt + current-facts JSON gain `stuckNotice` with guidance: pick a genuinely different activity/entry, or launch QQ and tell the owner the blocker and wait; never retry sealed methods.

Retained hard stops (unchanged): budget exhausted → budget-paused; device offline → waiting-device; payment/credentials approval; manual owner pause/stop/takeover.

## Tests

Three prior tests expected self-pause and were moved to the new semantics: alternating blocked methods / semantic stagnation 4th proposal / repeated uncertain input all keep `mode()==='running'`, dispatch still refused (`writes` counts unchanged), and `stuckNotice` carries the technical reason (`能力缺口…已尝试` / `禁止重复|核对`) while the visible banner matches 保持运行/换别的活动. 336/336 TS suite, tsc clean.

## Deployment

Host-only 0.5.11; phone APK unchanged; needs DSH full restart to load.
