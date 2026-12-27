# Verified ordinary-editor input module (additional owner-authorized update)

## Evidence and authorization

0.5.0 is installed (phone code6) and live. Its one consolidated build/install is complete. On Vivo V1986A/Android12, actual WeChat File Transfer Assistant is visibly empty and focused, but Portal/full XML exposes only a root plus positive raw IME focus. The existing native Accessibility input guard also returns input_not_focused. Production semantic-input correctly refuses needs-draft-proof without writing. Do not remove that protection or infer empty draft from synthetic text=''.

Owner explicitly authorized a further narrowly scoped dedicated input method and **one additional consolidated native build/install after regression**, with manual owner enabling/selection. No automatic switching, permissions, microphone use, networking, persistent input logs, unknown draft clearing, sending/Enter, credential handling, model/budget change. Real compatibility remains unproven until phone acceptance. Direct user task continues; automatic goal service is paused, objective revision21 records this exception.

## Module and agreed seams

Keep Runtime semanticInput interface unchanged. Native module owns normal-editor eligibility, proof freshness, current InputConnection, snapshot completeness, idempotency and commit outcomes. Python adapter performs fresh UI/focus checks and chooses the selected input method's transport; it never fills unknown drafts or falls back after uncertain dispatch. Native state has an actual Android InputConnection adapter and hardware-free fake adapter; test through its interface, not private introspection. Existing accepted external seams remain Runtime.tick + fake device/model ports, Controller.dispatch semantic-input, plugin RPC + stores. Existing pure-Java harness pattern supports native logic.

## Wire interface — shell-only existing GestureContentProvider

Existing INJECT_EVENTS + SHELL_UID gate must protect new methods unchanged. Do not expose another listener/socket.

- `ime_status`, payload `{}`: `{status:'completed', protocolVersion:1, selected:boolean, connected:boolean, active:boolean, supportsDraftProbe:true}`; no draft content.
- `ime_probe`, payload `{package:'com.tencent.mm'|'com.tencent.mobileqq'}`: on positive complete ordinary editor return `{status:'ready', source:'phone-life-input-connection', package, snapshotId, sessionId, draft:string, complete:true, selectionStart:int, selectionEnd:int}`. Snapshot is bounded (<=4096 UTF-16 units), short-lived (5s monotonic), opaque proof generated only by native. No draft fields on failure. Other statuses include `ime-not-selected`, `needs-focus`, `private-editor-refused`, `draft-unavailable`, `draft-too-large`, `stale-proof`, `busy`.
- `ime_compose`, payload `{package, snapshotId, requestId, text}`. Snapshot binds native session generation, connection/ordinary metadata, full draft digest and selection. Caller does not invent a trusted draft proof or select arbitrary native operations. Text nonempty, <=4096 UTF-16 units and <=16384 UTF-8 bytes, no controls. RequestId UUID generated in controller for this logical attempt, never by the decision model.

Result has `status`, `source:'phone-life-input-connection'`, and `execution:{phase:'not-dispatched'|'command-acknowledged'|'outcome-unverified',inputAcknowledged:boolean,postObservationAvailable:boolean,verified:boolean,focusAttempted:false,textAttempted:boolean}`. No delivered/sent claim. Successful readback exact text + unchanged generation -> `text-visible`, verified:true. A known exact already-present whole draft -> `already-present`, verified:true, textAttempted:false. Other nonempty/conflicting draft -> `draft-conflict`, no write. Missing/partial/unreadable/stale/moved editor -> refusal, no write. InputConnection acknowledgement without exact readback -> `input-acknowledged`, verified:false. Commit exception/unknown or session change after attempted write -> `input-outcome-unverified`, phase outcome-unverified, no retry. Do not return draft bodies from compose failures or log them.

## Native invariants

1. Own IME component `com.dsh.phonelife.voice/.PhoneLifeInputMethodService` (also full expanded component string). Android BIND_INPUT_METHOD manifest permission; default false. OnStartInput/onFinishInput/onDestroy invalidate proofs/generation, never read contents automatically. Minimal input view explains guarded remote composing and offers owner-only system keyboard picker. No Enter/send/microphone/automatic switching actions.
2. Only explicit probe/compose for QQ or WeChat, same current EditorInfo package. Require own IME actually selected, current active InputConnection, unlocked device, ordinary text variation and non-private hints. Reject password/visible/web/number password and phone/email/number fields BEFORE any text read. No global field history. Any credential-like draft discovered in an otherwise ordinary editor stays device-side and yields refusal; no body logging/export.
3. Complete extracted text only: startOffset0, no partial fragment, valid full selection, explicit field-end/prefix/suffix verification using current connection. Null/ambiguous/partial/truncated data is unknown, never empty. No clear, deleteSurroundingText or setSelection to replace unknown content.
4. Proof cache bounded/TTL5s, stores digests/selection/generation not long-lived draft history. Before one commit re-read current ordinary field and recheck exact proof/session/draft/selection; changed state refuses. Only empty draft can be filled; exact requested whole draft is already-present (no write); other draft conflicts.
5. Mark request attempted BEFORE commitText exactly once. Keep bounded request result/digest ledger so repeated same request returns stored result and different payload same ID conflicts; a transport timeout or exception must not trigger another write. Never call arbitrary key events or performEditorAction. No automatic retry if commit false/throws or acknowledgement uncertain.
6. Marshal to IME main handler with deadline. A queued command that times out before execution must not later type. Snapshot reads returning after deadline must not lead to a write. InputConnection/native work can be unabortable: report uncertainty after attempted commit, do not promise atomicity with unrelated app navigation/receiver identity. Native text binding is not account/send authorization.

## Host adapter

Recognize own IME in raw IME-focus parser separately from PORTAL_IMES. Keep Portal transport's selected-IME whitelist Portal-only. Existing Portal behavior remains: unknown synthetic draft refused. When own IME selected and native draft probe ready, use probe/compose for both visible and synthetic ordinary message editors. Keep existing screenshot/UI/package/focus checks and semantic send gates unchanged. No caller paths, model route, budget, image controls or guessed input targets.

Validate native result provenance/shape and fail before dispatch on unavailable probe. Full draft equal requested -> already-present; any other nonempty draft refuses. Recheck freshness before mutation; use opaque snapshot immediately. A native commit unknown must preserve textAttempted/outcome-unverified. No Portal/ADB/accessibility fallback after any native attempted write. Current controller semantic-input request/result interface remains the public seam.

Manual setup entry `bridge-settings` may add page `input`; activity only explains and opens standard Android input-method settings/picker on owner click. Never execute settings put, ime enable/set, unattended permission click or replace Portal. Parent owns host TS bridge-settings unions/tool description and Runtime already-present behavior. Native owner owns Java/provider/manifest/resource/activity. Python owner owns controller semantic/IME parser/bridge-settings page + Python tests. No agents run Gradle, install or phone commands; parent consolidates once.

## Required regression examples

- Ordinary empty QQ/WeChat field -> one commit and exact readback; no send/key action.
- Password/credential metadata -> no draft read or write; unknown/partial text -> no commit.
- Nonempty draft conflict, moved selection, changed generation/package, stale proof/deadline -> no commit.
- Acknowledged-but-unverified and throwing commit -> uncertainty, replay cannot call commit twice.
- Repeated request after lost response returns same result; request ID collision different payload refuses.
- Already-present exact whole draft -> verified local state with no dispatch; Runtime must not misclassify as needs-focus or acknowledged delivery.
- Own IME missing/not selected -> explicit manual setup status; no automatic enabling/switching or legacy fallback.
- Portal legacy known-draft behavior retained; title-only send/account guard remains strict.
