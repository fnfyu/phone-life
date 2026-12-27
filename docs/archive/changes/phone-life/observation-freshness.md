# 0.3.1 — timed observation and post-action visual feedback (host-only)

## Reproduced symptom

An action could change video pixels or show a transient popup while semantic controls stayed identical. Runtime read only controls after the action, recorded `changed:false` from a UI-only hash, and normally waited the configured30s before the next screenshot. The browser could keep a manually fetched old image even while background observations advanced.

Read-only Vivo launcher baseline: whole observation5453ms, uiautomator dump2453ms, screenshot command did not start until3687ms. No playback click was replayed to investigate this.

## Correction

- Prefer the **already installed** Portal read-only `state_full?filter=false` provider, with2s timeout and exact envelope/schema validation. Actual full state can be an object (or serialized JSON), with one root node (or a root list). Filtered state is never used for password evidence.
- Validate foreground and explicit boolean password flags on every node; positive password evidence blocks PNG, unknown security evidence fails closed. Unsupported/unavailable/empty Portal state falls back to a fresh XML dump, which must also prove password state. Size/depth/node budgets apply; no tokens, HTTP server, ADB forward, permission enabling, Android build/install or cached UI is needed.
- Acquire PNG before battery/display/gesture metadata, retaining lock/foreground checks. Preserve UI fingerprint for approval identity; separately hash raw PNG for visual changes. Capture timestamps describe acquisition start, not metadata completion; expose source, whole latency and UI/image skew.
- Runtime captures immediate post-action pixels when authorized/vision-ready and holds one feedback frame briefly in memory for the next **same-brain** call alongside the current screen. A gone popup can remain evidence, but historical feedback is explicitly not a current click target. Normal action follow-up is1s, within existing budgets, not the normal idle activity interval.
- Static controls / identical one-frame pixels now mean unverified effect, NOT playback failure. Pixel changes mean screen changed, not proof of successful playback. No command is replayed by recovery.
- Native overview reads the most recent authorized cached observation and shows actual sampling time/age/source/latency.2s state polling does not request new device screenshots. Revoked app/data access strips cached pixels and UI. New frames reset one-shot manual confirmation.

## Validation

- Runtime popup regression failed before correction and passes afterward: only one click, transient pixel evidence survives to the next model call after the popup disappears; cache respects revocation. Existing6 living-loop cases still pass.
-20 focused Python freshness/security cases (including real full-state object/root representation), plus retained29 wake and15 transport cases.
- Two unrelated old test_controller expectations were confirmed failing against the unchanged0.3.0 release too; no unrelated policy was changed to silence them.
- Actual read-only Vivo after correction: Portal full state selected,21 controls, screenshot starts1875ms, whole observation4375ms. Start is about1.8s earlier than baseline, not real-time; raw PNG acquisition/transfer itself still took1672ms. Evidence kept locally under artifacts/observation-latency-{before,after}.json, with hashes/metrics only and no raw screenshot/UI text.

Shorter-than-capture transients can still be missed. This is bounded sampled observation, not a realtime stream or full audio/video understanding. The observation transport does not bypass secure/DRM surfaces. Phone APK remains0.3.0; only host/controller/client artifacts change.

Protocol reference: https://raw.githubusercontent.com/droidrun/mobilerun-portal/main/docs/local-api.md
