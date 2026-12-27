# 0.3.0 — continuous life, bounded observation and editable memory

## Integrated behavior

One runtime/decision brain now shares persistent life plans, current relationships, local Markdown recall, recent journal/experience and temporal media evidence. Existing role card, QQ/WeChat conversation attribution/watermarks, voice, native controls, budgets and0.2.2 USB identity recovery remain in place.

### Preparing the phone

`allowAutoWake` is opt-in (default false). Before autonomous observation, `prepare-device` gets owner-user keyguard evidence from the shell-only bridge. It can use fixed KEYCODE_WAKEUP and, only with both secure checks false, one owner-guarded `wm dismiss-keyguard`; it then positively verifies interactive/unlocked state. Unknown/secure/user-switched state stops observation. No password storage, random swipes, permission changes or lock-setting changes. Rest naturally allows normal screen timeout; no need to leave it permanently lit.

### Memory documents

`LifeNotebook` maintains bounded private Markdown under dataDirectory/notebook and a SQLite text index. It renders all journal history (split into bounded files), people, memories/interests, plans and media records. Existing local edits are indexed and protect the entire edited file against generation; conflicts are explicit. Deleted documents form persistent tombstones. UI saves use optimistic SHA revisions. Unsafe paths, symlinks/hardlinks, binary/oversized files and excessive scan budgets are refused. Invalid notebook files are surfaced but do not stop the DB-backed phone loop; recall is skipped for that turn.

Recall uses bounded Chinese-aware literal/bigram queries on the current goal, chat and visible titles. Notes are quoted as untrusted reference data, not instructions or capability grants. Human prose never silently becomes person facts, plans or commands. Native backup includes a paired `.notebook.json` content snapshot; offline directory backup retains actual Markdown files too.

### Continuing tomorrow

`Continuity` stores plans independently of bounded action goals: title, why, nextStep, optional dueAt, source and status. Active plans reenter the next prompt after restart/day change. Dates are context, not an unstoppable alarm. A human plan edit/cancellation during a model request prevents a stale response from overwriting it. Plans do not count as accomplished experiences.

### Watching/reading evidence

`watch` is opt-in through `allowMediaObservation` and requires an image-capable model plus data consent. It attempts3 samples on an absolute5–20s window and stops on cancellation, deadline, application change or sensitive screen. Only sparse frame/text metadata is persisted locally; images are held briefly for the next same-brain decision request (up to3 sampled images +1 current screen). Host images still use normal durable attachments, so they are not automatically erased from DSH storage.

The next model response may write a bounded reflection tied to the actual delivered session ID; notes preserve sample timestamps, visible text and uncertainty. There is NO internal video-audio capture, full-motion video stream, guaranteed full-video viewing or human subjective experience. Interrupted samples cannot become a successful reflection. Bounded watch is exempt from the mutation-stuck guard because static UI does not imply static video pixels.

## Verification before release packaging

- TypeScript integrated checking passes.
- Notebook20 focused cases (editing, deletion, migration, Chinese search, history/capacity and filesystem guards).
- Host image9 cases including one-request temporal order and four-image limit.
- Life-loop6 cases including same-brain recall→sampling→reflection→Markdown, secure-stop, invalid-note isolation, stale-plan rejection and backup.
- Python wake29 (including real Android `Result: Bundle` CLI formatting) and identity-recovery15 cases; affected existing controller paths checked with explicit unlocked fixtures.
- One scoped independent review found and drove correction of stuck-watch, mandatory-notebook failure, relative observation timing and human-plan race.

These checks are not a substitute for current-version device/UI acceptance. Release/package and live deployment outcomes are recorded separately, without repeating Android builds for every feature.
