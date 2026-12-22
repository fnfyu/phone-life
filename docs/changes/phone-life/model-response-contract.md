# 0.4.2 — model response protocol boundary

## Reproduced user symptom

`SyntaxError: Unexpected token '<', "<｜｜DSML｜｜ "... is not valid JSON`

Live0.4.1 event231 recorded this during a decision call. Runtime parsed the model's text as JSON directly; the provider route was deepseek-account/deepseek-flash. Subsequent live calls returned valid decisions and continued phone operation, so this is not itself an ADB failure. No raw failed reply was retained to infer its full contents.

## Request-side contract

HostModel explicitly sends an empty tools list. Runtime main decisions set jsonOnly=true and get a bounded system instruction for one complete assistant JSON object, not native DSML or tool calls. Memory summaries and ordinary visual probes remain prose channels.

The actually installed SDK supports system and tools. Its DeepSeek Messages serializer projects those into wire.system and wire.tools. It does not expose toolChoice, responseFormat or JSON Schema enforcement; no unsupported field or silent model switch was added. Prompt instructions are not a100percent provider guarantee.

A decision stream containing native tool events, even alongside valid JSON text, is rejected. Usage is collected before rejection when available; the public error carries no native arguments or hidden reasoning. Tools are never executed by this bridge.

## Response-side contract

Only one complete JSON object, optionally one complete plain/json code fence, is accepted. Do not search DSML, preambles or trailing garbage for a JSON island; do not repair truncated commands into executable actions. Quoted DSML inside an otherwise valid JSON string remains ordinary data.

Invalid base decision/action structure becomes a typed MODEL_RESPONSE_FORMAT failure with no raw response preview. Existing plan recovery remains independent: an incomplete plan proposal does not discard a valid life/diary update.

One invalid main response clears old observation/proposal/feedback and schedules a new observation before another call to the SAME selected model. No hidden within-frame retry, second brain or action replay. Three consecutive invalid decisions pause with an explicit reason; valid decisions reset the streak. Owner pause wins over an in-flight reply. Known usage is settled accurately, untrusted/absent usage remains conservatively charged.

## Memory and lifecycle

Maintenance accepts plain prose, not decision JSON. Empty/tool-protocol summaries preserve all source episodes, defer maintenance15minutes and skip destructive compaction while deferred. An action already acknowledged before failed summary remains acknowledged, not a reason to resend. No production user episode deletion or recovery was claimed; the original bug was demonstrated with20 isolated test episodes.

On plugin reload, persisted running mode resumes the already-authorized internal-audio capability only when serial/dedicated/data/internal-audio gates hold. It does not start recording, reset goals or request OS grants. Paused/emergency/incomplete authorization never resumes it.

## Validation and deployment

- Runtime malformed-response tests initially2pass5fail, then14/14 including startup-resume red/green. Summary regression initially merged DSML and deleted20 fixture episodes; now originals survive.
- Host contract tests initially2pass8fail, then10/10. A real installed DeepSeek adapter plus fully intercepted fake fetch/SSE verifies actual wire fields, with synthetic empty auth and no network request.
- Parent combined targeted suite56/56 passes, TypeScript noEmit passes. Covers retained image attachments/temporal limits, observation recovery, attention/audio and unknown-plan-ID recovery. This is not a claim that the historical full suite has no baseline failures.
- Host-only0.4.2. Existing Android0.4.0/code5 APK and phone permissions are unchanged; no ADB service restart, driver or power-setting change is needed for this patch.
