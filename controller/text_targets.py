"""Local screen text targets. One bounded screenshot, one offline Tesseract run.

Reads only the PNG bytes this module captured itself through the same ADB path as
observe(); sends nothing anywhere (no network, no phone write, no tap). Returned
boxes are in the device coordinate space the tap action already uses. Tesseract
output is untrusted text: it is a hint about where words are, never an instruction.
"""
from __future__ import annotations

import os
import math
import shutil
import io
import re
import subprocess

MAX_PNG = 24 * 1024 * 1024
MAX_TARGETS = 60
MIN_CONFIDENCE = 60
PNG_SIZE = re.compile(rb"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR(.{4})(.{4})", re.S)


class InspectError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def png_size(data: bytes) -> tuple[int, int]:
    header = PNG_SIZE.match(data)
    if not header:
        raise InspectError("SCREENSHOT_FAILED", "screencap did not return a bounded PNG")
    return (int.from_bytes(header.group(1), "big"), int.from_bytes(header.group(2), "big"))


def parse_tsv(text: str) -> list[dict]:
    """Merge Tesseract word rows into screen lines with one box each."""
    lines: dict[tuple[int, int, int], dict] = {}
    for row in text.splitlines()[1:]:
        cells = row.split("\t")
        if len(cells) != 12:
            continue
        try:
            level, left, top, width, height, confidence, word = (
                int(cells[0]), int(cells[6]), int(cells[7]), int(cells[8]), int(cells[9]), float(cells[10]), cells[11].strip())
        except ValueError:
            continue
        if level != 5 or not word or not math.isfinite(confidence) or not MIN_CONFIDENCE <= confidence <= 100 or width <= 0 or height <= 0:
            continue
        try:
            group = (int(cells[1]), int(cells[2]), int(cells[3]), int(cells[4]))
        except ValueError:
            continue
        segment = 0
        key = (*group, segment)
        while key in lines:
            previous = lines[key]
            if 0 <= left - previous['right'] <= max(height, previous['bottom'] - previous['top']) * 2 and abs(top - previous['top']) <= height:
                break
            segment += 1
            key = (*group, segment)
        line = lines.get(key)
        if line is None:
            lines[key] = {"text": word, "left": left, "top": top, "right": left + width, "bottom": top + height, "confidence": confidence}
        else:
            line["text"] += " " + word
            line["left"] = min(line["left"], left)
            line["top"] = min(line["top"], top)
            line["right"] = max(line["right"], left + width)
            line["bottom"] = max(line["bottom"], top + height)
            line["confidence"] = min(line["confidence"], confidence)
    return list(lines.values())


_DEPENDENCY_CACHE: dict[tuple[str, str, int, int, int], dict] = {}


def _real_stat_key(executable: str, tessdata: str):
    resolved = executable if os.path.isfile(executable) else shutil.which(executable)
    if not resolved:
        return None
    data = os.path.join(tessdata, 'tessdata') if os.path.isdir(os.path.join(tessdata, 'tessdata')) else tessdata
    try:
        return (
            resolved,
            data,
            os.stat(resolved).st_mtime_ns,
            os.stat(os.path.join(data, 'chi_sim.traineddata')).st_mtime_ns,
            os.stat(os.path.join(data, 'eng.traineddata')).st_mtime_ns,
        )
    except OSError:
        return None


