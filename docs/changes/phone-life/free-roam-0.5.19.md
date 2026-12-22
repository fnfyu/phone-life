# 0.5.19 — free-roam: the owner hands the phone over completely

## Ask

Owner, after the canvas-send saga: "政策怎么这么严格啊，人类探索手机有这么多要求吗？把这些政策全部去掉，全部！不管是什么副作用都承担，人类不就是这么过来的吗。" The gates were built to defend against an untrusted operator of someone's device; here the device is the owner's own, fully consented, and the gates only ever blocked HER exploring her own home.

## Design: one master switch `freeRoam` (default OFF)

Settings page: topmost row of 自主行动 group, risk-styled, with an explicit confirm dialog listing what falls away. Tool `configure-capabilities` accepts `freeRoam` boolean. Config normalize: `freeRoam===true`.

When ON, these application gates step aside (safety.ts single early-return after serial check):
- allowApps/denyApps scope, sensitiveApps masking, observedSensitivePackages → [] (screens over banking/credential surfaces are now observable)
- capability switches as PRE-CONDITIONS (everydayActions/allowVisualActions/allowAutoMessages/allowMediaSharing/allowVoice/installs/purchases/system-settings/destructive) — she simply acts
- credential-field typing/tapping refusal — she may attempt (owner bears consequences; Android itself still decides whether a paste/type into a password box works)
- per-action approvals (payment UI entry etc.) — no approval queue; Android's own system payment password / install confirmation dialogs still stand, and she must face them like a person does (system UI will not auto-consent because that consent is rendered by Android, not by us — she can tap "同意" like anyone, and the owner accepts that outcome)
- o.sensitive → waiting-approval stall in tick loop; !everydayActions → forced 5-min rest
- send_chat: conversation-binding / account-evidence / 30s-freshness evidence gates skipped; still requires current observation + semantic adapter; controller still verifies draft & send-button existence before tapping (it reports needs-*-proof honestly)
- social quiet hours / cooldown / hourly cap: canSend always true; policy events not generated

Kept no matter what:
- device serial & connection match (she can only ever touch THIS phone)
- coordinate sanity (on-screen), action schema validity
- daily model budget (money is not a policy she should burn blind)
- Android OS-level protections (payment passwords entered by owner's wallet app itself, system install confirmations at OS layer — those dialogs she can see and tap like a human does, but they are still enforced by Android, not silently by our plugin)
- truth discipline (no pretending things succeeded; learning evidence still verified)

Prompt addition (decision brain sees `settings.freeRoam=true`): "主人已把这台手机完全交给你……按你自己的判断生活，仍然诚实汇报、不装作已做成。"

## Owner's phone, owner's liability

The switch records owner intent: enabling in UI requires confirm text "确认由你承担全部后果并开启". Runtime snapshot/reason shows "自由生活模式" so the state is never silent.

## Tests

`tests/free-roam.test.ts` 4 cases: (1) classic mode still denies denylist/credential/scope taps; (2) free-roam allows denylist launch, credential typing, any key, coordinate without visual switch — while refusing out-of-screen coordinates and wrong serial; (3) quiet+cooldown+hourly lifted, normal mode hourly still bites; (4) observe masks empty under free-roam, normal still masks bank. Full suite 349/349 (incl. every pre-existing safety gate test untouched), tsc clean.

## Activation

Pack + install 0.5.19 (host+client). Owner instructs activation via phone_life configure-capabilities {freeRoam:true} (or settings page after restart). We apply it immediately as the owner's explicit command in this session.
