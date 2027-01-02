"""text_targets: pure parsing/scaling logic tests. No Tesseract binary required
for these cases; the subprocess path is exercised only when the tool is present."""
import base64
import subprocess
import struct
import unittest
import zlib
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import text_targets


def png_bytes(width, height):
    """Minimal valid single-colour PNG just large enough for the IHDR reader."""
    raw = b"".join(b"\x00" + b"\x00\x00\x00" * width for _ in range(height))
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw))
            + chunk(b"IEND", b""))


class PngSize(unittest.TestCase):
    def test_reads_dimensions(self):
        self.assertEqual(text_targets.png_size(png_bytes(1080, 2408)), (1080, 2408))

    def test_rejects_non_png(self):
        with self.assertRaises(text_targets.InspectError) as ctx:
            text_targets.png_size(b"not a png")
        self.assertEqual(ctx.exception.code, "SCREENSHOT_FAILED")


class ParseTsv(unittest.TestCase):
    TSV = "\t".join(["level","page_num","block_num","par_num","line_num","word_num","left","top","width","height","conf","text"]) + "\n" + "\n".join([
        # A two-word line (same block/par/line) that must merge into one target with the union box.
        "\t".join(["5","1","1","1","1","1","100","200","60","40","95.0","甘肃"]),
        "\t".join(["5","1","1","1","1","2","160","200","60","40","92.0","法院"]),
        # Below confidence floor → dropped.
        "\t".join(["5","1","1","1","2","1","100","300","60","40","10.0","噪声"]),
        # Not a word row (level 4) → dropped.
        "\t".join(["4","1","1","1","3","0","0","0","400","50","-1","行"]),
        # Garbage row → dropped.
        "bad row here",
    ]) + "\n"

    def test_merges_words_and_filters(self):
        lines = text_targets.parse_tsv(self.TSV)
        self.assertEqual(len(lines), 1)
        line = lines[0]
        self.assertEqual(line["text"], "甘肃 法院")
        self.assertEqual((line["left"], line["top"], line["right"], line["bottom"]), (100, 200, 220, 240))
        self.assertAlmostEqual(line["confidence"], 92.0)