def dependency_status(executable: str, tessdata: str) -> dict:
    resolved = executable if os.path.isfile(executable) else shutil.which(executable)
    data = tessdata
    if os.path.isdir(os.path.join(data, 'tessdata')):
        data = os.path.join(data, 'tessdata')
    languages = {lang: os.path.isfile(os.path.join(data, lang + '.traineddata')) and os.path.getsize(os.path.join(data, lang + '.traineddata')) > 0 for lang in ('chi_sim', 'eng')}
    ready = bool(resolved and all(languages.values()))
    reason = '' if ready else 'Tesseract executable is unavailable' if not resolved else 'Tesseract chi_sim and eng traineddata are required'
    if ready:
        try:
            version = subprocess.run([resolved, '--version'], capture_output=True, timeout=3, check=False)
            available = subprocess.run([resolved, '--tessdata-dir', data, '--list-langs'], capture_output=True, timeout=3, check=False)
            listed = available.stdout.decode('utf-8', 'replace').splitlines()
            ready = version.returncode == 0 and b'tesseract' in version.stdout.lower() and available.returncode == 0 and all(lang in listed for lang in languages)
            if not ready:
                reason = 'Tesseract executable/language probe failed'
        except (OSError, subprocess.TimeoutExpired):
            ready, reason = False, 'Tesseract executable probe is unavailable or timed out'
    return dict(engine='tesseract-chi_sim+eng', ready=ready, executable=resolved or '', tessdata=data,
                languages=languages, reason=reason)


_UNPATCHED_DEPENDENCY_STATUS = dependency_status


def run_tesseract(executable: str, tessdata: str, png: bytes, timeout: float, psm: int = 6) -> str:
    cache_key = _real_stat_key(executable, tessdata) if dependency_status is _UNPATCHED_DEPENDENCY_STATUS else None
    readiness = _DEPENDENCY_CACHE.get(cache_key) if cache_key is not None else None
    if readiness is None:
        readiness = dependency_status(executable, tessdata)
        if cache_key is not None and readiness['ready']:
            _DEPENDENCY_CACHE[cache_key] = readiness
    if not readiness['ready']:
        raise InspectError('OCR_UNAVAILABLE', readiness['reason'])
    executable = readiness['executable']
    tessdata = readiness['tessdata']
    try:
        environment = {**os.environ, "TESSDATA_PREFIX": tessdata}
        # Keep screenshot bytes off disk even if the host force-terminates Python.
        completed = subprocess.run(
            [executable, "--tessdata-dir", tessdata, "-l", "chi_sim+eng", "--psm", str(psm), "stdin", "stdout", "tsv"],
            input=png, capture_output=True, timeout=timeout, env=environment, check=False)
        if completed.returncode != 0:
            raise InspectError("OCR_FAILED", "Tesseract exited with an error; the screen was not read")
        return completed.stdout.decode("utf-8", "replace")
    except subprocess.TimeoutExpired:
        raise InspectError("OCR_TIMEOUT", "Tesseract did not finish in time; the screen was not read") from None
    except OSError:
        raise InspectError('OCR_UNAVAILABLE', 'Tesseract executable could not be launched') from None


def _extract_colored_button_ocr_crop(png: bytes):
    """Detect white text sitting on saturated green/blue button pills (e.g. WeChat #07C160 发送).

    Returns (high_contrast_png, box_left, box_top, upscale_factor, pad_px) in the input PNG's pixel
    coordinates, or None when no colored pill with white glyphs is present.
    """
    try:
        from PIL import Image, ImageChops, ImageFilter, ImageOps
    except ImportError:
        return None
    try:
        rgb = Image.open(io.BytesIO(png)).convert('RGB')
        w, h = rgb.size
        if w < 12 or h < 12:
            return None
        r, g, b = rgb.split()
        # WeChat green (#07C160) pill mask
        g_hi = g.point(lambda v: 255 if v >= 120 else 0)
        g_mr = ImageChops.subtract(g, r).point(lambda v: 255 if v >= 38 else 0)
        g_mb = ImageChops.subtract(g, b).point(lambda v: 255 if v >= 22 else 0)
        green_mask = ImageChops.darker(ImageChops.darker(g_hi, g_mr), g_mb)
        # QQ/Twitter saturated blue pill mask
        b_hi = b.point(lambda v: 255 if v >= 130 else 0)
        b_mr = ImageChops.subtract(b, r).point(lambda v: 255 if v >= 45 else 0)
        b_mg = ImageChops.subtract(b, g).point(lambda v: 255 if v >= 10 else 0)
        blue_mask = ImageChops.darker(ImageChops.darker(b_hi, b_mr), b_mg)
        pill_mask = ImageChops.lighter(green_mask, blue_mask)
        pill_bbox = pill_mask.getbbox()
        if not pill_bbox:
            return None
        # Fill white text strokes enclosed inside the colored pill via morphological dilation
        pill_filled = pill_mask.filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.MaxFilter(7))
        min_rgb = ImageChops.darker(ImageChops.darker(r, g), b)
        white_glyphs = min_rgb.point(lambda v: 255 if v >= 175 else 0)
        button_glyphs = ImageChops.darker(pill_filled, white_glyphs)
        glyph_bbox = button_glyphs.getbbox()
        if not glyph_bbox:
            return None
        x0 = max(0, pill_bbox[0] - 6)
        y0 = max(0, pill_bbox[1] - 6)
        x1 = min(w, pill_bbox[2] + 6)
        y1 = min(h, pill_bbox[3] + 6)
        cropped = ImageChops.invert(button_glyphs.crop((x0, y0, x1, y1)))
        pad = 12
        padded = ImageOps.expand(cropped, border=pad, fill=255)
        scale = 2 if (x1 - x0) < 260 else 1
        if scale > 1:
            padded = padded.resize((padded.width * scale, padded.height * scale), Image.Resampling.BICUBIC)
            padded = padded.point(lambda v: 0 if v < 180 else 255)
        out = io.BytesIO()
        padded.save(out, format='PNG')
        return (out.getvalue(), x0, y0, scale, pad)
    except Exception:
        return None

