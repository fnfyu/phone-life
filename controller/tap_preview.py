"""Render a proposed tap on supplied pixels. This module never accesses a device."""
import base64
import io
import math

from PIL import Image, ImageDraw


def render(png, point):
    if not isinstance(point, dict) or any(type(point.get(k)) not in (int, float) or not math.isfinite(point[k]) for k in ('x', 'y')):
        raise ValueError('tap preview requires a finite image point')
    with Image.open(io.BytesIO(png)) as source:
        image = source.convert('RGB')
    width, height = image.size
    if not 0 <= point['x'] <= width or not 0 <= point['y'] <= height:
        raise ValueError('tap point is outside the supplied image viewport')
    x, y = round(point['x']), round(point['y'])
    x, y = max(0, min(width-1, x)), max(0, min(height-1, y))
    layout = list(image.convert('L').resize((16, 16), Image.Resampling.BILINEAR).tobytes())
    radius = max(80, min(180, round(min(width, height)*.16)))
    crop = [max(0, x-radius), max(0, y-radius), min(width, x+radius+1), min(height, y+radius+1)]
    marked = image.copy()
    draw = ImageDraw.Draw(marked)
    # A hollow center keeps the target visible. White underlay survives dark UI.
    for color, thickness in [('white', 5), ('#ed174c', 2)]:
        draw.ellipse((x-13, y-13, x+13, y+13), outline=color, width=thickness)
        for line in [(x-28, y, x-6, y), (x+6, y, x+28, y), (x, y-28, x, y-6), (x, y+6, x, y+28)]:
            draw.line(line, fill=color, width=thickness)
    detail = marked.crop(crop)
    detail = detail.resize((detail.width*2, detail.height*2), Image.Resampling.LANCZOS)

    def encode(value):
        output = io.BytesIO()
        value.save(output, format='PNG', compress_level=3)
        return base64.b64encode(output.getvalue()).decode('ascii')

    return {'png': encode(marked), 'detail': encode(detail), 'crop': crop,
            'width': width, 'height': height, 'point': {'x': x, 'y': y}, 'layout': layout}
