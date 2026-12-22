"""Private attachment reader. One bounded JSON request on stdin; never opens input paths.

Only the host's trusted AssetLibrary supplies bytes. Document content is data, never
configuration. No network, macros, external relationships, or OCR executables run.
"""
from __future__ import annotations
import base64
import hashlib
import io
import json
import sys
import zipfile
import posixpath
from xml.etree import ElementTree as ET

MAX_INPUT = 16 * 1024 * 1024
MAX_REQUEST = MAX_INPUT * 4 // 3 + 65536
MAX_TEXT = 2400
MAX_FRAGMENTS = 40000


class ReaderError(Exception):
    pass


def safe_package(data, for_layout=False):
    archive = zipfile.ZipFile(io.BytesIO(data))
    infos = archive.infolist()
    if len(infos) > 4096 or sum(item.file_size for item in infos) > 64 * 1024 * 1024:
        raise ReaderError('ARCHIVE_EXPANSION_LIMIT')
    names = set()
    for item in infos:
        name = item.filename
        if name in names or name.startswith(('/', '\\')) or '\\' in name or '..' in name.split('/') or ':' in name:
            raise ReaderError('UNSAFE_ARCHIVE_PATH')
        names.add(name)
        if item.flag_bits & 1 or (item.external_attr >> 16) & 0o170000 == 0o120000:
            raise ReaderError('ENCRYPTED_OR_LINKED_ARCHIVE')
        if item.file_size > 16 * 1024 * 1024 or item.file_size > max(1, item.compress_size) * 1000:
            raise ReaderError('ARCHIVE_EXPANSION_LIMIT')
        if 'vbaproject' in name.lower() or name.lower().endswith(('.bin', '.exe', '.dll')) and 'activex' in name.lower():
            raise ReaderError('MACRO_PACKAGE_REJECTED')
        if name.lower().endswith(('.xml', '.rels')):
            xml = archive.read(name)
            upper = xml.replace(b'\x00', b'').upper()
            if b'<!DOCTYPE' in upper or b'<!ENTITY' in upper:
                raise ReaderError('XML_ENTITIES_REJECTED')
            if name.startswith('xl/worksheets/'):
                root = ET.fromstring(xml)
                if sum(1 for node in root.iter() if node.tag.rsplit('}', 1)[-1] == 'c') > 100000:
                    raise ReaderError('WORKBOOK_CELL_LIMIT')
            if for_layout:
                root = ET.fromstring(xml)
                if any(node.attrib.get('TargetMode') == 'External' for node in root.iter()):
                    raise ReaderError('LAYOUT_EXTERNAL_RELATIONSHIP_REJECTED')
                if any(word in upper for word in (b'DDEAUTO', b'DDE ', b'INCLUDETEXT', b'INCLUDEPICTURE', b'WEBSERVICE(', b'RTD(', b'<OLEOBJECT', b'<EXTERNALREFERENCE')):
                    raise ReaderError('LAYOUT_ACTIVE_CONTENT_REJECTED')
    return archive


W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'


def docx_blocks(archive, request, unsupported):
    blocks = []
    main = 'word/document.xml'
    extras = sorted(n for n in archive.namelist() if n.startswith(('word/header', 'word/footer', 'word/footnotes', 'word/endnotes')) and n.endswith('.xml'))
    for part in [main] + extras:
        root = ET.fromstring(archive.read(part))
        rel_name = posixpath.dirname(part) + '/_rels/' + posixpath.basename(part) + '.rels'
        relationships = {}
        if rel_name in archive.namelist():
            for rel in ET.fromstring(archive.read(rel_name)):
                if rel.attrib.get('TargetMode') == 'External':
                    continue
                relationships[rel.attrib.get('Id')] = posixpath.normpath(posixpath.join(posixpath.dirname(part), rel.attrib.get('Target', '')))
        nodes = list(root.find(W + 'body')) if part == main else list(root)
        for index, node in enumerate(nodes):
            if node.tag == W + 'sectPr':
                continue
            kind = 'table' if node.tag == W + 'tbl' else 'paragraph' if node.tag == W + 'p' else 'note' if node.tag in (W + 'footnote', W + 'endnote') else 'block'
            if kind == 'table':
                lines = []
                for row in node.findall(W + 'tr'):
                    lines.append(' | '.join(''.join(t.text or '' for t in cell.iter(W + 't')) for cell in row.findall(W + 'tc')))
                text = '\n'.join(lines)
            else:
                text = ''.join(t.text or '' for t in node.iter(W + 't'))
            images = []
            for blip in node.iter(A + 'blip'):
                target = relationships.get(blip.attrib.get(R + 'embed'))
                if target and target in archive.namelist():
                    try:
                        images.extend(image_tiles(archive.read(target), request))
                    except ReaderError:
                        raise
                    except Exception:
                        unsupported.append({'code': 'EMBEDDED_IMAGE_UNSUPPORTED', 'message': 'An embedded image could not be decoded.', 'blocksCompletion': True})
            if text or images:
                blocks.append({'id': part + ':' + str(index + 1), 'kind': kind, 'label': part + ' ' + kind + ' ' + str(index + 1), 'text': text, 'images': images})
    unsupported.append({'code': 'NO_LAYOUT', 'message': 'Logical Word paragraphs/tables are read; no Word page count is inferred. Layout requires the explicitly supplied bundled LibreOffice adapter.'})
    return blocks