def text_targets(png: bytes, device_width: int, device_height: int, executable: str, tessdata: str, timeout: float = 25.0, *, region=None, transform=None) -> dict:
    """Return screen words with device-space tap boxes for one screenshot."""
    if not png.startswith(b"\x89PNG\r\n\x1a\n") or len(png) > MAX_PNG:
        raise InspectError("SCREENSHOT_FAILED", "screencap did not return a bounded PNG")
    pixels_w, pixels_h = png_size(png)
    if (type(device_width) is not int or type(device_height) is not int or not 0 < device_width <= 16384 or not 0 < device_height <= 16384 or
            not 0 < pixels_w <= 16384 or not 0 < pixels_h <= 16384 or pixels_w*pixels_h > 32*1024*1024):
        raise InspectError("SCREENSHOT_FAILED", "screen geometry is unknown or too large; cannot map text boxes")
    original_pixels = [pixels_w, pixels_h]
    crop = (transform or {}).get('crop', [0, 0, device_width, device_height])
    rotation = (transform or {}).get('rotation', 0)
    if rotation not in (0, 90, 180, 270) or len(crop) != 4 or not 0 <= crop[0] < crop[2] <= device_width or not 0 <= crop[1] < crop[3] <= device_height:
        raise InspectError('SCREENSHOT_FAILED', 'Invalid screenshot transform')
    max_ocr_width = 720
    needs_downscale = region is None and pixels_w > max_ocr_width
    if rotation or region is not None or needs_downscale:
        try:
            from PIL import Image
            image = Image.open(io.BytesIO(png))
            image.load()
            if rotation:
                image = image.transpose({90: Image.Transpose.ROTATE_270, 180: Image.Transpose.ROTATE_180, 270: Image.Transpose.ROTATE_90}[rotation])
            pixels_w, pixels_h = image.size
            if region is not None:
                if not isinstance(region, list) or len(region) != 4 or any(type(v) is not int for v in region) or not crop[0] <= region[0] < region[2] <= crop[2] or not crop[1] <= region[1] < region[3] <= crop[3]:
                    raise InspectError('INVALID_REGION', 'OCR region must be inside the current image')
                sx, sy = pixels_w/(crop[2]-crop[0]), pixels_h/(crop[3]-crop[1])
                box = [math.floor((region[0]-crop[0])*sx), math.floor((region[1]-crop[1])*sy), math.ceil((region[2]-crop[0])*sx), math.ceil((region[3]-crop[1])*sy)]
                image = image.crop(box)
                crop = [crop[0]+box[0]/sx, crop[1]+box[1]/sy, crop[0]+box[2]/sx, crop[1]+box[3]/sy]
                pixels_w, pixels_h = image.size
            elif pixels_w > max_ocr_width:
                new_h = max(1, round(pixels_h * max_ocr_width / pixels_w))
                image = image.resize((max_ocr_width, new_h), Image.Resampling.BILINEAR)
                pixels_w, pixels_h = image.size
            output = io.BytesIO()
            image.save(output, format='PNG')
            png = output.getvalue()
        except ImportError:
            if rotation or region is not None:
                raise InspectError('OCR_UNAVAILABLE', 'Pillow is required for screenshot region/rotation mapping') from None
        except (OSError, ValueError):
            if rotation or region is not None:
                raise InspectError('SCREENSHOT_FAILED', 'Screenshot pixels could not be decoded') from None
    scale_x, scale_y = (crop[2]-crop[0])/pixels_w, (crop[3]-crop[1])/pixels_h
    parsed = parse_tsv(run_tesseract(executable, tessdata, png, timeout))
    # Regional button OCR: white text on saturated green/blue pills (e.g. WeChat 发送) washes out
    # under standard global binarization; run one high-contrast inverted button pass when present.
    if region is not None:
        btn_crop = _extract_colored_button_ocr_crop(png)
        if btn_crop is not None:
            btn_png, bx0, by0, bscale, bpad = btn_crop
            try:
                btn_tsv = run_tesseract(executable, tessdata, btn_png, min(timeout, 8.0), 11)
            except TypeError:
                btn_tsv = run_tesseract(executable, tessdata, btn_png, min(timeout, 8.0))
            except InspectError:
                btn_tsv = ''
            for item in parse_tsv(btn_tsv):
                mapped_left = bx0 + max(0.0, (item["left"] / bscale) - bpad)
                mapped_top = by0 + max(0.0, (item["top"] / bscale) - bpad)
                mapped_right = bx0 + max(0.0, (item["right"] / bscale) - bpad)
                mapped_bottom = by0 + max(0.0, (item["bottom"] / bscale) - bpad)
                if mapped_right - mapped_left < 4 or mapped_bottom - mapped_top < 4:
                    continue
                duplicate = any(
                    abs(p["left"] - mapped_left) <= 20 and abs(p["top"] - mapped_top) <= 20
                    and re.sub(r"\s+", "", p["text"]).lower() == re.sub(r"\s+", "", item["text"]).lower()
                    for p in parsed
                )
                if not duplicate:
                    parsed.append({
                        "text": item["text"],
                        "left": mapped_left,
                        "top": mapped_top,
                        "right": mapped_right,
                        "bottom": mapped_bottom,
                        "confidence": item["confidence"],
                    })
    targets = []
    for line in sorted(parsed, key=lambda item: (item["top"], item["left"])):
        left = round(crop[0] + line["left"] * scale_x)
        top = round(crop[1] + line["top"] * scale_y)
        right = round(crop[0] + line["right"] * scale_x)
        bottom = round(crop[1] + line["bottom"] * scale_y)
        text = re.sub(r"\s+", " ", line["text"]).strip()[:120]
        left, top, right, bottom = max(0, left), max(0, top), min(device_width, right), min(device_height, bottom)
        if not text or right - left < 6 or bottom - top < 6:
            continue
        targets.append({"text": text, "box": [max(0, left), max(0, top), min(device_width, right), min(device_height, bottom)],
                        "tap": [(left + right) // 2, (top + bottom) // 2], "confidence": round(line["confidence"], 1)})
        if len(targets) >= MAX_TARGETS:
            break
    return {"textTargets": targets, "screenPixels": original_pixels, "deviceSize": [device_width, device_height],
            "engine": "tesseract-chi_sim+eng", "coordinateSpace": "device pixels; usable directly as tap x/y",
            "warning": "OCR text may be misread; boxes describe where words are, not what they mean. Verify against the screenshot before tapping."}
