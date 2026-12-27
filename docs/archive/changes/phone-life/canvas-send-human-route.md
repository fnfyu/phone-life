# 0.5.17 — canvas chat send: teach the human route instead of "don't retry"

## What happened (owner-reported)

Timeline showed `send-needs-proof · CHAT_SCOPE_CHANGED` at 10:34:45 and 10:35:52. The draft itself SUCCEEDED: `compose_text` action-result 10:34:02 wrote "好嘞，那我先琢磨下改成什么~" into the input box via the semantic-input bridge. She then correctly deferred the actual send one round to re-verify recipient/draft, and BOTH send attempts were refused before dispatch.

## Root cause

`execute`'s send_chat gate (runtime.ts ~L192-203) demands control-tree evidence: `wechatCurrentConversationId` set by `observeChat` AND a `contact + verified + ui-account` identity whose fingerprint matches the current observation. WeChat chat pages are canvas-rendered: no UI tree (confirmed live: `ui-0 bounds 全 0`, `lastIdentity view=unknown`), so these conditions can NEVER be met on the very surfaces where real chatting happens. The command path is structurally dead for canvas chats. Her visual reading ("标题是 alice，草稿还在") is correctly classified as provisional — the gate was right to not upgrade a screen title into an account proof, but the fallback guidance ("不重试发送") pushed her toward giving up instead of the human route that is already permitted since 0.5.5/0.5.7: look at the screenshot, tap the send button by coordinate once, then read back the chat log.

## Change (guidance only — no gate loosened)

- refusal `reason` on the sendProof branch → "聊天发送命令缺控件级证据（微信画布页常拿不到）；若截图明确看到当前聊天标题、草稿和发送按钮，就按人的办法坐标点一次发送，再回读聊天记录确认，不是重放命令".
- `lastInputHint` send-kind text → plain-language "像人一样来：看清标题、草稿、发送按钮都在，就点发送按钮一次，然后看聊天记录里有没有出现这条；别把同一发送命令盲目重放".
- decision-prompt rule extended: send_chat 被拦 ≠ 不能发送; verify-then-tap-once-then-read-back; "仍不确定就停在这里告诉主人没把握，不要反复点".
- send_chat command gate itself UNCHANGED (recipient/draft/freshness evidence still required for the semantic command; no-replay preserved; payments still per-approval).

## Test

`tests/canvas-send-guidance.test.ts`: canvas WeChat, conversationId 'alice' not registered → NOT_DISPATCHED; asserts new reason, new hint text, and next prompt contains 坐标点发送一次/回读聊天记录确认/不要反复点. Full suite 344/344.

## Honest framing

The machine channel for canvas sends stays closed by design; the human channel (coordinate tap on the send button, allowed under allowVisualActions with send-label checks) is now the explicitly taught route. If she taps and the message appears in the log, delivery is confirmed visually — which is exactly how a person verifies it.