def xlsx_blocks(data, request, unsupported):
    from openpyxl import load_workbook
    from datetime import date, datetime, time
    source = load_workbook(io.BytesIO(data), read_only=False, data_only=False, keep_links=False)
    cached = load_workbook(io.BytesIO(data), read_only=False, data_only=True, keep_links=False)
    blocks = []
    cell_count = 0
    def display(value):
        if isinstance(value, (date, datetime, time)):
            return value.isoformat()
        return json.dumps(value, ensure_ascii=False, default=str)
    try:
        for index, sheet in enumerate(source.worksheets):
            lines = ['Worksheet ' + sheet.title + ' state=' + sheet.sheet_state]
            # Iterate only physically stored cells. Sheet dimensions can be attacker inflated.
            cells = sorted(sheet._cells.values(), key=lambda c: (c.row, c.column))
            cell_count += len(cells)
            if cell_count > 100000:
                raise ReaderError('WORKBOOK_CELL_LIMIT')
            for cell in cells:
                if cell.value is None:
                    continue
                if cell.data_type == 'f':
                    value = cached[sheet.title][cell.coordinate].value
                    lines.append(cell.coordinate + ' formula=' + str(cell.value) + ' cached=' + display(value) + ' resultSource=' + ('stored-workbook-cache (not recalculated; may be stale)' if value is not None else 'missing-cache (not calculated)'))
                else:
                    lines.append(cell.coordinate + ' type=' + cell.data_type + ' value=' + display(cell.value))
            for merged in sheet.merged_cells.ranges:
                lines.append('Merged cells ' + str(merged))
            images = []
            for picture in sheet._images:
                images.extend(image_tiles(picture._data(), request))
            if sheet._charts:
                unsupported.append({'code': 'WORKSHEET_CHART_LAYOUT', 'message': 'Worksheet native charts require bundled LibreOffice layout; cells remain available.'})
            blocks.append({'id': 'worksheet:' + str(index + 1), 'kind': 'worksheet', 'label': sheet.title, 'text': '\n'.join(lines), 'images': images})
    finally:
        source.close()
        cached.close()
    unsupported.append({'code': 'NO_LAYOUT', 'message': 'Worksheet cells and stored formula results read; no print pagination is inferred.'})
    return blocks


