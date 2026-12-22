import base64
import io
import math
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PIL import Image
from tap_preview import render


class TapPreviewTest(unittest.TestCase):
    def source(self):
        image = Image.new('RGB', (270, 480), '#246080')
        output = io.BytesIO()
        image.save(output, format='PNG')
        return output.getvalue()

    def decode(self, data):
        return Image.open(io.BytesIO(base64.b64decode(data)))

    def test_marker_is_drawn_at_the_supplied_point_with_a_hollow_center(self):
        result = render(self.source(), {'x': 100, 'y': 200})
        marked = self.decode(result['png'])
        self.assertEqual(marked.size, (270, 480))
        self.assertEqual(marked.getpixel((100, 200)), (36, 96, 128))
        self.assertEqual(marked.getpixel((120, 200)), (237, 23, 76))
        self.assertEqual(result['point'], {'x': 100, 'y': 200})
        crop = result['crop']
        self.assertEqual(self.decode(result['detail']).size, ((crop[2]-crop[0])*2, (crop[3]-crop[1])*2))
        self.assertEqual(len(set(result['layout'])), 1, 'layout comes from original pixels, without the marker')

    def test_edge_crop_keeps_its_exact_original_coordinates(self):
        result = render(self.source(), {'x': 269, 'y': 479})
        self.assertEqual(result['crop'][2:], [270, 480])
        self.assertEqual(result['point'], {'x': 269, 'y': 479})

    def test_invalid_numbers_are_not_invented_as_points(self):
        for point in [{'x': math.nan, 'y': 1}, {'x': 1}, {'x': '1', 'y': 1}]:
            with self.assertRaises(ValueError):
                render(self.source(), point)


if __name__ == '__main__':
    unittest.main()
