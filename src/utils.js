export const CM_PER_METER = 100;
export const GRID_SIZE_CM = 50;
export const PIXELS_PER_METER = 60;
export const SNAP_ANGLE_DEGREES = 5;
export const SNAP_DISTANCE_PX = 10;

export function uid(prefix = "id") {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 11)}`;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function distance(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function numberRange(values) {
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
    count += 1;
  }
  return count ? { min, max, count } : null;
}

export function lerpPoint(a, b, t) {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

export function projectPointToSegment(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    return { point: start, t: 0, distance: distance(point, start) };
  }
  const t = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1);
  const projected = {
    x: start.x + dx * t,
    y: start.y + dy * t,
  };
  return { point: projected, t, distance: distance(point, projected) };
}

export function toPixels(meters) {
  return meters * PIXELS_PER_METER;
}

export function fromPixels(px) {
  return px / PIXELS_PER_METER;
}

export function roundTo(value, step) {
  return Math.round(value / step) * step;
}

export function roundMetersToFiveCm(meters) {
  return roundTo(meters, 0.05);
}

export function snapToAxis(start, point) {
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  const angle = Math.atan2(dy, dx) * (180 / Math.PI);
  const absAngle = Math.abs(angle);
  const nearHorizontal = absAngle <= SNAP_ANGLE_DEGREES || Math.abs(absAngle - 180) <= SNAP_ANGLE_DEGREES;
  const nearVertical = Math.abs(absAngle - 90) <= SNAP_ANGLE_DEGREES;

  if (nearHorizontal) {
    return { x: point.x, y: start.y };
  }

  if (nearVertical) {
    return { x: start.x, y: point.y };
  }

  return point;
}

export function polygonArea(points) {
  if (points.length < 3) return 0;
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    area += current.x * next.y - next.x * current.y;
  }
  return Math.abs(area / 2);
}

export function polygonCentroid(points) {
  if (!points.length) return { x: 0, y: 0 };
  let areaAccumulator = 0;
  let xAccumulator = 0;
  let yAccumulator = 0;

  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    const factor = current.x * next.y - next.x * current.y;
    areaAccumulator += factor;
    xAccumulator += (current.x + next.x) * factor;
    yAccumulator += (current.y + next.y) * factor;
  }

  const area = areaAccumulator / 2;
  if (Math.abs(area) < 1e-6) {
    return points[0];
  }
  return {
    x: xAccumulator / (6 * area),
    y: yAccumulator / (6 * area),
  };
}

export function pointKey(point) {
  return `${point.x.toFixed(3)}:${point.y.toFixed(3)}`;
}

export function samePoint(a, b, epsilon = 0.001) {
  return Math.abs(a.x - b.x) < epsilon && Math.abs(a.y - b.y) < epsilon;
}

export function nearestPoint(points, target, thresholdPx = SNAP_DISTANCE_PX) {
  let match = null;
  let smallest = thresholdPx;
  for (const point of points) {
    const currentDistance = Math.hypot(point.x - target.x, point.y - target.y);
    if (currentDistance <= smallest) {
      smallest = currentDistance;
      match = point;
    }
  }
  return match;
}

export function formatMeters(value) {
  return `${value.toFixed(2)} m`;
}

export function formatArea(value) {
  return `${value.toFixed(1)} m²`;
}

export function deepClone(value) {
  return structuredClone(value);
}