def pptx_blocks(data, request, unsupported):
    from pptx import Presentation
    presentation = Presentation(io.BytesIO(data))
    if len(presentation.slides) > 2000:
        raise ReaderError('SLIDE_LIMIT')
    blocks = []
    for index, slide in enumerate(presentation.slides):
        lines, images = [], []
        def shapes_text(shapes, depth=0):
            if depth > 20:
                raise ReaderError('SHAPE_DEPTH_LIMIT')
            for shape in shapes:
                if getattr(shape, 'has_text_frame', False):
                    lines.append(shape.text_frame.text)
                if getattr(shape, 'has_table', False):
                    for row in shape.table.rows:
                        lines.append(' | '.join(cell.text for cell in row.cells))
                if getattr(shape, 'has_chart', False):
                    chart = shape.chart
                    lines.append('Native chart type=' + str(chart.chart_type) + ' (stored chart data; not recalculated)')
                    if chart.has_title and chart.chart_title.has_text_frame:
                        lines.append('Chart title: ' + chart.chart_title.text_frame.text)
                    for plot in chart.plots:
                        try:
                            lines.append('Categories: ' + ', '.join(str(c.label) for c in plot.categories))
                        except (AttributeError, ValueError):
                            pass
                    for series in chart.series:
                        values = {}
                        for field in ('values', 'x_values', 'y_values', 'bubble_sizes'):
                            try:
                                values[field] = list(getattr(series, field))
                            except (AttributeError, TypeError, ValueError):
                                pass
                        lines.append('Series ' + str(series.name) + ': ' + json.dumps(values, ensure_ascii=False, default=str))
                if hasattr(shape, 'image'):
                    images.extend(image_tiles(shape.image.blob, request))
                if hasattr(shape, 'shapes'):
                    shapes_text(shape.shapes, depth + 1)
                if shape.shape_type in (7, 10, 16):
                    unsupported.append({'code': 'SLIDE_DYNAMIC_CONTENT', 'message': 'OLE/media content is never executed; bundled layout may expose its static appearance.', 'blocksCompletion': True})
        shapes_text(slide.shapes)
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
            lines.append('Speaker notes: ' + slide.notes_slide.notes_text_frame.text)
        blocks.append({'id': 'slide:' + str(index + 1), 'kind': 'slide', 'label': 'Slide ' + str(index + 1), 'text': '\n'.join(lines), 'images': images})
    unsupported.append({'code': 'NO_LAYOUT', 'message': 'Slide text/tables/native charts/pictures read; animations and exact composition are not inferred.'})
    return blocks


def pdf_blocks(data, request, unsupported):
    try:
        import fitz
    except ImportError:
        unsupported.append({'code': 'PDF_DEPENDENCY_MISSING', 'message': 'Use an isolated reader venv with PyMuPDF==1.27.2, derived from bundledPython; do not install globally.', 'blocksCompletion': True})
        return []
    from math import ceil, isfinite
    blocks = []
    text_size = 0
    with fitz.open(stream=data, filetype='pdf') as document:
        if document.needs_pass:
            raise ReaderError('ENCRYPTED_PDF_UNSUPPORTED')
        if document.page_count > 2000:
            raise ReaderError('PDF_PAGE_LIMIT')
        for index, page in enumerate(document):
            text = page.get_text('text', sort=True)
            text_size += len(text)
            if text_size > 32 * 1024 * 1024:
                raise ReaderError('DOCUMENT_TEXT_LIMIT')
            scale = 2
            width, height = ceil(page.rect.width * scale), ceil(page.rect.height * scale)
            if not isfinite(width) or not isfinite(height) or width < 1 or height < 1 or width * height > 32 * 1024 * 1024:
                raise ReaderError('PDF_PAGE_PIXEL_LIMIT')
            # Reuse validated pixel geometry without materializing every PDF page.
            crop = request.get('crop') or {'x': 0, 'y': 0, 'width': width, 'height': height}
            tile = request.get('tile') or {'width': 1024, 'height': 1024}
            rectangles = tile_rectangles(width, height, crop, tile)
            request['_tileCount'] += len(rectangles)
            if request['_tileCount'] > MAX_FRAGMENTS:
                raise ReaderError('IMAGE_TILE_LIMIT')
            pieces = [{'pdf': data, 'page': index, 'renderScale': scale, 'crop': rect, 'sourceWidth': width, 'sourceHeight': height} for rect in rectangles]
            if not text.strip():
                unsupported.append({'code': 'NO_TEXT_LAYER', 'message': 'Page ' + str(index + 1) + ' has no extracted text layer. Original page pixels supplied; OCR is not claimed.'})
            blocks.append({'id': 'page:' + str(index + 1), 'kind': 'page', 'label': 'PDF page ' + str(index + 1), 'text': text, 'images': pieces})
    return blocks


