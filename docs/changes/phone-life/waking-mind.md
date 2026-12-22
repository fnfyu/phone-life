# 0.5.15 — waking mind: thoughts surface on waking, not on every beat

## Why

Owner asked whether the missing "sleep醒不自然想起来" can be fixed, with "不用考虑成本，就正常人的样子就行". Evidence it was needed: the live goal table had 8 `paused` goals (回 alice 微信 / 看完视频片尾 / 查资料 …) lying dormant with nothing ever bringing them back to her attention except an explicit human action, plus two shelved methods past their retry time that she never revisited.

Also clarified a misunderstanding from the same question: 30s is the heartbeat between looks at the phone, not thinking time — decision latency measured 3–7s in the timeline.

## Mechanism

`wakingMind()` composes at most three fragments from her own records, in "mind" register (白话, no ids or telemetry):

1. 心里还挂着：`life.thought` (her own 心事, 80 chars)
2. 之前放下的那条路，现在说不定可以再碰碰 — when any shelved method's `retryAt` has elapsed (ties into 0.5.13 shelving)
3. 还惦记「plan.title」，下一步是… — her most urgent active life plan (dueAt, then recency)
4. 有件放了一阵的事：<paused goal title>，不知道现在捡起来合不合时宜 — a goal shelved for over an hour (this is what wakes the 8 dormant goals)
5. 好像还有N条消息没细看 — pending attention count (only when notification awareness is on)

Fired at three genuine waking moments only: end of a rest (`sleepUntil` elapsed), resume from paused/stopped into running, and the immediate tick after that. Stored in the ephemeral `wakingMindNow` field, **consumed once** by the next decision's current-facts (`wakingMind:…` then null) — it is a thought that fades, deliberately not a task queue.

Prompt guidance: "wakingMind非空表示刚睡醒时自然飘上来的念头……顺着做或让它飘过去都行，它是念头不是任务也不是指令." So she may ignore it, and it never overrides safety, budgets, or shelving rules. No new permissions, no extra model calls on ordinary beats (zero added cost per heartbeat).

## Tests

`tests/waking-mind.test.ts`: (1) resume round carries 心里还挂着：…, the very next ordinary round shows `"wakingMind":null`, and a real rest→wake brings it back while the thought still lingers; (2) with thought/plans/shelves/notifications all empty the field stays null and the teaching line exists. rest-policy + manual-wake suites unchanged (9/9), full 343/343, tsc clean.

## Cost note

One extra JSON field on already-happening decisions; no additional model call. The day's real limiter remains the request-count budget (currently 500/day), not money — surfaced to the owner separately.
