# Architecture

## Boundaries
Host plugin owns one Runtime, one SQLite Store, one serialized Controller process. Native DSH client registers main/sidebar slots and invokes Connection-authenticated RPC channel; no separate app server. A single Brain generates goals and one next action per bounded tick. HostModel uses real host LLM; explicit VisionModel is an optional alternate transport of the SAME brain, not a second planning agent. NotificationAnchor is an idle tools-only session, never driven by model requests.

## Safety
Actions parse into fixed vocabulary. Device serial identity, app permissions, screen fingerprint, state epoch, credentials surface and actual coordinate bounds are checked. Unknown interaction requests one expiring approval. Manual takeover suppresses autonomy, retains mutex and stop cancellation; remote sensitive surfaces still require direct physical operation. App labels and keyword detection reduce risk but cannot establish universal semantic safety; dedicated account/device isolation remains mandatory. Continuous path gestures use the bundled Android AccessibilityService and are represented as one Path/StrokeDescription, never segmented swipe equivalence. The service requires one manual Android Accessibility enable and cannot retrieve window content; multi-finger choreography remains unsupported.

## Recovery
Persist desired mode, goals, memories, approvals, sleep deadline and in-flight journal. On restart retain manual stop states and uncertain model charges. Interrupted actions are reobserved, never blindly replayed. Human goals preserve interrupted autonomous goal separately. Approved operations are observation-bound and consumed before command dispatch. Model call reservations precede I/O; unknown usage keeps conservative charge.

## Data
Five memory categories with content hashes for duplicate merging. Model summaries distinguish inference and observed evidence. Automatic old-episode compression is transactional and budgeted. WAL database initializes migration version1, checks integrity, rotates seven online backups. Logs redact strings without truncating JSON framing. Screenshots kept only in process/browser memory; host persistent attachments are not used.

## Limitations
No guarantee of arbitrary app/game completion or high frame-rate reaction. PNG probe proves a narrow tested image task, not complete multimedia understanding. Image providers may retain requests under their own policy. UI capture can expose undetected notifications/overlays; no absolute privacy guarantee. Forced termination may leave temporary dump or device forward; report cleanup limits. Emulator/true-device evidence must remain separate from fixtures.