class TextTargets(unittest.TestCase):
    def test_scales_boxes_to_device_space(self):
        # PNG is 540x1204; device is 1080x2408 → exactly 2× scale in both axes.
        original = text_targets.run_tesseract
        rows = "\t".join(["level","page_num","block_num","par_num","line_num","word_num","left","top","width","height","conf","text"]) + "\n" + \
              "5\t1\t1\t1\t1\t1\t100\t200\t60\t40\t95.0\t甘肃\n5\t1\t1\t1\t1\t2\t160\t200\t60\t40\t92.0\t法院\n"
        text_targets.run_tesseract = lambda e, t, p, timeout=25.0: rows
        try:
            result = text_targets.text_targets(png_bytes(540, 1204), 1080, 2408, "tesseract", "tessdata")
        finally:
            text_targets.run_tesseract = original
        self.assertEqual(result["screenPixels"], [540, 1204])
        self.assertEqual(result["deviceSize"], [1080, 2408])
        self.assertEqual(len(result["textTargets"]), 1)
        target = result["textTargets"][0]
        self.assertEqual(target["text"], "甘肃 法院")
        # 2× scale: box (100,200)-(220,240) → (200,400)-(440,480), tap centre (320,440).
        self.assertEqual(target["box"], [200, 400, 440, 480])
        self.assertEqual(target["tap"], [320, 440])
        self.assertIn("device pixels", result["coordinateSpace"])
        self.assertIn("OCR", result["warning"])

    def test_one_character_controls_finite_confidence_and_separate_distant_buttons(self):
        from unittest.mock import patch
        rows = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
        rows += '5\t1\t1\t1\t1\t1\t0\t10\t10\t10\t95\t发\n'
        rows += '5\t1\t1\t1\t1\t2\t90\t10\t20\t10\t99\t发\n'
        rows += '5\t1\t1\t1\t2\t1\t10\t30\t20\t10\tnan\t假的\n'
        with patch('text_targets.run_tesseract', return_value=rows):
            result = text_targets.text_targets(png_bytes(100, 100), 100, 100, 'fake', 'fake')
        self.assertEqual([t['text'] for t in result['textTargets']], ['发', '发'])
        self.assertEqual(result['textTargets'][1]['box'], [90, 10, 100, 20])
        self.assertEqual(result['textTargets'][1]['tap'], [95, 15])

    def test_rejects_oversized_and_non_png(self):
        with self.assertRaises(text_targets.InspectError):
            text_targets.text_targets(b"x" * 8, 1080, 2408, "tesseract", "tessdata")
        with self.assertRaises(text_targets.InspectError):
            text_targets.text_targets(png_bytes(10, 10), 0, 0, "tesseract", "tessdata")

    def test_missing_executable_reports_unavailable(self):
        with self.assertRaises(text_targets.InspectError) as ctx:
            text_targets.run_tesseract("Z:\\definitely-not-here\\tesseract.exe", "tessdata", png_bytes(10, 10), 1.0)
        self.assertEqual(ctx.exception.code, "OCR_UNAVAILABLE")

    def test_region_rotation_and_crop_are_applied_to_the_actual_engine_image(self):
        from unittest.mock import patch
        rows = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n5\t1\t1\t1\t1\t1\t0\t0\t20\t10\t95\t发\n'
        with patch('text_targets.run_tesseract', return_value=rows) as engine:
            result = text_targets.text_targets(png_bytes(100, 200), 200, 100, 'fake-exe', 'fake-data', region=[50, 20, 150, 80],
                                               transform=dict(crop=[0, 0, 200, 100], rotation=90, scaleX=1, scaleY=1))
        self.assertEqual(text_targets.png_size(engine.call_args.args[2]), (100, 60))
        self.assertEqual(result['textTargets'][0]['box'], [50, 20, 70, 30])
        self.assertEqual(result['textTargets'][0]['text'], '发')
        self.assertEqual(result['screenPixels'], [100, 200])

    def test_dependency_status_probes_executable_and_both_actual_languages(self):
        from unittest.mock import patch
        def runner(argv, **kwargs):
            self.assertEqual(kwargs['timeout'], 3)
            return subprocess.CompletedProcess(argv, 0, b'tesseract 5.5.0' if argv[-1] == '--version' else b'List of available languages (2):\nchi_sim\neng\n', b'')
        with patch('text_targets.os.path.isfile', return_value=True), patch('text_targets.os.path.isdir', return_value=False), patch('text_targets.os.path.getsize', return_value=1), patch('text_targets.subprocess.run', side_effect=runner) as process:
            status = text_targets.dependency_status('fixture-exe', 'fixture-data')
        self.assertTrue(status['ready'])
        self.assertEqual(status['languages'], dict(chi_sim=True, eng=True))
        self.assertEqual(process.call_args_list[1].args[0], ['fixture-exe', '--tessdata-dir', 'fixture-data', '--list-langs'])
        with patch('text_targets.os.path.isfile', return_value=True), patch('text_targets.os.path.isdir', return_value=False), patch('text_targets.os.path.getsize', return_value=1), patch('text_targets.subprocess.run', return_value=subprocess.CompletedProcess([], 0, b'not a Tesseract executable', b'')):
            self.assertFalse(text_targets.dependency_status('fixture-exe', 'fixture-data')['ready'])
        with patch('text_targets.os.path.isfile', side_effect=lambda p: not p.endswith('chi_sim.traineddata')), patch('text_targets.os.path.isdir', return_value=False), patch('text_targets.os.path.getsize', return_value=1), patch('text_targets.subprocess.run') as process:
            status = text_targets.dependency_status('fixture-exe', 'fixture-data')
            self.assertFalse(status['ready'])
            self.assertFalse(status['languages']['chi_sim'])
            process.assert_not_called()

    def test_public_ocr_sends_png_over_stdin_without_temporary_screen_file(self):
        from unittest.mock import patch
        png = png_bytes(100, 100)
        rows = (b'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
                b'5\t1\t1\t1\t1\t1\t10\t20\t40\t15\t95\tContinue\n')

        def runner(argv, **kwargs):
            if argv[-1] == '--version':
                return subprocess.CompletedProcess(argv, 0, b'tesseract 5.5.0', b'')
            if argv[-1] == '--list-langs':
                return subprocess.CompletedProcess(argv, 0, b'List of available languages (2):\nchi_sim\neng\n', b'')
            self.assertEqual(argv, ['fixture-exe', '--tessdata-dir', 'fixture-data', '-l', 'chi_sim+eng', '--psm', '6', 'stdin', 'stdout', 'tsv'])
            self.assertEqual(kwargs['input'], png)
            self.assertEqual(kwargs['timeout'], 7.5)
            self.assertTrue(kwargs['capture_output'])
            self.assertFalse(kwargs['check'])
            self.assertEqual(kwargs['env']['TESSDATA_PREFIX'], 'fixture-data')
            return subprocess.CompletedProcess(argv, 0, rows, b'')

        with patch('text_targets.os.path.isfile', return_value=True), patch('text_targets.os.path.isdir', return_value=False), patch('text_targets.os.path.getsize', return_value=1), patch('tempfile.mkstemp', side_effect=AssertionError('screen PNG must not be written to disk')), patch('text_targets.subprocess.run', side_effect=runner) as process:
            result = text_targets.text_targets(png, 100, 100, 'fixture-exe', 'fixture-data', timeout=7.5)
        self.assertEqual(process.call_count, 3)
        self.assertEqual(result['textTargets'], [dict(text='Continue', box=[10, 20, 50, 35], tap=[30, 27], confidence=95.0)])

    def test_ocr_executable_receives_bilingual_tsv_and_timeout_is_not_success(self):
        from unittest.mock import patch
        readiness = dict(ready=True, executable='fixture-exe', tessdata='fixture-data')
        rows = b'level\tpage_num\n'
        with patch('text_targets.dependency_status', return_value=readiness), patch('text_targets.subprocess.run', return_value=subprocess.CompletedProcess([], 0, rows, b'')) as process:
            self.assertEqual(text_targets.run_tesseract('fixture-exe', 'fixture-data', png_bytes(10, 10), 1), rows.decode())
            self.assertEqual(process.call_args.args[0], ['fixture-exe', '--tessdata-dir', 'fixture-data', '-l', 'chi_sim+eng', '--psm', '6', 'stdin', 'stdout', 'tsv'])
        for failure, code in [(subprocess.TimeoutExpired('fixture', 1), 'OCR_TIMEOUT'),
                              (OSError('unavailable'), 'OCR_UNAVAILABLE')]:
            with self.subTest(code=code), patch('text_targets.dependency_status', return_value=readiness), patch('text_targets.subprocess.run', side_effect=failure):
                with self.assertRaises(text_targets.InspectError) as error:
                    text_targets.run_tesseract('fixture-exe', 'fixture-data', png_bytes(10, 10), 1)
                self.assertEqual(error.exception.code, code)
        with patch('text_targets.dependency_status', return_value=readiness), patch('text_targets.subprocess.run', return_value=subprocess.CompletedProcess([], 1, b'', b'engine error')):
            with self.assertRaises(text_targets.InspectError) as error:
                text_targets.run_tesseract('fixture-exe', 'fixture-data', png_bytes(10, 10), 1)
            self.assertEqual(error.exception.code, 'OCR_FAILED')

    def test_regional_ocr_recovers_white_text_on_wechat_green_pill(self):
        from unittest.mock import patch
        try:
            from PIL import Image, ImageDraw
        except ImportError:
            self.skipTest('Pillow unavailable')
        import io
        # Draw a synthetic 1080x2400 screenshot with a WeChat green (#07C160) Send pill & white strokes at (900, 2100)-(1040, 2180)
        img = Image.new('RGB', (1080, 2400), (247, 247, 247))
        draw = ImageDraw.Draw(img)
        draw.rectangle([900, 2100, 1040, 2180], fill=(7, 193, 96))
        draw.rectangle([925, 2125, 960, 2155], fill=(255, 255, 255))
        draw.rectangle([980, 2125, 1015, 2155], fill=(255, 255, 255))
        buf = io.BytesIO()
        img.save(buf, format='PNG')
        raw_png = buf.getvalue()

        calls = []
        def fake_tesseract(exe, data, p, timeout, psm=6):
            calls.append((psm, text_targets.png_size(p)))
            header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
            if psm == 6:
                return header  # Standard binarization misses white-on-green 发送
            # psm 11 inverted button pass reads 发送 inside the padded 2x crop
            return header + '5\t1\t1\t1\t1\t1\t50\t40\t120\t60\t94.0\t发送\n'

        with patch('text_targets.run_tesseract', side_effect=fake_tesseract):
            result = text_targets.text_targets(
                raw_png, 1080, 2400, 'fake-exe', 'fake-data',
                region=[734, 672, 1080, 2400],
                transform=dict(crop=[0, 0, 1080, 2400], rotation=0, scaleX=1, scaleY=1),
            )
        self.assertEqual([c[0] for c in calls], [6, 11])
        self.assertEqual(len(result['textTargets']), 1)
        hit = result['textTargets'][0]
        self.assertEqual(hit['text'], '发送')
        self.assertTrue(880 <= hit['tap'][0] <= 1050, f"unexpected tap x: {hit['tap']}")
        self.assertTrue(2080 <= hit['tap'][1] <= 2190, f"unexpected tap y: {hit['tap']}")


if __name__ == "__main__":
    unittest.main()
