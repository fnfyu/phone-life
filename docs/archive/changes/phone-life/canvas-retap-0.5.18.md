# 0.5.18 — canvas send re-tap allowed (uncertain-repeat guard exempts visual taps)

## Observed (owner timeline, 10:34–10:53)

1. compose_text via semantic bridge SUCCEEDS — draft "好嘞，那我先琢磨下改成什么~" in the editor (10:34:02).
2. send_chat command refused twice (CHAT_SCOPE_CHANGED) — canvas has no control tree, structural dead end (10:34:45/10:35:52).
3. Guided by 0.5.17 she takes the human route: tap (968,2214) "send" — but the soft keyboard is up, the tap lands on keys (10:51:55). Pixels change → navigation-changed, outcome UNKNOWN.
4. She re-reads: "上一轮那一下其实点在了弹出的键盘上…键盘收起了，按当前截图再点一次真正的发送键" (10:53:08) — textbook human correction.
5. uncertain-repeat guard vetoes BOTH follow-ups (10:53:10/10:53:38). Root bug: sensitiveRepeat coordinate taps in the bottom 30% of chat packages use `payload(text)=hash(composer text)`. Canvas editors are invisible in the tree, so the hash is of the *un-empty draft* — until the message is sent, every re-tap hashes the same → forever "duplicate".

## Fix

`execution-progress.assess`: when the only signal is an earlier DISPATCH_OUTCOME_UNKNOWN / ACKNOWLEDGED_OUTCOME_UNKNOWN sensitive attempt, a **coordinate `tap`/`long_press`** is allowed to re-dispatch — these actions ARE the visual verification channel (her eyes check the chat log; the machine cannot). Command replays (`text`, `compose_text`, `send_chat`, `asset_share`) keep the guard untouched. No-replay of *typed content* is unaffected: re-inserting the same text is still refused; the draft already in the editor path (`already-present`) still refuses a second typing.

Convergence without the guard: 0.5.17 prompt already teaches "点一次，回读聊天记录确认；仍不确定就停下告诉主人，不要反复点". The capability-gap shelf (0.5.13) still catches a same-point tap that produces zero change twice — a truly dead position shelves itself, she must move to a new coordinate/page (which is exactly what the keyboard-dismissed screen is).

## Tests

`tests/send-tap-retry.test.ts`: canvas WeChat, fixed send point, first tap dispatches (sensitiveRepeat true, stage UNKNOWN), second same-target tap after a fresh observation dispatches, no execution-repeat-prevented. Full TS suite 345/345, tsc clean.

## Honesty note

A double-send becomes *possible* in one narrow pattern: she taps send, it actually worked, but she misreads the screen and taps the same area again with no visible change. Mitigations already in place: changed-pixel navigation progress (a successful send empties the draft → pixels change → first-attempt is progress, and a second tap on the now-empty composer area is a different method point/page after the shelf logic), plus her read-back discipline. Accepted as the price of not permanently wedging the human route.
