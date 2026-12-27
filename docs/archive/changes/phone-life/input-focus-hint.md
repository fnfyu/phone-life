# 0.5.10 — plain-language focus hint for refused input

## Ask

Owner noticed the runtime banner "文字未派发：输入框焦点或编辑条件尚未确认…" and asked whether the companion herself is told to tap the input bar first. Before this change she received only machine evidence (`NOT_DISPATCHED` + `errorCode=INPUT_NOT_FOCUSED` in attempts) with no plain next-step guidance.

## Change

- On the INPUT_*/SEND_PROOF refusal path, persist `lastInputHint {at,until(+10min),kind:focus|send,text:<白话>}` alongside the existing event/reason.
- Feed it as `inputHint` in the next decision's current-facts JSON (null when absent/expired), plus one prompt line explaining it is not a failure and must not be blindly replayed.
- Clear the hint when a text/compose_text/send_chat command is actually acknowledged as dispatched (normal acknowledgement path only; no replay semantics changed).
- The hint is advisory context; verification, no-replay and capability gates are untouched.

## Tests

`tests/input-focus-hint.test.ts` drives the public Runtime seam with an unfocused editor whose execute throws INPUT_NOT_FOCUSED: (1) next prompt contains "先照着当前画面点一下输入栏" with NOT_DISPATCHED recorded; (2) after the focus succeeds and the write dispatches, the following prompt shows `"inputHint":null` and the stored hint is cleared. 6/6 with manual-wake, 336/336 full TS suite, tsc clean.

## Deployment

Host-only 0.5.10; APK unchanged; live load requires full DSH restart.
