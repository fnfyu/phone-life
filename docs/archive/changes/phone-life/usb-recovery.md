# 0.2.2 — guarded recovery for Vivo USB identity loss

## Observed failure

After an action, the phone could remain online in `adb devices -l` as `(no serial number) device ... transport_id:6`. The configured serial's `get-state` failed, although both identity properties read via that transport matched the original phone. USB replug restored the serial under transport7. The OEM/USB cause of the advertised serial loss is unproven.

## Correction

- Recover only during a read-only `get-state` preflight, scanning online anonymous transports only.
- Require unique matching `ro.serialno` and `ro.boot.serialno` for the configured phone. Never replace the configured serial.
- Revalidate cached transport identity and carry the identity guard inside the same shell session as each command; a restarted ADB server cannot silently redirect a command to a different phone by recycling its transport ID.
- Original operation timeout is a shared monotonic deadline, including recovery probes.
- Never replay an action on command failure. The existing runtime observes before a new decision.
- Unsupported anonymous install/forward operations fail closed. While recovered, text chooses the existing Accessibility path before attempting Portal input. Normal serial-based behavior is unchanged and restored after replug.
- No ADB kill-server, USB reset, driver change, permission change or Android APK rebuild/install.
- Runtime status version now reads package metadata instead of a stale hardcoded 0.2.0, avoiding incorrect conclusions about loaded versions.

## Validation

15 deterministic recovery tests cover action→identity loss, mismatched/ambiguous identities, transport reuse before and during dispatch, deadlines, binary exec-out quoting, disconnect, replug, and no replay. Five existing affected controller cases and TypeScript checking pass.

Live Vivo read-only verification: normal status, then host-side fault injection masks only the host's serial address/listing while real transport commands read both identity properties and device status. Same-session shell and exec-out echo probes pass; zero phone mutations and zero ADB server resets. Evidence is kept locally in `artifacts/usb-recovery-0.2.2-readonly.json` (not shipped).

This verifies the recovery mechanism against the actual phone, not a claim that the intermittent physical USB/OEM fault has been eliminated. Physical unplug/offline and identity mismatch still fail safely.
