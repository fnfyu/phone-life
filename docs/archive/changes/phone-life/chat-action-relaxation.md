# 0.5.5 — owner-authorized relaxation of chat interaction gates

## Request

Owner explicitly confirmed they handle safety on the phone side and asked to remove QQ/WeChat interaction restrictions, including falling back to screenshot+coordinate taps when controls are unreadable, and to lift other such gates.

## Change (src/safety.ts)

- Removed the blanket ban on coordinate-only taps in chat packages (`QQ/微信不接受未关联可见控件的截图坐标点击`). Chat packages now follow the same rule as all apps: readable control → resolved tap; no control → screenshot-coordinate fallback with `allowVisualActions`.
- Removed the hard block on tapping controls labeled 发送 / unlabeled bottom-right chat buttons; a send-labeled tap proceeds when `allowAutoMessages` is on (already enabled by owner) and only requests the existing one-time approval when that switch is off.
- Key actions: with `everydayActions` on, all fixed keys (enter/dpad_center/backspace/etc.) dispatch without per-press approval, including in chat. Power stays one-time approval (lockout risk, not content risk).
- `send_chat` keeps its recipient-verified pipeline unchanged; relaxation covers taps/keys, not fabricated receipts.

## Retained floors (stated, not assumed)

- Password/credential controls remain non-delegated (isCredentialControl / hasCredentialInput / privateEntry).
- Payment/amount surfaces still one-time approval; deny/sensitive app lists still apply.
Removing these needs a further explicit owner instruction; not done here.

## Tests

- capability-switches chat-tap expectations now assert auto-message-switch semantics (allowed with switch on, approval when off).
- visual-coordinate-target: blank-area coordinate tap allowed; no-screenshot coordinate tap still approval-gated; money/credential-labeled send text still blocked.
- everyday-actions/messaging-policy: send-button taps allowed; credential field block unchanged.
- Two stale assertions unrelated to this change aligned: action-observation uses a bare coordinate tap so the post-action feedback-frame capture path stays exercised; life-loop expects the 20s device-preparation cache (prepares=1 across adjacent rounds).
- tsc clean; full suite 330 pass / 0 fail / 11 skipped.

## Deployment

Host-only 0.5.5 tgz/zip via pack.mjs --host-only; phone APK unchanged. Running process keeps old rules until a full DSH exit (tray included) and reopen.
