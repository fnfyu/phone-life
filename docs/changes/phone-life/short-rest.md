# 0.5.3 — shorter ordinary waits, not forced phone activity

## Actual symptom and reproduction

Owner reported frequent sleeping. Read-only timeline showed a one-minute rest at 03:19 UTC followed by a model-selected five-minute rest at 03:20. Runtime also used five minutes whenever a rest decision omitted restSeconds, and another five-minute fixed break after maxActiveMinutes.

Three public Runtime.tick tests reproduced this: unspecified rest ~299,989ms, an eight-hour request ~28,799,989ms with no ordinary cap, and continuous-activity cooldown ~299,988ms.

## Change

- Add maxRestSeconds to Config, normalized/migrated to 120 seconds when absent; permit integer 30–86400 for owners who deliberately prefer longer waits. Do not raise budgets.
- Unspecified model rest defaults to 60 seconds. Bound voluntary rests by the saved cap and the existing manual-wake cap (the smaller wins). Record routine-rest-shortened and truthful short-wait reasons when a proposal is shortened.
- One-minute fixed max-active cooldown; missing-action waits also respect a smaller owner cap. Disabled everyday activity, budget pauses, safety/temperature/device waits and human pauses retain their separate semantics.
- Provide the cap and an active-but-not-compulsive preference to the same decision brain. Finishing a task can lead to another interest; no requirement to click, message or pretend to have new work. Repeated empty rest decisions still cannot exceed the existing model budget.
- Add an explicitly labelled number setting in the existing Budget/resources section, with units/range and a note about increased request frequency. No new server or frontend redesign.
- Adapt the owner's local persona rest section to the same rule, preserving its style and original backup. Runtime configuration application is separate from changing the Markdown file.

## Verification and limits

23 focused scheduler/manual-wake/short-rest/client cases passed; TypeScript noEmit passed. The old manual-wake tests now explicitly select a 24-hour owner cap to continue proving only the temporary manual-wake window expires; ordinary defaults are tested separately. UI harness proves label/default/range/save semantics, not live browser appearance.

Short waits still use phase sleeping. This bounds wait duration, not a guarantee the model chooses useful actions next. It may decide to wait again; budgets still stop excessive calls. Installation must be followed by a real host reload; do not claim live behavior from an on-disk package update.
