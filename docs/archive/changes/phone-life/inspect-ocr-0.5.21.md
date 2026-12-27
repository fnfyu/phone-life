# 0.5.21 — inspect: local OCR gives canvas pages real text coordinates

## Why

The recurring failure mode: WeChat/QQ chat and profile pages render as canvas (UI tree returns only `ui-0` with zero bounds), so she must eyeball a screenshot and mentally convert "the word alice looks like it's at y≈150 in the image" into device pixels. Measured misses: the send tap landed on the keyboard (10:51), repeated mis-taps on the profile rows (11:29–11:30). Owner asked "她猜坐标这个能怎么改善呀" and approved option ② (OCR annotation) with the local Tesseract install he already has.

## Baseline measured on his real screenshots

- `chi_sim` fast model: ~40% usable on app pages, garbage on the anime wallpaper launcher.
- `chi_sim` **best** model (13MB, downloaded): the hard news page yielded 26 word-line boxes with correct coordinates — `甘肃法院网` box [91,187,322,244] → tap [206,215]; the唐令 quote she was researching came through too.
- Wall time 2.8–5.3s full-screen on host CPU → must be on-demand, never per-beat.

## Design

New action `{kind:'inspect'}` (types Action union, parseAction, safety gate). Runtime intercepts it in `execute()` → `device.execute` → Python `android_controller` kind `inspect`:
1. `exec-out screencap -p` through the same ADB path observe() uses (bounded PNG check, ≤24MB)
2. `status()` for device width/height (rotation-aware)
3. `text_targets.py`: IHDR size → scale = device/pixels per axis → run `tesseract -l chi_sim+eng --psm 6 <png> stdout tsv` (TESSDATA_PREFIX from `PHONE_LIFE_TESSDATA`, default `controller/tessdata-best`, exe from `PHONE_LIFE_TESSERACT`) → merge level-5 word rows into line boxes, drop conf<60, clamp to screen, cap 60 rows → returns `textTargets:[{text,box,tap,confidence}]` + coordinateSpace + an explicit "OCR may misread; verify against the screenshot before tapping" warning.
4. Runtime stages ≤40 targets in `pendingTextTargets`; the NEXT decision's current-facts carry `textTargets:{targets,note}` — consume-once (60s window), then null. Vocabulary line teaches: 先 inspect，再点它给的位置，点完回读确认。

Gates: free life allows it anywhere; otherwise `everydayActions` and NOT over a sensitive/credential surface (no screen-text harvesting from password pages). No network, no phone write, no tap. Screenshot never leaves the machine.

## Language data

Not packaged (17MB binaries): `scripts/setup-ocr.ps1` fetches tessdata_best chi_sim+eng and copies Tesseract's `configs/` (needed for the `tsv` output config) into `controller/tessdata-best/`. Live config points `tesseractPath`/`tessdataPath` at a stable location under the data dir so reinstalls don't lose it.

## Tests

- Python `test_text_targets.py` 6: IHDR size read/reject, TSV word-merge + conf/level filtering, 2× device scaling (box and tap centre asserted exactly), non-PNG/zero-geometry rejection, missing-executable → OCR_UNAVAILABLE.
- TS `inspect-text-targets.test.ts` 2: inspect dispatches to the device, next prompt carries `"textTargets":{` with the tap array and 设备坐标 note, vocabulary advertises the action, and it is null one round later (consume-once); credential surface refuses inspect outside free life.
- Full: TS 353/353, Python 228 (2 pre-existing `fitz` env errors unchanged), tsc clean.

## Known limits (honest)

- Best-model Chinese on dark/themed app pages still misreads some glyphs; she is told to verify against the image.
- ~3–5s per inspect: she should use it when a tap matters, not as a second pair of eyes every beat.
- Icon-only buttons (no text) are invisible to OCR — she still needs the screenshot for those.
