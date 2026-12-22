# 0.4.0 unified autonomous life

## Confirmed scope

One continuous decision brain, not a new chatbot or fixed app macro. The owner primarily reads; the companion generates meaningful diary, maintains Markdown Memory, recalls relevant knowledge, explores software, verifies results, remembers methods, forms interests and continues cross-day intentions. Preserve actual Android control/install, relationships/role card, pause/budget/permission switches, identity-guarded ADB recovery without action replay, and0.3.1 timed visual feedback.

1. Fix invalid model plan IDs without losing the rest of the life decision. Human edits remain strict and human cancellation wins over pending model results.
2. Durable automatic Memory is not an additional owner-maintained notebook. Knowledge/person/interest/procedure recall must not be crowded out by fresh derived operation logs. The owner can still explicitly correct documents; no silent overwrite.
3. Diary is the companion's account of real experiences, not raw command logs or owner homework. Ideas/plans/inferences are labelled separately.
4. Natural autonomous exploration and rest. Long press/menu/save/favorite/sticker operations need no new per-step approval when ordinary app capabilities are authorized.
5. QQ/WeChat posted notifications become durable untrusted attention, not commands. One original brain decides when to look/respond. No automatic resume from pause; pending notices coalesce and survive reconnect. Android notification grant is manual; OS omissions remain possible.
6. No-root AudioPlaybackCapture with manual MediaProjection grant, visible foreground state and1–20s bound. UID-scoped real PCM, sample counts/RMS/volume/time/source evidence, separate microphone and internal-track provenance. Valid sound and correct recognition are separate acceptance gates. Zero-volume PiliPlus behavior must be physically measured, never presumed. Protected/disallowed apps can refuse.
7. Personal media collection, own text works and generated TTS WAV. Opaque library IDs only; personal Memory/config are not share files. Scan bounded public Pictures/Download candidates, explicitly collect existing files, share through actual QQ/WeChat selection+preview. URI staging/chooser opened is sent=false, not delivery. Native voice bubbles are NOT implemented by pretending a WAV is a bubble.
8. Software experience captures actual result-event IDs, menu observation, semantic success indications and uncertainty; learned methods contain semantic steps, not stale absolute coordinates. The same brain recalls them later. Ordinary exploration is autonomous, not arbitrary blind destructive/payment execution.

## Interfaces

- Continuity.applyProposal recovers complete invented model IDs to a fresh server UUID; rejects incomplete proposals non-fatally; human save remains strict.
- ExperienceMemory recordTrial / learn / recall and LifeNotebook.recallContext form the evidence→Markdown→selection seam.
- AttentionInbox persists per-device streamId/seq, monotonic cursor and bounded coalesced pending notices. Notification polls never invoke another model; in-flight arrivals cannot be put back to sleep by an older decision that never saw them.
- Android/Python: bridge-status, bridge-config, bridge-notifications, bridge-settings, capture-audio, capture-control, tts-export/read. Native authorization Activity never confirms for the owner. Internal capture uses independent hardware deadline and retains microphone/Vosk mutual exclusion until actual resource release.
- Assets: asset-list-phone / asset-read-phone / asset-share are fixed public-media transport. Host AssetLibrary validates opaque paths, regular files, hashes and sharing scope. Android shares only to QQ/WeChat surface; recipient selection remains a visible app operation.
- Brain actions: watch, listen_media, asset_scan/create/import/synthesize/share plus existing actions. Read-only native UI uses bridge-status/settings, assets-list and actual state.version.
- Host capability flags: allowNotificationAwareness, allowInternalAudio, allowMediaSharing defaultfalse; existing configuration loads with defaults. Native OS grants are additional requirements. The owner explicitly requested all features; enabling their persisted switches is a separate visible configuration step, never a payment authorization.

## Offline evidence (not phone acceptance)

-67 focused TypeScript tests passed after integration: exact Runtime plan-error reproduction, same-brain recall/media, Markdown guards, attention sequencing/in-flight races, microphone-vs-internal provenance, no-signal handling, assets, procedural evidence and native UI contracts.4 new Python personal-media tests pass (verify again after final native update if relevant).
-28 Android/Python module tests include a real production RecordingWindow Java fake-hardware harness for deadline/stop/release ordering; Java API compilation passed. Existing20 PNG freshness +29 wake +15 transport cases preserved.
- Full frozen0.3.1 baseline:102 tests,82 pass,17 fail,3 skip. All17 old failures also appeared in the initial unified run; initial4 new failures were fixed (recall crowding and3 new Runtime attention/audio provenance cases). Do not claim the full historical suite is green or suppress failing tests to manufacture it. Some old cases assert obsolete wording/architecture, some require separate behavior investigation; baseline reproduction only proves they were not newly introduced.

## Physical acceptance status

The integrated Android APK code5/version0.4.0 was built successfully and installed ONCE. Real bridge-status succeeded: notification collector enabled but OS listener grantfalse, capture supportedtrue/authorizedfalse, RECORD_AUDIO already grantedtrue, notification display allowedtrue. The updated phone module is open for the owner to approve notification usage and projection. Phone Life stays paused while testing. No ordinary contact received test sends.

Still required: actual OS grants; source/zero-volume signal and recognition comparison on Vivo/PiliPlus; real notification event→same brain; self-conversation image/file/audio send checks and menu learning; load the final unified host into existing DSH. No final completion claim until evidence is recorded. Native voice-bubble injection and protected playback are explicit limitations, not fake successes.

See Android module README for official Android protocol references and authorization lifetime limits.
