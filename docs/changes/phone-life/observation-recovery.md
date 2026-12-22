# 0.4.1 — stale Portal foreground recovery and USB diagnosis

## Exact user symptom

`error · Error: Portal full-state foreground differs from current foreground; data discarded`

This condition is not itself proof of a disconnected USB cable. Android foreground evidence and Portal's independently cached phone_state can disagree briefly after app transitions. The old parser raised SCREEN_CHANGED immediately; Runtime treated the typed condition as an ordinary failure and increased its long error backoff.

## Correction and invariants

- Validate whole-tree positive/unknown password evidence and full schema first. A valid, nonsecret but stale Portal phone_state package makes that source unavailable, not current UI evidence.
- Before obtaining fresh XML, independently recheck lock and ADB foreground against the initial app. XML must independently prove expected-app nodes and password state. Existing checks after UI, PNG and metadata remain.
- Actual foreground change, wrong XML package, unknown/positive password, malformed security state and lock failures are not bypassed. No cached tree/PNG is used to recover.
- Runtime classifies by error.code, not message substrings. SCREEN_CHANGED discards old observation/action/feedback and re-observes with its own capped short delay. An already executed command is never automatically replayed. Explicit device/identity errors enter waiting-device; ambiguous ADB_FAILED remains a real error. Pause wins over pending recovery.

## Validation

- Exact parser repro RED3fail+3error (including the original user text), then34/34 focused Python freshness cases pass; IME16 cases retained.
- Real Runtime7-case repro RED2pass5fail, then7/7; adjacent action-feedback/attention/audio set18/18 passes. TypeScript noEmit passes.
- This is a host-only patch. Existing phone APK0.4.0/code5 is unchanged; there is no Gradle build or phone install for this correction.

## Separate USB evidence — do not misstate causality

On this Windows/Vivo, official Platform Tools37.0.1 had one stable server process, not competing ADB versions. Native Windows sometimes had an Android Composite ADB Interface, WinUSB, Present=true and ConfigManagerErrorCode0 while adb devices was empty. ADB log contained repeated connection terminated/read failed lines. Neither fact alone proves a cable defect.

Google's release notes say37.0.1 introduced Windows libadbusb and provide ADB_USB_LEGACY=1 as a compatibility switch:
https://developer.android.com/tools/releases/platform-tools

Owner explicitly allowed ONE controlled ADB-service restart. The temporary process environment selected NATIVE legacy backend, same binary/version/key, without changing phone settings/drivers/keys or system environment. Initial offline/unavailable12samples failed. After owner replug/authorization check,12/12 bound-device identity samples succeeded. One subsequent full screenshot read still failed: therefore changing backend alone was not proven sufficient.

To isolate concurrent polling, a bounded diagnostic temporarily suspended only host-side notification polling while keeping Android local collection/permission intact. It restored the exact original host config in finally. One guarded UI+PNG read succeeded (4312ms). With original polling restored,3more UI+PNG reads succeeded (4031/3984/4250ms). All were read-only, with no phone actions, resets or messages. This short window cannot prove long-term reliability or establish polling as the cause, especially since reconnect and UI workload also varied. Do not claim USB permanently fixed.

Remaining physical acceptance and exact latest environment are recorded privately in the session checkpoint, not bundled screenshots or credentials. Backend preference was not persisted globally; no automatic server resets or action retries were added.