def tile_rectangles(width, height, crop, tile):
    if not isinstance(crop, dict) or set(crop) != {'x', 'y', 'width', 'height'} or any(type(v) is not int for v in crop.values()):
        raise ReaderError('INVALID_CROP')
    x, y, w, h = (crop[k] for k in ('x', 'y', 'width', 'height'))
    if x < 0 or y < 0 or w < 1 or h < 1 or x + w > width or y + h > height:
        raise ReaderError('CROP_OUT_OF_BOUNDS')
    if not isinstance(tile, dict) or set(tile) != {'width', 'height'} or any(type(v) is not int or not 1 <= v <= 2048 for v in tile.values()):
        raise ReaderError('INVALID_TILE')
    if ((w + tile['width'] - 1) // tile['width']) * ((h + tile['height'] - 1) // tile['height']) > MAX_FRAGMENTS:
        raise ReaderError('IMAGE_TILE_LIMIT')
    return [{'x': left, 'y': top, 'width': min(tile['width'], x + w - left), 'height': min(tile['height'], y + h - top)}
            for top in range(y, y + h, tile['height']) for left in range(x, x + w, tile['width'])]


def image_tiles(blob, request):
    from PIL import Image
    import warnings
    Image.MAX_IMAGE_PIXELS = 32 * 1024 * 1024
    digest = hashlib.sha256(blob).hexdigest()
    image = request['_imageCache'].get(digest)
    if image is None:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            image = Image.open(io.BytesIO(blob))
            pixels = image.width * image.height
            if pixels + request['_decodedPixels'] > 32 * 1024 * 1024:
                raise ReaderError('IMAGE_PIXEL_LIMIT')
            if getattr(image, 'n_frames', 1) != 1:
                raise ReaderError('ANIMATED_IMAGE_UNSUPPORTED')
            request['_decodedPixels'] += pixels
            image.load()
        request['_imageCache'][digest] = image
    width, height = image.size
    crop = request.get('crop') or {'x': 0, 'y': 0, 'width': width, 'height': height}
    tile = request.get('tile') or {'width': 1024, 'height': 1024}
    rectangles = tile_rectangles(width, height, crop, tile)
    request['_tileCount'] += len(rectangles)
    if request['_tileCount'] > MAX_FRAGMENTS:
        raise ReaderError('IMAGE_TILE_LIMIT')
    return [{'image': image, 'crop': rect, 'sourceWidth': width, 'sourceHeight': height} for rect in rectangles]


def encode_frame(piece, sha, index):
    rect = piece['crop']
    if 'pdf' in piece:
        import fitz
        from PIL import Image
        scale = piece['renderScale']
        with fitz.open(stream=piece['pdf'], filetype='pdf') as document:
            clip = fitz.Rect(rect['x'] / scale, rect['y'] / scale, (rect['x'] + rect['width']) / scale, (rect['y'] + rect['height']) / scale)
            pixmap = document[piece['page']].get_pixmap(matrix=fitz.Matrix(scale, scale), clip=clip, colorspace=fitz.csRGB, alpha=False)
            image = Image.frombytes('RGB', (pixmap.width, pixmap.height), pixmap.samples)
    else:
        image = piece['image'].crop((rect['x'], rect['y'], rect['x'] + rect['width'], rect['y'] + rect['height']))
    image = image.convert('RGBA' if 'A' in image.getbands() else 'RGB')
    buffer = io.BytesIO()
    image.save(buffer, 'PNG')
    raw = buffer.getvalue()
    if len(raw) > 8 * 1024 * 1024:
        raise ReaderError('FRAME_OUTPUT_LIMIT_USE_SMALLER_TILE')
    digest = hashlib.sha256(raw).hexdigest()
    return {'ref': 'attachment:' + sha + ':frame:' + str(index), 'mime': 'image/png', 'data': base64.b64encode(raw).decode(),
            'source': 'attachment', 'phoneActionable': False, 'width': image.width, 'height': image.height,
            'scale': piece.get('renderScale', 1), 'crop': rect, 'sourceWidth': piece['sourceWidth'], 'sourceHeight': piece['sourceHeight'],
            'sha256': digest, 'coverage': {'areaRatio': rect['width'] * rect['height'] / (piece['sourceWidth'] * piece['sourceHeight'])}}


def read_document(request):
    request = dict(request)
    request['_imageCache'] = {}
    request['_decodedPixels'] = 0
    request['_tileCount'] = 0
    encoded = request.get('data', '')
    if not isinstance(encoded, str) or len(encoded) > MAX_INPUT * 4 // 3 + 8:
        raise ReaderError('INPUT_LIMIT')
    try:
        data = base64.b64decode(encoded, validate=True)
    except Exception:
        raise ReaderError('INVALID_BASE64')
    if not data or len(data) > MAX_INPUT:
        raise ReaderError('INPUT_LIMIT')
    sha = hashlib.sha256(data).hexdigest()
    if sha != request.get('sha256'):
        raise ReaderError('HASH_MISMATCH')
    limit = request.get('limit', 3)
    start = request.get('offset', 0)
    chars = request.get('maxTextChars', MAX_TEXT)
    if type(limit) is not int or not 1 <= limit <= 3 or type(start) is not int or start < 0 or type(chars) is not int or not 128 <= chars <= MAX_TEXT:
        raise ReaderError('INVALID_OPTIONS')
    extension = request.get('extension', '').lower()
    unsupported = []
    blocks = []
    if extension == '.txt':
        try:
            text = data.decode('utf-8-sig')
        except UnicodeError:
            raise ReaderError('TEXT_ENCODING_UNSUPPORTED')
        blocks.append({'id': 'text:1', 'kind': 'text', 'label': 'Original text', 'text': text})
    elif extension == '.pdf':
        blocks = pdf_blocks(data, request, unsupported)
    elif extension == '.docx':
        with safe_package(data, request.get('layoutPreflight') is True) as archive:
            blocks = docx_blocks(archive, request, unsupported)
    elif extension == '.xlsx':
        with safe_package(data, request.get('layoutPreflight') is True):
            blocks = xlsx_blocks(data, request, unsupported)
    elif extension == '.pptx':
        with safe_package(data, request.get('layoutPreflight') is True):
            blocks = pptx_blocks(data, request, unsupported)
    elif extension in ('.png', '.jpg', '.jpeg', '.webp', '.gif'):
        blocks.append({'id': 'image:1', 'kind': 'image', 'label': 'Original image pixels', 'images': image_tiles(data, request)})
    else:
        unsupported.append({'code': 'UNSUPPORTED_FORMAT', 'message': 'This format has no original-content reader.'})
    fragments = []
    spans = []
    for block in blocks:
        text = block.get('text', '')
        chunks = [{'text': text[i:i + chars]} for i in range(0, len(text), chars)]
        for image_index, piece in enumerate(block.get('images', [])):
            if image_index < len(chunks):
                chunks[image_index]['_image'] = piece
            else:
                chunks.append({'text': '', '_image': piece})
        chunks = chunks or [{'text': ''}]
        first = len(fragments)
        for part, chunk in enumerate(chunks):
            fragments.append({'id': block['id'], 'kind': block['kind'], 'label': block['label'], **chunk,
                              'part': part + 1, 'parts': len(chunks), 'fragment': len(fragments)})
        spans.append({'id': block['id'], 'kind': block['kind'], 'start': first, 'end': len(fragments)})
        if len(fragments) > MAX_FRAGMENTS:
            raise ReaderError('DOCUMENT_COMPLEXITY_LIMIT')
    if start > len(fragments):
        raise ReaderError('CURSOR_OUT_OF_RANGE')
    selected = fragments[start:start + limit]
    frames = []
    for unit in selected:
        piece = unit.pop('_image', None)
        if piece:
            frame = encode_frame(piece, sha, unit['fragment'])
            frames.append(frame)
            unit['frameRefs'] = [frame['ref']]
    return {'sha256': sha, 'units': selected, 'spans': spans, 'totalUnits': len(spans) if blocks else None,
            'totalFragments': len(fragments), 'nextOffset': start + len(selected) if start + len(selected) < len(fragments) else None,
            'unsupported': unsupported, 'frames': frames}


def main():
    try:
        raw = sys.stdin.buffer.read(MAX_REQUEST + 1)
        if len(raw) > MAX_REQUEST:
            raise ReaderError('REQUEST_LIMIT')
        request = json.loads(raw)
        if not isinstance(request, dict):
            raise ReaderError('INVALID_REQUEST')
        result = read_document(request)
        output = {'ok': True, 'result': result}
    except ReaderError as error:
        output = {'ok': False, 'error': str(error)}
    except Exception:
        # Never echo private document text, filenames or library exception payloads.
        output = {'ok': False, 'error': 'INVALID_OR_UNSUPPORTED_DOCUMENT'}
    sys.stdout.write(json.dumps(output, ensure_ascii=True, separators=(',', ':')))


if __name__ == '__main__':
    main()
