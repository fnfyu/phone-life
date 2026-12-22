import type { RectPx, ScreenGeometry, ScreenImage } from './screen-types.js';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Image coordinates are continuous image-pixel coordinates. Crop is the
 * corresponding device-space viewport; rotation is image-to-device, not the
 * Android display orientation. Free dispatch may constrain a supplied point;
 * target regions and ordinary resolution keep strict bounds. */
export function imageRegionToDevice(
  image: ScreenImage,
  geometry: ScreenGeometry,
  bounds: RectPx | undefined,
  point: { x: number; y: number } | undefined,
  constrainPoint = false,
) {
  if (
    !finite(image.width) ||
    !finite(image.height) ||
    image.width <= 0 ||
    image.height <= 0 ||
    !image.transform ||
    !image.transform.crop.every(finite) ||
    !finite(image.transform.scaleX) ||
    !finite(image.transform.scaleY) ||
    image.transform.scaleX <= 0 ||
    image.transform.scaleY <= 0 ||
    ![0, 90, 180, 270].includes(image.transform.rotation)
  )
    throw Error('INVALID_IMAGE_TRANSFORM');
  const crop = image.transform.crop;
  if (
    crop[0] < 0 ||
    crop[1] < 0 ||
    crop[2] <= crop[0] ||
    crop[3] <= crop[1] ||
    crop[2] > geometry.width ||
    crop[3] > geometry.height
  )
    throw Error('INVALID_IMAGE_CROP');
  const constrain = constrainPoint && !bounds;
  const map = (x: number, y: number) => {
    let rx = x,
      ry = y;
    switch (image.transform.rotation) {
      case 90:
        rx = image.height - y;
        ry = x;
        break;
      case 180:
        rx = image.width - x;
        ry = image.height - y;
        break;
      case 270:
        rx = y;
        ry = image.width - x;
        break;
    }
    const p = {
      x: crop[0] + rx * image.transform.scaleX,
      y: crop[1] + ry * image.transform.scaleY,
    };
    return constrain
      ? {
          x: Math.max(crop[0], Math.min(crop[2] - 1, p.x)),
          y: Math.max(crop[1], Math.min(crop[3] - 1, p.y)),
        }
      : p;
  };
  if (
    bounds &&
    (!bounds.every(finite) ||
      bounds[0] < 0 ||
      bounds[1] < 0 ||
      bounds[2] <= bounds[0] ||
      bounds[3] <= bounds[1] ||
      bounds[2] > image.width ||
      bounds[3] > image.height)
  )
    throw Error('INVALID_IMAGE_BOUNDS');
  if (point && (!finite(point.x) || !finite(point.y))) throw Error('INVALID_IMAGE_POINT');
  if (point && constrain)
    point = {
      x: Math.max(0, Math.min(image.width, point.x)),
      y: Math.max(0, Math.min(image.height, point.y)),
    };
  else if (
    point &&
    (point.x < 0 || point.y < 0 || point.x >= image.width || point.y >= image.height)
  )
    throw Error('INVALID_IMAGE_POINT');
  let box: RectPx;
  if (bounds) {
    const points = [
      map(bounds[0], bounds[1]),
      map(bounds[2], bounds[1]),
      map(bounds[0], bounds[3]),
      map(bounds[2], bounds[3]),
    ];
    box = [
      Math.floor(Math.min(...points.map((p) => p.x))),
      Math.floor(Math.min(...points.map((p) => p.y))),
      Math.ceil(Math.max(...points.map((p) => p.x))),
      Math.ceil(Math.max(...points.map((p) => p.y))),
    ];
  } else {
    if (!point) throw Error('IMAGE_TARGET_MISSING');
    const p = map(point.x, point.y);
    box = [
      Math.max(0, Math.floor(p.x) - 12),
      Math.max(0, Math.floor(p.y) - 12),
      Math.min(geometry.width, Math.floor(p.x) + 12),
      Math.min(geometry.height, Math.floor(p.y) + 12),
    ];
  }
  const p = point ? map(point.x, point.y) : { x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2 };
  const mapped = { x: Math.floor(p.x), y: Math.floor(p.y) };
  if (
    box[0] < 0 ||
    box[1] < 0 ||
    box[2] > geometry.width ||
    box[3] > geometry.height ||
    box[2] <= box[0] ||
    box[3] <= box[1] ||
    mapped.x < box[0] ||
    mapped.x >= box[2] ||
    mapped.y < box[1] ||
    mapped.y >= box[3]
  )
    throw Error('TARGET_OUTSIDE_DEVICE');
  return { boundsPx: box, pointPx: mapped };
}
/** Inverse for GUI overlays only. It never changes an execution coordinate. */
export function devicePointToImage(
  point: { x: number; y: number },
  image: ScreenImage,
  geometry: ScreenGeometry,
) {
  imageRegionToDevice(image, geometry, [0, 0, image.width, image.height], undefined);
  const crop = image.transform.crop,
    rx = (point.x - crop[0]) / image.transform.scaleX,
    ry = (point.y - crop[1]) / image.transform.scaleY;
  switch (image.transform.rotation) {
    case 90:
      return { x: ry, y: image.height - rx };
    case 180:
      return { x: image.width - rx, y: image.height - ry };
    case 270:
      return { x: image.width - ry, y: rx };
    default:
      return { x: rx, y: ry };
  }
}
export function deviceRegionToImage(
  box: RectPx,
  image: ScreenImage,
  geometry: ScreenGeometry,
): RectPx {
  imageRegionToDevice(image, geometry, [0, 0, image.width, image.height], undefined);
  if (
    !box.every(finite) ||
    box[0] < 0 ||
    box[1] < 0 ||
    box[2] <= box[0] ||
    box[3] <= box[1] ||
    box[2] > geometry.width ||
    box[3] > geometry.height
  )
    throw Error('INVALID_DEVICE_BOUNDS');
  const crop = image.transform.crop;
  const map = (x: number, y: number) => {
    const rx = (x - crop[0]) / image.transform.scaleX,
      ry = (y - crop[1]) / image.transform.scaleY;
    switch (image.transform.rotation) {
      case 90:
        return { x: ry, y: image.height - rx };
      case 180:
        return { x: image.width - rx, y: image.height - ry };
      case 270:
        return { x: image.width - ry, y: rx };
      default:
        return { x: rx, y: ry };
    }
  };
  const points = [
    map(box[0], box[1]),
    map(box[2], box[1]),
    map(box[0], box[3]),
    map(box[2], box[3]),
  ];
  const r: RectPx = [
    Math.min(...points.map((p) => p.x)),
    Math.min(...points.map((p) => p.y)),
    Math.max(...points.map((p) => p.x)),
    Math.max(...points.map((p) => p.y)),
  ];
  if (r[0] < -0.01 || r[1] < -0.01 || r[2] > image.width + 0.01 || r[3] > image.height + 0.01)
    throw Error('DEVICE_TARGET_OUTSIDE_CURRENT_IMAGE');
  return r;
}
