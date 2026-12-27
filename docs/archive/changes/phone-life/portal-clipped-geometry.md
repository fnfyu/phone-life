# 0.5.4 — clipped Portal labels no longer force a failing XML fallback

## Exact reproduction

On the real Vivo/music page `cn.toside.music.mobile`, read-only Portal `state_full?filter=false` returned a successful current foreground (`153` nodes, three inverted rectangles) with no password nodes and three passive `android.widget.TextView` labels whose bottom was above top. The old parser discarded the entire Portal tree, invoked `uiautomator dump`, waited about 11.7 seconds, then `cat` failed because no XML file existed. Runtime surfaced only `Error: ADB exited with status 1`; no phone action was dispatched.

The device was online and `adb -s <DEVICE_SERIAL> get-state` returned `device`. The `WebSocket server started on port 8081` toast was unrelated status text, not the ADB cause.

Read-only command used for the red-capable reproduction:

```powershell
python scripts/probe-adb-observation.py
```

Before fix: `ok:false`, `code:ADB_FAILED`; trace was Portal success → UI dump status0/no output → missing temporary XML `cat` status1. No actions, screenshots or ADB resets.

## Fix

After validating all node password flags, schema fields, and geometry bounds, inverted geometry is handled as follows:

- A passive `android.widget.TextView` that is not clickable, editable, or focused is omitted from the current UI result.
- An inverted interactive/focused node still invalidates Portal geometry and requires the independent fresh XML path.
- A malformed flag, unknown/positive password evidence, foreground mismatch, or empty resulting UI retains the existing rejection/fallback behavior.
- The parser never uses the clipped label as a coordinate, and no security evidence is discarded.

## Validation

- 37 focused Python observation-freshness tests pass, including three regression tests for passive clipped labels, interactive clipped nodes, malformed flags and password priority.
- The same real music screen read-only probe using workspace controller succeeds: `ok:true`, `uiSource:portal-full`, `uiNodes:150`, about2.25s; no UI action, screenshot or server reset.
- Host package version bumped to0.5.4 for installation; phone APK remains unchanged.

## Activation

A host-only release/install and DSH reload are required before the running plugin uses this parser. Do not claim the live runtime has loaded0.5.4 from an on-disk build alone. If the old instance remains active it can still display the generic ADB status1 error.
