import { createCadImportCommitInput, createCadImportIssue } from "./types.js";
import { buildCadImportReport } from "./importReport.js";
import { numberRange } from "../utils.js";

export const CAD_POSTPROCESS_SHORT_SEGMENT_METERS = 0.05;
export const CAD_POSTPROCESS_DEGENERATE_SEGMENT_METERS = 0.001;
export const CAD_POSTPROCESS_ENDPOINT_SNAP_METERS = 0.01;
export const CAD_POSTPROCESS_DUPLICATE_TOLERANCE_METERS = 0.01;
export const CAD_POSTPROCESS_ARC_MAX_STEP_RADIANS = Math.PI / 36;
export const CAD_POSTPROCESS_WALL_FACE_MIN_LENGTH_METERS = 0.75;
export const CAD_POSTPROCESS_COLUMN_FACE_MIN_LENGTH_METERS = 0.12;
export const CAD_POSTPROCESS_WALL_FACE_MIN_OFFSET_METERS = 0.06;
export const CAD_POSTPROCESS_WALL_FACE_MAX_OFFSET_METERS = 0.35;
export const CAD_POSTPROCESS_COLUMN_FACE_MAX_OFFSET_METERS = 0.8;
export const CAD_POSTPROCESS_WALL_FACE_MAX_ANGLE_DEGREES = 3;
export const CAD_POSTPROCESS_WALL_FACE_MIN_OVERLAP_RATIO = 0.92;
export const CAD_POSTPROCESS_COLLINEAR_MERGE_TOLERANCE_METERS = 0.03;
export const CAD_POSTPROCESS_SAME_LENGTH_OVERLAP_TOLERANCE_METERS = 0.01;
export const CAD_POSTPROCESS_SAME_LENGTH_OVERLAP_MIN_RATIO = 0.8;

export const WALL_PAIR_MAX_ANGLE_DEG = 3;
export const WALL_PAIR_MIN_OFFSET_M = 0.06;
export const WALL_PAIR_MAX_OFFSET_M = 0.50;
export const WALL_PAIR_MIN_OVERLAP_RATIO = 0.80;

export const CAD_DEFAULT_WALL_THICKNESS_METERS = 0.2;
export const CAD_DEFAULT_WALL_HEIGHT_METERS = 2.88;
export const CAD_DEFAULT_BEAM_THICKNESS_METERS = 0.2;
export const CAD_DEFAULT_BEAM_HEIGHT_METERS = 0.3;
export const CAD_DEFAULT_BEAM_BASE_HEIGHT_METERS = 2.5;
export const CAD_DEFAULT_OPENING_HEIGHT_METERS = 2.1;
export const CAD_DEFAULT_OPENING_BASE_HEIGHT_METERS = 0;
export const CAD_OPENING_ATTACH_MAX_DISTANCE_METERS = 0.05;
export const CAD_OPENING_ATTACH_MAX_ANGLE_DEGREES = 12;
export const CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS = 0.01;
export const CAD_REQUIRED_OPENING_INFER_MAX_DISTANCE_METERS = 0.18;
export const CAD_REQUIRED_OPENING_INFER_MAX_EXTENSION_METERS = 1;
export const CAD_REQUIRED_OPENING_INFER_MIN_LENGTH_METERS = 0.2;
export const CAD_REQUIRED_OPENING_INFER_MAX_LENGTH_METERS = 4;
export const CAD_REQUIRED_OPENING_CLUSTER_GAP_METERS = 0.35;
export const CAD_REQUIRED_OPENING_CLUSTER_MAX_DISTANCE_METERS = 0.45;
export const CAD_REQUIRED_OPENING_CLUSTER_MIN_WIDTH_METERS = 0.45;
export const CAD_REQUIRED_OPENING_CLUSTER_MAX_WIDTH_METERS = 4;
export const CAD_REQUIRED_OPENING_CLUSTER_MERGE_GAP_METERS = 0.05;
export const CAD_REQUIRED_OPENING_UNATTACHED_CODE = "cad_required_openings_unattached";

function normalizePoint(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y)
    ? { x: point.x, y: point.y }
    : null;
}

function subtractPoint(point, offset) {
  return {
    x: point.x - offset.x,
    y: point.y - offset.y,
  };
}

function pointDistance(left, right) {
  return Math.hypot(right.x - left.x, right.y - left.y);
}

function normalizeOffset(offset) {
  return {
    x: Number.isFinite(offset?.x) ? offset.x : 0,
    y: Number.isFinite(offset?.y) ? offset.y : 0,
  };
}

function normalizeSourceColorHex(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}

function buildSourceColorFields(group, segment) {
  const sourceColorHex = normalizeSourceColorHex(group?.colorHex) || normalizeSourceColorHex(segment?.sourceColorHex);
  const sourceAciColor = Number.isFinite(group?.aciColor)
    ? group.aciColor
    : Number.isFinite(segment?.sourceAciColor)
      ? segment.sourceAciColor
      : null;
  return {
    ...(sourceColorHex ? { sourceColorHex } : {}),
    ...(Number.isFinite(sourceAciColor) ? { sourceAciColor } : {}),
  };
}

function normalizePostprocessRole(role) {
  return role === "wall" || role === "beam" || role === "opening" ? role : "ignore";
}

function isColumnOrPillarHint(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!normalized) {
    return false;
  }
  return /(^|[-_ .])(column|columns|pillar|pillars)([-_ .]|$)/.test(normalized)
    || normalized.includes("柱子")
    || normalized.includes("柱");
}

function hasColumnOrPillarSourceHint(group = {}) {
  if (isColumnOrPillarHint(group.layerName)) {
    return true;
  }
  return (Array.isArray(group.entities) ? group.entities : []).some((entity) => (
    isColumnOrPillarHint(entity?.sourceBlockName)
    || isColumnOrPillarHint(entity?.sourceInsertLayer)
    || isColumnOrPillarHint(entity?.plainText)
    || isColumnOrPillarHint(entity?.text)
  ));
}

function createWarning(code, message, groupId) {
  return createCadImportIssue({
    code,
    message,
    severity: "warning",
    groupId: typeof groupId === "string" ? groupId : null,
  });
}

function createError(code, message, groupId) {
  return createCadImportIssue({
    code,
    message,
    severity: "error",
    groupId: typeof groupId === "string" ? groupId : null,
  });
}

function normalizeIdPart(value, fallback) {
  if (typeof value !== "string" || !value.trim()) {
    return fallback;
  }
  return value.trim().replace(/[^a-zA-Z0-9_-]+/g, "-");
}

function createOutputId(kind, groupId, index) {
  return `${kind}-${normalizeIdPart(groupId, "group")}-${index + 1}`;
}

function getSegmentLength(segment) {
  return pointDistance(segment.start, segment.end);
}

function getLineEndpoints(entity = {}) {
  const start = normalizePoint(entity.start) || normalizePoint(entity.vertices?.[0]);
  const end = normalizePoint(entity.end) || normalizePoint(entity.vertices?.[1]);
  return start && end ? { start, end } : null;
}

function getPolylinePoints(entity = {}) {
  const points = Array.isArray(entity.points) ? entity.points : entity.vertices;
  return Array.isArray(points) ? points.map(normalizePoint).filter(Boolean) : [];
}

function normalizeArcAngles(entity = {}) {
  const startAngle = Number.isFinite(entity.startAngle) ? entity.startAngle : 0;
  if (Number.isFinite(entity.angleLength)) {
    const angleLength = Math.abs(entity.angleLength);
    return { startAngle, endAngle: startAngle + angleLength };
  }
  let endAngle = Number.isFinite(entity.endAngle) ? entity.endAngle : startAngle;
  while (endAngle < startAngle) {
    endAngle += Math.PI * 2;
  }
  return { startAngle, endAngle };
}

function copySegmentMetadata(entity = {}) {
  const sourceEntityKind = entity.kind || entity.type || null;
  return {
    sourceEntityKind: typeof sourceEntityKind === "string" ? sourceEntityKind : null,
    sourceEntityId: typeof entity.sourceEntityId === "string" ? entity.sourceEntityId : null,
    widthMeters: Number.isFinite(entity.widthMeters)
      ? entity.widthMeters
      : Number.isFinite(entity.width)
        ? entity.width
        : Number.isFinite(entity.constantWidth)
          ? entity.constantWidth
          : null,
    thicknessMeters: Number.isFinite(entity.thicknessMeters) ? entity.thicknessMeters : null,
    heightMeters: Number.isFinite(entity.heightMeters) ? entity.heightMeters : null,
    baseHeightMeters: Number.isFinite(entity.baseHeightMeters) ? entity.baseHeightMeters : null,
    sourceColorHex: normalizeSourceColorHex(entity.colorHex),
    sourceAciColor: Number.isFinite(entity.aciColor) ? entity.aciColor : null,
  };
}

function entityToSegments(entity = {}) {
  const metadata = copySegmentMetadata(entity);
  switch (entity.kind || entity.type) {
    case "LINE": {
      const endpoints = getLineEndpoints(entity);
      return endpoints ? [{ ...metadata, kind: "LINE", ...endpoints }] : [];
    }
    case "LWPOLYLINE":
    case "POLYLINE": {
      const points = getPolylinePoints(entity);
      if (points.length < 2) {
        return [];
      }
      const segments = [];
      for (let index = 0; index < points.length - 1; index += 1) {
        segments.push({
          ...metadata,
          kind: "LINE",
          start: points[index],
          end: points[index + 1],
        });
      }
      if (entity.closed === true || entity.shape === true) {
        segments.push({
          ...metadata,
          kind: "LINE",
          start: points[points.length - 1],
          end: points[0],
        });
      }
      return segments;
    }
    case "ARC": {
      const center = normalizePoint(entity.center);
      const radius = Number.isFinite(entity.radius) ? entity.radius : null;
      if (!center || radius === null || radius <= 0) {
        return [];
      }
      const { startAngle, endAngle } = normalizeArcAngles(entity);
      const sweep = endAngle - startAngle;
      if (sweep <= 0) {
        return [];
      }
      const segmentCount = Math.max(1, Math.ceil(sweep / CAD_POSTPROCESS_ARC_MAX_STEP_RADIANS));
      const step = sweep / segmentCount;
      const segments = [];
      for (let index = 0; index < segmentCount; index += 1) {
        const angleA = startAngle + step * index;
        const angleB = startAngle + step * (index + 1);
        segments.push({
          ...metadata,
          kind: "LINE",
          start: {
            x: center.x + Math.cos(angleA) * radius,
            y: center.y + Math.sin(angleA) * radius,
          },
          end: {
            x: center.x + Math.cos(angleB) * radius,
            y: center.y + Math.sin(angleB) * radius,
          },
        });
      }
      return segments;
    }
    default:
      return [];
  }
}

function approximatelyEqualPoints(left, right, tolerance) {
  return pointDistance(left, right) <= tolerance;
}

function segmentsAreEquivalent(left, right, tolerance) {
  return (
    (approximatelyEqualPoints(left.start, right.start, tolerance) && approximatelyEqualPoints(left.end, right.end, tolerance))
    || (approximatelyEqualPoints(left.start, right.end, tolerance) && approximatelyEqualPoints(left.end, right.start, tolerance))
  );
}

function snapPoint(point, anchors, tolerance) {
  for (const anchor of anchors) {
    if (pointDistance(point, anchor) <= tolerance) {
      return { point: anchor, snapped: !approximatelyEqualPoints(point, anchor, 0) };
    }
  }
  const anchor = { x: point.x, y: point.y };
  anchors.push(anchor);
  return { point: anchor, snapped: false };
}

function inferThicknessMeters(segment, fallback) {
  if (Number.isFinite(segment.thicknessMeters) && segment.thicknessMeters > 0) {
    return segment.thicknessMeters;
  }
  if (Number.isFinite(segment.widthMeters) && segment.widthMeters > 0) {
    return segment.widthMeters;
  }
  return fallback;
}

function inferHeightMeters(segment, fallback) {
  return Number.isFinite(segment.heightMeters) && segment.heightMeters > 0 ? segment.heightMeters : fallback;
}

function inferBaseHeightMeters(segment, fallback) {
  return Number.isFinite(segment.baseHeightMeters) && segment.baseHeightMeters >= 0 ? segment.baseHeightMeters : fallback;
}

function toOpeningRotationDegrees(segment) {
  return Math.atan2(segment.end.y - segment.start.y, segment.end.x - segment.start.x) * (180 / Math.PI);
}

function getSegmentVector(segment) {
  return {
    x: segment.end.x - segment.start.x,
    y: segment.end.y - segment.start.y,
  };
}

function getPointProjectionOnSegment(point, segment) {
  const vector = getSegmentVector(segment);
  const lengthSquared = vector.x * vector.x + vector.y * vector.y;
  if (lengthSquared <= 0) {
    return null;
  }

  const t = ((point.x - segment.start.x) * vector.x + (point.y - segment.start.y) * vector.y) / lengthSquared;
  return {
    t,
    point: {
      x: segment.start.x + vector.x * t,
      y: segment.start.y + vector.y * t,
    },
  };
}

function getPointDistanceToSegmentLine(point, segment) {
  const projection = getPointProjectionOnSegment(point, segment);
  return projection ? pointDistance(point, projection.point) : Infinity;
}

function getUndirectedAngleDifferenceRadians(left, right) {
  const leftAngle = Math.atan2(left.end.y - left.start.y, left.end.x - left.start.x);
  const rightAngle = Math.atan2(right.end.y - right.start.y, right.end.x - right.start.x);
  const rawDifference = Math.abs(leftAngle - rightAngle) % Math.PI;
  return Math.min(rawDifference, Math.PI - rawDifference);
}

function addScaledPoint(point, unit, scale) {
  return {
    x: point.x + unit.x * scale,
    y: point.y + unit.y * scale,
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function getUnitSegmentVector(segment) {
  const vector = getSegmentVector(segment);
  const length = Math.hypot(vector.x, vector.y);
  return length > 0
    ? {
      x: vector.x / length,
      y: vector.y / length,
      length,
    }
    : null;
}

function dotPoint(left, right) {
  return left.x * right.x + left.y * right.y;
}

function subtractPoints(left, right) {
  return {
    x: left.x - right.x,
    y: left.y - right.y,
  };
}

function projectPointOnUnitAxis(point, origin, unit) {
  return dotPoint(subtractPoints(point, origin), unit);
}

function getCanonicalUnitSegmentVector(segment) {
  const unit = getUnitSegmentVector(segment);
  if (!unit) {
    return null;
  }
  if (unit.x < -1e-9 || (Math.abs(unit.x) <= 1e-9 && unit.y < 0)) {
    return {
      x: -unit.x,
      y: -unit.y,
      length: unit.length,
    };
  }
  return unit;
}

function getPointDistanceToInfiniteLine(point, origin, unit) {
  const normal = { x: -unit.y, y: unit.x };
  return Math.abs(dotPoint(subtractPoints(point, origin), normal));
}

function segmentIsCollinearWithAxis(segment, origin, unit, toleranceMeters) {
  return (
    getPointDistanceToInfiniteLine(segment.start, origin, unit) <= toleranceMeters
    && getPointDistanceToInfiniteLine(segment.end, origin, unit) <= toleranceMeters
  );
}

function mergeSegmentMetadata(segments) {
  const base = segments
    .slice()
    .sort((left, right) => getSegmentLength(right) - getSegmentLength(left))[0] || {};
  const thicknessMeters = segments.reduce((best, segment) => (
    Number.isFinite(segment.thicknessMeters) && segment.thicknessMeters > best ? segment.thicknessMeters : best
  ), Number.isFinite(base.thicknessMeters) ? base.thicknessMeters : null);
  return {
    ...base,
    ...(Number.isFinite(thicknessMeters) ? { thicknessMeters } : {}),
  };
}

function mergeCollinearSegments(
  segments,
  {
    maxGapMeters = 0,
    lineToleranceMeters = CAD_POSTPROCESS_COLLINEAR_MERGE_TOLERANCE_METERS,
    maxAngleDegrees = CAD_POSTPROCESS_WALL_FACE_MAX_ANGLE_DEGREES,
  } = {},
) {
  if (segments.length < 2 || !Number.isFinite(maxGapMeters) || maxGapMeters <= 0) {
    return { segments, mergedSegmentCount: 0 };
  }

  const used = new Set();
  const mergedSegments = [];
  const maxAngleRadians = maxAngleDegrees * (Math.PI / 180);

  for (let seedIndex = 0; seedIndex < segments.length; seedIndex += 1) {
    if (used.has(seedIndex)) {
      continue;
    }
    const seed = segments[seedIndex];
    const seedUnit = getCanonicalUnitSegmentVector(seed);
    if (!seedUnit) {
      used.add(seedIndex);
      mergedSegments.push(seed);
      continue;
    }

    const cluster = [];
    for (let candidateIndex = seedIndex; candidateIndex < segments.length; candidateIndex += 1) {
      if (used.has(candidateIndex)) {
        continue;
      }
      const candidate = segments[candidateIndex];
      const candidateUnit = getCanonicalUnitSegmentVector(candidate);
      if (!candidateUnit) {
        continue;
      }
      if (getUndirectedAngleDifferenceRadians(seed, candidate) > maxAngleRadians) {
        continue;
      }
      if (!segmentIsCollinearWithAxis(candidate, seed.start, seedUnit, lineToleranceMeters)) {
        continue;
      }
      const startProjection = projectPointOnUnitAxis(candidate.start, seed.start, seedUnit);
      const endProjection = projectPointOnUnitAxis(candidate.end, seed.start, seedUnit);
      cluster.push({
        index: candidateIndex,
        segment: candidate,
        startProjection: Math.min(startProjection, endProjection),
        endProjection: Math.max(startProjection, endProjection),
      });
    }

    if (cluster.length <= 1) {
      used.add(seedIndex);
      mergedSegments.push(seed);
      continue;
    }

    cluster.sort((left, right) => left.startProjection - right.startProjection);
    let current = {
      startProjection: cluster[0].startProjection,
      endProjection: cluster[0].endProjection,
      segments: [cluster[0].segment],
      indices: [cluster[0].index],
    };
    const flushCurrent = () => {
      current.indices.forEach((index) => used.add(index));
      const metadata = mergeSegmentMetadata(current.segments);
      const merged = {
        ...metadata,
        start: addScaledPoint(seed.start, seedUnit, current.startProjection),
        end: addScaledPoint(seed.start, seedUnit, current.endProjection),
      };
      merged.lengthMeters = getSegmentLength(merged);
      mergedSegments.push(merged);
    };

    for (let clusterIndex = 1; clusterIndex < cluster.length; clusterIndex += 1) {
      const entry = cluster[clusterIndex];
      if (entry.startProjection <= current.endProjection + maxGapMeters) {
        current.endProjection = Math.max(current.endProjection, entry.endProjection);
        current.segments.push(entry.segment);
        current.indices.push(entry.index);
        continue;
      }
      flushCurrent();
      current = {
        startProjection: entry.startProjection,
        endProjection: entry.endProjection,
        segments: [entry.segment],
        indices: [entry.index],
      };
    }
    flushCurrent();
  }

  return {
    segments: mergedSegments,
    mergedSegmentCount: segments.length - mergedSegments.length,
  };
}

function getCollinearOverlapRatio(left, right, lineToleranceMeters = CAD_POSTPROCESS_COLLINEAR_MERGE_TOLERANCE_METERS) {
  const leftUnit = getCanonicalUnitSegmentVector(left);
  const leftLength = getSegmentLength(left);
  const rightLength = getSegmentLength(right);
  if (!leftUnit || leftLength <= 0 || rightLength <= 0) {
    return 0;
  }
  if (!segmentIsCollinearWithAxis(right, left.start, leftUnit, lineToleranceMeters)) {
    return 0;
  }

  const leftStart = projectPointOnUnitAxis(left.start, left.start, leftUnit);
  const leftEnd = projectPointOnUnitAxis(left.end, left.start, leftUnit);
  const rightStart = projectPointOnUnitAxis(right.start, left.start, leftUnit);
  const rightEnd = projectPointOnUnitAxis(right.end, left.start, leftUnit);
  const leftMin = Math.min(leftStart, leftEnd);
  const leftMax = Math.max(leftStart, leftEnd);
  const rightMin = Math.min(rightStart, rightEnd);
  const rightMax = Math.max(rightStart, rightEnd);
  const overlap = Math.max(0, Math.min(leftMax, rightMax) - Math.max(leftMin, rightMin));
  return overlap / Math.min(leftLength, rightLength);
}

function mostlyOverlappingSameLengthCollinear(left, right) {
  const leftLength = getSegmentLength(left);
  const rightLength = getSegmentLength(right);
  return (
    leftLength > 0
    && rightLength > 0
    && Math.abs(leftLength - rightLength) <= CAD_POSTPROCESS_SAME_LENGTH_OVERLAP_TOLERANCE_METERS
    && getCollinearOverlapRatio(left, right) > CAD_POSTPROCESS_SAME_LENGTH_OVERLAP_MIN_RATIO
  );
}

function normalizeMostlyOverlappingSameLengthLines(elements = []) {
  if (elements.length < 2) {
    return { elements, removedCount: 0 };
  }

  const kept = [];
  let removedCount = 0;
  for (const element of elements) {
    if (kept.some((candidate) => mostlyOverlappingSameLengthCollinear(candidate, element))) {
      removedCount += 1;
      continue;
    }
    kept.push(element);
  }

  return { elements: kept, removedCount };
}

function openingToSegment(opening = {}) {
  if (
    !Number.isFinite(opening.center?.x)
    || !Number.isFinite(opening.center?.y)
    || !Number.isFinite(opening.rotation)
    || !Number.isFinite(opening.width)
    || opening.width <= 0
  ) {
    return null;
  }

  const radians = opening.rotation * (Math.PI / 180);
  const halfWidth = opening.width / 2;
  const unit = { x: Math.cos(radians), y: Math.sin(radians) };
  return {
    start: {
      x: opening.center.x - unit.x * halfWidth,
      y: opening.center.y - unit.y * halfWidth,
    },
    end: {
      x: opening.center.x + unit.x * halfWidth,
      y: opening.center.y + unit.y * halfWidth,
    },
  };
}

function mostlyOverlappingSameOpening(left, right) {
  const leftSegment = openingToSegment(left);
  const rightSegment = openingToSegment(right);
  return leftSegment && rightSegment
    ? mostlyOverlappingSameLengthCollinear(leftSegment, rightSegment)
    : false;
}

function normalizeMostlyOverlappingSameLengthOpenings(openings = []) {
  if (openings.length < 2) {
    return { openings, removedCount: 0 };
  }

  const kept = [];
  let removedCount = 0;
  for (const opening of openings) {
    if (kept.some((candidate) => mostlyOverlappingSameOpening(candidate, opening))) {
      removedCount += 1;
      continue;
    }
    kept.push(opening);
  }

  return { openings: kept, removedCount };
}

function getWallPairOffsetAtProjection(pair, projection) {
  const { rightStartProjection, rightEndProjection, rightStartOffset, rightEndOffset } = pair;
  const span = rightEndProjection - rightStartProjection;
  if (Math.abs(span) <= 1e-9) {
    return (rightStartOffset + rightEndOffset) / 2;
  }
  const t = clamp((projection - rightStartProjection) / span, 0, 1);
  return rightStartOffset + (rightEndOffset - rightStartOffset) * t;
}

function getWallPairCandidate(left, right) {
  const leftUnit = getUnitSegmentVector(left);
  const rightUnit = getUnitSegmentVector(right);
  if (!leftUnit || !rightUnit) {
    return null;
  }

  const maxAngleRadians = WALL_PAIR_MAX_ANGLE_DEG * (Math.PI / 180);
  const angleDifference = getUndirectedAngleDifferenceRadians(left, right);
  if (angleDifference >= maxAngleRadians) {
    return null;
  }

  const directionDot = dotPoint(leftUnit, rightUnit);
  const rightStart = directionDot >= 0 ? right.start : right.end;
  const rightEnd = directionDot >= 0 ? right.end : right.start;
  const rightStartProjection = projectPointOnUnitAxis(rightStart, left.start, leftUnit);
  const rightEndProjection = projectPointOnUnitAxis(rightEnd, left.start, leftUnit);
  const projectedStart = Math.min(rightStartProjection, rightEndProjection);
  const projectedEnd = Math.max(rightStartProjection, rightEndProjection);
  const overlapStart = Math.max(0, projectedStart);
  const overlapEnd = Math.min(leftUnit.length, projectedEnd);
  const overlap = overlapEnd - overlapStart;
  const shorterLength = Math.min(leftUnit.length, rightUnit.length);
  if (shorterLength <= 0 || overlap <= shorterLength * WALL_PAIR_MIN_OVERLAP_RATIO) {
    return null;
  }

  const normal = { x: -leftUnit.y, y: leftUnit.x };
  const rightStartOffset = dotPoint(subtractPoints(rightStart, left.start), normal);
  const rightEndOffset = dotPoint(subtractPoints(rightEnd, left.start), normal);
  const offset = (Math.abs(rightStartOffset) + Math.abs(rightEndOffset)) / 2;
  if (offset < WALL_PAIR_MIN_OFFSET_M || offset > WALL_PAIR_MAX_OFFSET_M) {
    return null;
  }

  const startOffset = getWallPairOffsetAtProjection({
    rightStartProjection,
    rightEndProjection,
    rightStartOffset,
    rightEndOffset,
  }, overlapStart);
  const endOffset = getWallPairOffsetAtProjection({
    rightStartProjection,
    rightEndProjection,
    rightStartOffset,
    rightEndOffset,
  }, overlapEnd);
  const startOnLeft = addScaledPoint(left.start, leftUnit, overlapStart);
  const endOnLeft = addScaledPoint(left.start, leftUnit, overlapEnd);
  const centerline = {
    ...left,
    start: addScaledPoint(startOnLeft, normal, startOffset / 2),
    end: addScaledPoint(endOnLeft, normal, endOffset / 2),
    thicknessMeters: offset,
    widthMeters: null,
  };
  centerline.lengthMeters = getSegmentLength(centerline);

  return {
    centerline,
    offset,
    score: offset,
  };
}

function pairWallParallelSegments(segments, { defaultThicknessMeters = CAD_DEFAULT_WALL_THICKNESS_METERS } = {}) {
  const remaining = [...segments];
  const pairedSegments = [];
  const abnormalThicknesses = [];
  let pairedPairCount = 0;
  let unpairedLineCount = 0;

  while (remaining.length > 0) {
    const segment = remaining.shift();
    let best = null;
    for (let index = 0; index < remaining.length; index += 1) {
      const candidate = getWallPairCandidate(segment, remaining[index]);
      if (!candidate) {
        continue;
      }
      if (
        !best
        || candidate.score < best.score
        || (candidate.score === best.score && candidate.centerline.lengthMeters > best.centerline.lengthMeters)
      ) {
        best = { ...candidate, index };
      }
    }

    if (!best) {
      pairedSegments.push({
        ...segment,
        thicknessMeters: defaultThicknessMeters,
      });
      unpairedLineCount += 1;
      continue;
    }

    remaining.splice(best.index, 1);
    pairedSegments.push(best.centerline);
    pairedPairCount += 1;
    if (best.offset > 0.35) {
      abnormalThicknesses.push(best.offset);
    }
  }

  return {
    segments: pairedSegments,
    pairedPairCount,
    unpairedLineCount,
    abnormalThicknesses,
  };
}

function getParallelFacePairCandidate(
  left,
  right,
  {
    preferredThicknessMeters,
    minLengthMeters = CAD_POSTPROCESS_WALL_FACE_MIN_LENGTH_METERS,
    maxOffsetMeters = CAD_POSTPROCESS_WALL_FACE_MAX_OFFSET_METERS,
  },
) {
  const leftUnit = getUnitSegmentVector(left);
  const rightUnit = getUnitSegmentVector(right);
  if (!leftUnit || !rightUnit) {
    return null;
  }
  if (
    leftUnit.length < minLengthMeters
    || rightUnit.length < minLengthMeters
  ) {
    return null;
  }

  const maxAngleRadians = CAD_POSTPROCESS_WALL_FACE_MAX_ANGLE_DEGREES * (Math.PI / 180);
  const angleDifference = getUndirectedAngleDifferenceRadians(left, right);
  if (angleDifference > maxAngleRadians) {
    return null;
  }

  const directionDot = dotPoint(leftUnit, rightUnit);
  const rightStart = directionDot >= 0 ? right.start : right.end;
  const rightEnd = directionDot >= 0 ? right.end : right.start;
  const rightStartProjection = projectPointOnUnitAxis(rightStart, left.start, leftUnit);
  const rightEndProjection = projectPointOnUnitAxis(rightEnd, left.start, leftUnit);
  const projectedStart = Math.min(rightStartProjection, rightEndProjection);
  const projectedEnd = Math.max(rightStartProjection, rightEndProjection);
  const overlap = Math.min(leftUnit.length, projectedEnd) - Math.max(0, projectedStart);
  const shorterLength = Math.min(leftUnit.length, rightUnit.length);
  if (overlap / shorterLength < CAD_POSTPROCESS_WALL_FACE_MIN_OVERLAP_RATIO) {
    return null;
  }

  const lengthDelta = Math.abs(leftUnit.length - rightUnit.length);
  if (lengthDelta > Math.max(0.3, shorterLength * 0.12)) {
    return null;
  }

  const normal = { x: -leftUnit.y, y: leftUnit.x };
  const startOffset = dotPoint(subtractPoints(rightStart, left.start), normal);
  const endOffset = dotPoint(subtractPoints(rightEnd, left.end), normal);
  const offset = (Math.abs(startOffset) + Math.abs(endOffset)) / 2;
  if (
    offset < CAD_POSTPROCESS_WALL_FACE_MIN_OFFSET_METERS
    || offset > maxOffsetMeters
  ) {
    return null;
  }
  if (Math.abs(Math.abs(startOffset) - Math.abs(endOffset)) > Math.max(0.02, offset * 0.15)) {
    return null;
  }

  const maxEndpointMismatch = Math.max(0.15, offset * 1.5);
  const endpointMismatch = Math.max(
    Math.abs(rightStartProjection),
    Math.abs(rightEndProjection - leftUnit.length),
  );
  if (endpointMismatch > maxEndpointMismatch) {
    return null;
  }

  const centerline = {
    ...left,
    start: {
      x: (left.start.x + rightStart.x) / 2,
      y: (left.start.y + rightStart.y) / 2,
    },
    end: {
      x: (left.end.x + rightEnd.x) / 2,
      y: (left.end.y + rightEnd.y) / 2,
    },
    thicknessMeters: offset,
    widthMeters: null,
  };
  centerline.lengthMeters = getSegmentLength(centerline);

  return {
    centerline,
    score: angleDifference + endpointMismatch + lengthDelta + Math.abs(offset - preferredThicknessMeters),
  };
}

function collapseParallelFacePairsOnce(
  segments,
  {
    preferredThicknessMeters = CAD_DEFAULT_WALL_THICKNESS_METERS,
    minLengthMeters = CAD_POSTPROCESS_WALL_FACE_MIN_LENGTH_METERS,
    maxOffsetMeters = CAD_POSTPROCESS_WALL_FACE_MAX_OFFSET_METERS,
  } = {},
) {
  if (segments.length < 2) {
    return { segments, collapsedPairCount: 0 };
  }

  const candidates = [];
  for (let leftIndex = 0; leftIndex < segments.length - 1; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < segments.length; rightIndex += 1) {
      const candidate = getParallelFacePairCandidate(segments[leftIndex], segments[rightIndex], {
        preferredThicknessMeters,
        minLengthMeters,
        maxOffsetMeters,
      });
      if (candidate) {
        candidates.push({ leftIndex, rightIndex, ...candidate });
      }
    }
  }
  if (!candidates.length) {
    return { segments, collapsedPairCount: 0 };
  }

  candidates.sort((left, right) => left.score - right.score);
  const used = new Set();
  const collapsedByFirstIndex = new Map();
  for (const candidate of candidates) {
    if (used.has(candidate.leftIndex) || used.has(candidate.rightIndex)) {
      continue;
    }
    used.add(candidate.leftIndex);
    used.add(candidate.rightIndex);
    collapsedByFirstIndex.set(candidate.leftIndex, candidate.centerline);
  }

  if (!collapsedByFirstIndex.size) {
    return { segments, collapsedPairCount: 0 };
  }

  const collapsedSegments = [];
  for (let index = 0; index < segments.length; index += 1) {
    if (collapsedByFirstIndex.has(index)) {
      collapsedSegments.push(collapsedByFirstIndex.get(index));
      continue;
    }
    if (!used.has(index)) {
      collapsedSegments.push(segments[index]);
    }
  }

  return {
    segments: collapsedSegments,
    collapsedPairCount: collapsedByFirstIndex.size,
  };
}

function collapseParallelFacePairs(
  segments,
  {
    preferredThicknessMeters = CAD_DEFAULT_WALL_THICKNESS_METERS,
    maxIterations = 1,
    minLengthMeters = CAD_POSTPROCESS_WALL_FACE_MIN_LENGTH_METERS,
    maxOffsetMeters = CAD_POSTPROCESS_WALL_FACE_MAX_OFFSET_METERS,
  } = {},
) {
  let currentSegments = segments;
  let collapsedPairCount = 0;
  const iterationCount = Math.max(1, Math.floor(Number.isFinite(maxIterations) ? maxIterations : 1));

  for (let iteration = 0; iteration < iterationCount; iteration += 1) {
    const collapsed = collapseParallelFacePairsOnce(currentSegments, {
      preferredThicknessMeters,
      minLengthMeters,
      maxOffsetMeters,
    });
    if (collapsed.collapsedPairCount === 0) {
      break;
    }
    currentSegments = collapsed.segments;
    collapsedPairCount += collapsed.collapsedPairCount;
  }

  return {
    segments: currentSegments,
    collapsedPairCount,
  };
}

function findOpeningAttachment(opening, segment, walls) {
  const openingLength = getSegmentLength(segment);
  const openingCenter = opening.center;
  const maxAngleRadians = CAD_OPENING_ATTACH_MAX_ANGLE_DEGREES * (Math.PI / 180);
  let best = null;

  for (const wall of walls) {
    const wallLength = pointDistance(wall.start, wall.end);
    if (wallLength <= openingLength + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS * 2) {
      continue;
    }

    const wallSegment = { start: wall.start, end: wall.end };
    const angleDifference = getUndirectedAngleDifferenceRadians(segment, wallSegment);
    if (angleDifference > maxAngleRadians) {
      continue;
    }

    const centerProjection = getPointProjectionOnSegment(openingCenter, wallSegment);
    if (!centerProjection) {
      continue;
    }

    const distance = getPointDistanceToSegmentLine(openingCenter, wallSegment);
    if (distance > CAD_OPENING_ATTACH_MAX_DISTANCE_METERS) {
      continue;
    }

    const startProjection = getPointProjectionOnSegment(segment.start, wallSegment);
    const endProjection = getPointProjectionOnSegment(segment.end, wallSegment);
    if (!startProjection || !endProjection) {
      continue;
    }

    const startDistance = getPointDistanceToSegmentLine(segment.start, wallSegment);
    const endDistance = getPointDistanceToSegmentLine(segment.end, wallSegment);
    if (
      startDistance > CAD_OPENING_ATTACH_MAX_DISTANCE_METERS
      || endDistance > CAD_OPENING_ATTACH_MAX_DISTANCE_METERS
    ) {
      continue;
    }

    const halfRatio = openingLength / wallLength / 2;
    const minPosition = halfRatio + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS / wallLength;
    const maxPosition = 1 - minPosition;
    if (minPosition > maxPosition) {
      continue;
    }

    const projectedStart = Math.min(startProjection.t, endProjection.t);
    const projectedEnd = Math.max(startProjection.t, endProjection.t);
    if (
      projectedStart < -CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS / wallLength
      || projectedEnd > 1 + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS / wallLength
    ) {
      continue;
    }

    const position = clamp(centerProjection.t, minPosition, maxPosition);
    const clampDistance = Math.abs(position - centerProjection.t) * wallLength;
    if (clampDistance > CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS) {
      continue;
    }

    const score = distance + angleDifference + clampDistance;
    if (!best || score < best.score) {
      best = {
        wallId: wall.id,
        position,
        score,
      };
    }
  }

  return best;
}

function isRequiredOpeningSourceKind(sourceEntityKind) {
  return sourceEntityKind === "LINE"
    || sourceEntityKind === "LWPOLYLINE"
    || sourceEntityKind === "POLYLINE";
}

function isRequiredOpeningClusterSourceKind(sourceEntityKind) {
  return isRequiredOpeningSourceKind(sourceEntityKind) || sourceEntityKind === "ARC";
}

function getRequiredOpeningAciColorSet(defaults = {}) {
  return new Set((Array.isArray(defaults.requiredOpeningAciColors) ? defaults.requiredOpeningAciColors : [])
    .filter(Number.isFinite));
}

function isRequiredOpeningGroup(group = {}, defaults = {}) {
  return getRequiredOpeningAciColorSet(defaults).has(group.aciColor);
}

function normalizeProjectedOpeningPosition(wall, center) {
  const wallLength = pointDistance(wall.start, wall.end);
  if (wallLength <= 0) {
    return null;
  }
  const wallSegment = { start: wall.start, end: wall.end };
  const projection = getPointProjectionOnSegment(center, wallSegment);
  return projection ? projection.t : null;
}

function extendWallToCoverProjectedRange(wall, projectedStart, projectedEnd) {
  const vector = getSegmentVector(wall);
  const minT = Math.min(projectedStart, projectedEnd, 0);
  const maxT = Math.max(projectedStart, projectedEnd, 1);
  if (minT >= 0 && maxT <= 1) {
    return false;
  }

  const originalStart = wall.start;
  wall.start = {
    x: originalStart.x + vector.x * minT,
    y: originalStart.y + vector.y * minT,
  };
  wall.end = {
    x: originalStart.x + vector.x * maxT,
    y: originalStart.y + vector.y * maxT,
  };
  return true;
}

function findRequiredOpeningAttachment(opening, segment, walls, defaults = {}) {
  const openingLength = getSegmentLength(segment);
  if (
    openingLength < CAD_REQUIRED_OPENING_INFER_MIN_LENGTH_METERS
    || openingLength > CAD_REQUIRED_OPENING_INFER_MAX_LENGTH_METERS
    || !isRequiredOpeningSourceKind(opening.sourceEntityKind)
  ) {
    return null;
  }

  const openingCenter = opening.center;
  const maxAngleRadians = CAD_OPENING_ATTACH_MAX_ANGLE_DEGREES * (Math.PI / 180);
  const maxDistance = defaults.requiredOpeningInferMaxDistanceMeters
    ?? CAD_REQUIRED_OPENING_INFER_MAX_DISTANCE_METERS;
  const maxExtension = defaults.requiredOpeningInferMaxExtensionMeters
    ?? CAD_REQUIRED_OPENING_INFER_MAX_EXTENSION_METERS;
  let best = null;

  for (const wall of walls) {
    const wallLength = pointDistance(wall.start, wall.end);
    if (wallLength < Math.max(CAD_POSTPROCESS_WALL_FACE_MIN_LENGTH_METERS, openingLength * 0.25)) {
      continue;
    }

    const wallSegment = { start: wall.start, end: wall.end };
    const angleDifference = getUndirectedAngleDifferenceRadians(segment, wallSegment);
    if (angleDifference > maxAngleRadians) {
      continue;
    }

    const centerProjection = getPointProjectionOnSegment(openingCenter, wallSegment);
    const startProjection = getPointProjectionOnSegment(segment.start, wallSegment);
    const endProjection = getPointProjectionOnSegment(segment.end, wallSegment);
    if (!centerProjection || !startProjection || !endProjection) {
      continue;
    }

    const centerDistance = getPointDistanceToSegmentLine(openingCenter, wallSegment);
    const startDistance = getPointDistanceToSegmentLine(segment.start, wallSegment);
    const endDistance = getPointDistanceToSegmentLine(segment.end, wallSegment);
    if (
      centerDistance > maxDistance
      || startDistance > maxDistance
      || endDistance > maxDistance
    ) {
      continue;
    }

    const projectedStart = Math.min(startProjection.t, endProjection.t);
    const projectedEnd = Math.max(startProjection.t, endProjection.t);
    const extensionBefore = Math.max(0, -projectedStart) * wallLength;
    const extensionAfter = Math.max(0, projectedEnd - 1) * wallLength;
    const maxAllowedExtension = Math.min(
      maxExtension,
      Math.max(openingLength + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS, CAD_POSTPROCESS_WALL_FACE_MIN_LENGTH_METERS),
    );
    if (extensionBefore > maxAllowedExtension || extensionAfter > maxAllowedExtension) {
      continue;
    }

    const score = centerDistance
      + Math.max(startDistance, endDistance)
      + angleDifference
      + extensionBefore
      + extensionAfter
      - Math.min(wallLength, 5) * 0.001;
    if (!best || score < best.score) {
      best = {
        wall,
        projectedStart,
        projectedEnd,
        score,
      };
    }
  }

  if (!best) {
    return null;
  }

  const wallExtended = extendWallToCoverProjectedRange(best.wall, best.projectedStart, best.projectedEnd);
  const wallLength = pointDistance(best.wall.start, best.wall.end);
  if (wallLength <= openingLength + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS * 2) {
    return null;
  }

  const position = normalizeProjectedOpeningPosition(best.wall, openingCenter);
  if (!Number.isFinite(position)) {
    return null;
  }

  const halfRatio = openingLength / wallLength / 2;
  const minPosition = halfRatio + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS / wallLength;
  const maxPosition = 1 - minPosition;
  if (minPosition > maxPosition) {
    return null;
  }

  return {
    wallId: best.wall.id,
    position: clamp(position, minPosition, maxPosition),
    wallExtended,
  };
}

function getSegmentBounds(segment) {
  return {
    minX: Math.min(segment.start.x, segment.end.x),
    minY: Math.min(segment.start.y, segment.end.y),
    maxX: Math.max(segment.start.x, segment.end.x),
    maxY: Math.max(segment.start.y, segment.end.y),
  };
}

function getBoundsGap(left, right) {
  const dx = Math.max(0, left.minX - right.maxX, right.minX - left.maxX);
  const dy = Math.max(0, left.minY - right.maxY, right.minY - left.maxY);
  return Math.hypot(dx, dy);
}

function mergeBounds(left, right) {
  return {
    minX: Math.min(left.minX, right.minX),
    minY: Math.min(left.minY, right.minY),
    maxX: Math.max(left.maxX, right.maxX),
    maxY: Math.max(left.maxY, right.maxY),
  };
}

function getOpeningClusterBounds(entries) {
  return entries
    .map((entry) => getSegmentBounds(entry.segment))
    .reduce((bounds, entryBounds) => (bounds ? mergeBounds(bounds, entryBounds) : entryBounds), null);
}

function clusterRequiredOpeningMarkers(pendingOpenings, defaults = {}) {
  const maxGap = defaults.requiredOpeningClusterGapMeters
    ?? CAD_REQUIRED_OPENING_CLUSTER_GAP_METERS;
  const entriesByGroupId = new Map();

  for (const pending of pendingOpenings) {
    if (!pending.required || !isRequiredOpeningClusterSourceKind(pending.opening?.sourceEntityKind)) {
      continue;
    }

    const groupId = typeof pending.groupId === "string" ? pending.groupId : "";
    const entry = {
      pending,
      segment: pending.segment,
      bounds: getSegmentBounds(pending.segment),
    };
    if (!entriesByGroupId.has(groupId)) {
      entriesByGroupId.set(groupId, []);
    }
    entriesByGroupId.get(groupId).push(entry);
  }

  const clusters = [];
  for (const [groupId, entries] of entriesByGroupId) {
    const used = new Set();
    for (let seedIndex = 0; seedIndex < entries.length; seedIndex += 1) {
      if (used.has(seedIndex)) {
        continue;
      }

      const queue = [seedIndex];
      const clusterIndices = [];
      used.add(seedIndex);
      for (let queueIndex = 0; queueIndex < queue.length; queueIndex += 1) {
        const currentIndex = queue[queueIndex];
        clusterIndices.push(currentIndex);
        const current = entries[currentIndex];
        for (let candidateIndex = 0; candidateIndex < entries.length; candidateIndex += 1) {
          if (used.has(candidateIndex)) {
            continue;
          }
          if (getBoundsGap(current.bounds, entries[candidateIndex].bounds) > maxGap) {
            continue;
          }
          used.add(candidateIndex);
          queue.push(candidateIndex);
        }
      }

      if (clusterIndices.length < 2) {
        continue;
      }

      const clusterEntries = clusterIndices.map((index) => entries[index]);
      clusters.push({
        groupId,
        entries: clusterEntries,
        bounds: getOpeningClusterBounds(clusterEntries),
      });
    }
  }

  return clusters;
}

function projectOpeningClusterToWallSpan(cluster, wall, defaults = {}) {
  const wallUnit = getUnitSegmentVector(wall);
  if (!wallUnit || wallUnit.length <= 0) {
    return null;
  }

  const maxDistance = defaults.requiredOpeningClusterMaxDistanceMeters
    ?? CAD_REQUIRED_OPENING_CLUSTER_MAX_DISTANCE_METERS;
  const minWidth = defaults.requiredOpeningClusterMinWidthMeters
    ?? CAD_REQUIRED_OPENING_CLUSTER_MIN_WIDTH_METERS;
  const maxWidth = defaults.requiredOpeningClusterMaxWidthMeters
    ?? CAD_REQUIRED_OPENING_CLUSTER_MAX_WIDTH_METERS;
  const maxExtension = defaults.requiredOpeningInferMaxExtensionMeters
    ?? CAD_REQUIRED_OPENING_INFER_MAX_EXTENSION_METERS;
  const normal = { x: -wallUnit.y, y: wallUnit.x };
  const projections = [];
  const offsets = [];
  let totalAbsOffset = 0;

  for (const entry of cluster.entries) {
    for (const point of [entry.segment.start, entry.segment.end]) {
      const relative = subtractPoints(point, wall.start);
      const projection = dotPoint(relative, wallUnit);
      const offset = dotPoint(relative, normal);
      projections.push(projection);
      offsets.push(offset);
      totalAbsOffset += Math.abs(offset);
    }
  }

  if (projections.length < 4 || offsets.length !== projections.length) {
    return null;
  }

  const projectionRange = numberRange(projections);
  const offsetRange = numberRange(offsets);
  const absOffsetRange = numberRange(offsets.map((offset) => Math.abs(offset)));
  if (!projectionRange || !offsetRange || !absOffsetRange) {
    return null;
  }

  const projectedStartMeters = projectionRange.min;
  const projectedEndMeters = projectionRange.max;
  const width = projectedEndMeters - projectedStartMeters;
  if (width < minWidth || width > maxWidth) {
    return null;
  }

  const minOffset = offsetRange.min;
  const maxOffset = offsetRange.max;
  const normalSpan = maxOffset - minOffset;
  const maxAbsOffset = absOffsetRange.max;
  const averageAbsOffset = totalAbsOffset / offsets.length;
  if (
    maxAbsOffset > maxDistance
    || averageAbsOffset > maxDistance * 0.8
    || normalSpan > Math.max(maxDistance * 1.5, width * 0.75)
    || width < normalSpan * 0.75
  ) {
    return null;
  }
  if (!hasRequiredOpeningClusterMarkerShape({
    entries: cluster.entries,
    wallUnit,
    projectedStartMeters,
    projectedEndMeters,
    normalSpan,
  })) {
    return null;
  }

  const extensionBefore = Math.max(0, -projectedStartMeters);
  const extensionAfter = Math.max(0, projectedEndMeters - wallUnit.length);
  const maxAllowedExtension = Math.min(
    maxExtension,
    Math.max(width + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS, CAD_POSTPROCESS_WALL_FACE_MIN_LENGTH_METERS),
  );
  if (extensionBefore > maxAllowedExtension || extensionAfter > maxAllowedExtension) {
    return null;
  }

  const insideOverlap = Math.max(
    0,
    Math.min(projectedEndMeters, wallUnit.length) - Math.max(projectedStartMeters, 0),
  );
  if (insideOverlap < Math.min(width, wallUnit.length) * 0.2) {
    return null;
  }

  const centerProjectionMeters = (projectedStartMeters + projectedEndMeters) / 2;
  return {
    projectedStart: projectedStartMeters / wallUnit.length,
    projectedEnd: projectedEndMeters / wallUnit.length,
    center: addScaledPoint(wall.start, wallUnit, centerProjectionMeters),
    width,
    extensionBefore,
    extensionAfter,
    maxAbsOffset,
    averageAbsOffset,
    normalSpan,
  };
}

function getRequiredOpeningClusterEntryShape(entry, wallUnit) {
  const segmentUnit = getUnitSegmentVector(entry.segment);
  if (!segmentUnit) {
    return null;
  }
  const normal = { x: -wallUnit.y, y: wallUnit.x };
  const projections = [entry.segment.start, entry.segment.end]
    .map((point) => dotPoint(subtractPoints(point, entry.segment.start), wallUnit));
  const offsets = [entry.segment.start, entry.segment.end]
    .map((point) => dotPoint(subtractPoints(point, entry.segment.start), normal));
  const projectionRange = numberRange(projections);
  const offsetRange = numberRange(offsets);
  return {
    projectionSpan: projectionRange ? projectionRange.max - projectionRange.min : 0,
    normalSpan: offsetRange ? offsetRange.max - offsetRange.min : 0,
    parallelFactor: Math.abs(dotPoint(segmentUnit, wallUnit)),
    normalFactor: Math.abs(dotPoint(segmentUnit, normal)),
  };
}

function hasRequiredOpeningClusterMarkerShape({
  entries,
  wallUnit,
  projectedStartMeters,
  projectedEndMeters,
  normalSpan,
}) {
  const width = projectedEndMeters - projectedStartMeters;
  if (entries.length >= 3) {
    return true;
  }

  if (entries.length === 2) {
    const shapes = entries.map((entry) => getRequiredOpeningClusterEntryShape(entry, wallUnit));
    const overlapStarts = entries.map((entry) => Math.min(entry.projectedStartMeters, entry.projectedEndMeters));
    const overlapEnds = entries.map((entry) => Math.max(entry.projectedStartMeters, entry.projectedEndMeters));
    const overlapStartRange = numberRange(overlapStarts);
    const overlapEndRange = numberRange(overlapEnds);
    const projectedOverlap = Math.max(
      0,
      (overlapEndRange?.min ?? 0) - (overlapStartRange?.max ?? 0),
    );
    if (
      shapes.every((shape) => shape && shape.parallelFactor >= 0.9)
      && projectedOverlap / width >= 0.7
      && normalSpan >= Math.max(0.07, width * 0.02)
    ) {
      return true;
    }
  }

  const boundaryTolerance = Math.max(0.12, width * 0.2);
  const minBoundaryNormalSpan = Math.max(0.04, Math.min(0.12, normalSpan * 0.5));
  let hasLeftBoundary = false;
  let hasRightBoundary = false;

  for (const entry of entries) {
    const shape = getRequiredOpeningClusterEntryShape(entry, wallUnit);
    if (
      !shape
      || shape.normalFactor < 0.75
      || shape.normalSpan < minBoundaryNormalSpan
      || shape.projectionSpan > Math.max(0.2, width * 0.25)
    ) {
      continue;
    }

    const entryProjectionStart = Math.min(entry.projectedStartMeters, entry.projectedEndMeters);
    const entryProjectionEnd = Math.max(entry.projectedStartMeters, entry.projectedEndMeters);
    if (entryProjectionStart <= projectedStartMeters + boundaryTolerance) {
      hasLeftBoundary = true;
    }
    if (entryProjectionEnd >= projectedEndMeters - boundaryTolerance) {
      hasRightBoundary = true;
    }
  }

  return hasLeftBoundary && hasRightBoundary;
}

function findRequiredOpeningClusterAttachment(cluster, walls, defaults = {}) {
  let best = null;

  for (const wall of walls) {
    const wallLength = pointDistance(wall.start, wall.end);
    if (wallLength < CAD_POSTPROCESS_WALL_FACE_MIN_LENGTH_METERS) {
      continue;
    }

    const span = projectOpeningClusterToWallSpan(cluster, wall, defaults);
    if (!span) {
      continue;
    }

    const score = span.maxAbsOffset
      + span.averageAbsOffset
      + span.normalSpan * 0.2
      + span.extensionBefore
      + span.extensionAfter
      - Math.min(wallLength, 5) * 0.001;
    if (!best || score < best.score) {
      best = {
        wall,
        span,
        score,
      };
    }
  }

  if (!best) {
    return null;
  }

  const wallExtended = extendWallToCoverProjectedRange(best.wall, best.span.projectedStart, best.span.projectedEnd);
  const wallLength = pointDistance(best.wall.start, best.wall.end);
  if (wallLength <= best.span.width + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS * 2) {
    return null;
  }

  const position = normalizeProjectedOpeningPosition(best.wall, best.span.center);
  if (!Number.isFinite(position)) {
    return null;
  }

  const halfRatio = best.span.width / wallLength / 2;
  const minPosition = halfRatio + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS / wallLength;
  const maxPosition = 1 - minPosition;
  if (minPosition > maxPosition) {
    return null;
  }

  return {
    wallId: best.wall.id,
    position: clamp(position, minPosition, maxPosition),
    center: best.span.center,
    width: best.span.width,
    wallExtended,
  };
}

function getRequiredOpeningMarkerEntries(pendingOpenings) {
  return pendingOpenings
    .filter((pending) => (
      pending.required
      && !pending.clusterConsumed
      && typeof pending.opening?.wallId !== "string"
      && !Number.isFinite(pending.opening?.position)
      && isRequiredOpeningClusterSourceKind(pending.opening?.sourceEntityKind)
    ))
    .map((pending) => ({
      pending,
      segment: pending.segment,
      bounds: getSegmentBounds(pending.segment),
    }));
}

function createRequiredOpeningClusterAttachment(wall, span) {
  const wallExtended = extendWallToCoverProjectedRange(wall, span.projectedStart, span.projectedEnd);
  const wallLength = pointDistance(wall.start, wall.end);
  if (wallLength <= span.width + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS * 2) {
    return null;
  }

  const position = normalizeProjectedOpeningPosition(wall, span.center);
  if (!Number.isFinite(position)) {
    return null;
  }

  const halfRatio = span.width / wallLength / 2;
  const minPosition = halfRatio + CAD_OPENING_ATTACH_EDGE_CLEARANCE_METERS / wallLength;
  const maxPosition = 1 - minPosition;
  if (minPosition > maxPosition) {
    return null;
  }

  return {
    wallId: wall.id,
    position: clamp(position, minPosition, maxPosition),
    center: span.center,
    width: span.width,
    wallExtended,
  };
}

function getRequiredOpeningWallProjectionEntry(entry, wall, defaults = {}) {
  const wallUnit = getUnitSegmentVector(wall);
  if (!wallUnit) {
    return null;
  }

  const maxDistance = defaults.requiredOpeningClusterMaxDistanceMeters
    ?? CAD_REQUIRED_OPENING_CLUSTER_MAX_DISTANCE_METERS;
  const normal = { x: -wallUnit.y, y: wallUnit.x };
  const projections = [];
  const offsets = [];
  for (const point of [entry.segment.start, entry.segment.end]) {
    const relative = subtractPoints(point, wall.start);
    projections.push(dotPoint(relative, wallUnit));
    offsets.push(dotPoint(relative, normal));
  }

  const absOffsetRange = numberRange(offsets.map((offset) => Math.abs(offset)));
  const projectionRange = numberRange(projections);
  if (!absOffsetRange || !projectionRange) {
    return null;
  }
  const maxAbsOffset = absOffsetRange.max;
  if (maxAbsOffset > maxDistance) {
    return null;
  }

  return {
    ...entry,
    projectedStartMeters: projectionRange.min,
    projectedEndMeters: projectionRange.max,
  };
}

function clusterRequiredOpeningMarkersForWall(entries, wall, defaults = {}) {
  const maxGap = defaults.requiredOpeningClusterGapMeters
    ?? CAD_REQUIRED_OPENING_CLUSTER_GAP_METERS;
  const maxWidth = defaults.requiredOpeningClusterMaxWidthMeters
    ?? CAD_REQUIRED_OPENING_CLUSTER_MAX_WIDTH_METERS;
  const projectedEntries = entries
    .map((entry) => getRequiredOpeningWallProjectionEntry(entry, wall, defaults))
    .filter(Boolean)
    .sort((left, right) => left.projectedStartMeters - right.projectedStartMeters);

  const clusters = [];
  let current = null;
  const flushCurrent = () => {
    if (current?.entries.length >= 2) {
      clusters.push({
        groupId: current.entries[0].pending.groupId,
        entries: current.entries,
      });
    }
    current = null;
  };

  for (const entry of projectedEntries) {
    if (!current) {
      current = {
        projectedStartMeters: entry.projectedStartMeters,
        projectedEndMeters: entry.projectedEndMeters,
        entries: [entry],
      };
      continue;
    }

    const mergedStart = Math.min(current.projectedStartMeters, entry.projectedStartMeters);
    const mergedEnd = Math.max(current.projectedEndMeters, entry.projectedEndMeters);
    if (
      entry.projectedStartMeters <= current.projectedEndMeters + maxGap
      && mergedEnd - mergedStart <= maxWidth
    ) {
      current.projectedStartMeters = mergedStart;
      current.projectedEndMeters = mergedEnd;
      current.entries.push(entry);
      continue;
    }

    flushCurrent();
    current = {
      projectedStartMeters: entry.projectedStartMeters,
      projectedEndMeters: entry.projectedEndMeters,
      entries: [entry],
    };
  }
  flushCurrent();

  return clusters;
}

function getRequiredOpeningClusterCandidates(pendingOpenings, walls, defaults = {}) {
  const entries = getRequiredOpeningMarkerEntries(pendingOpenings);
  const entriesByGroupId = new Map();
  for (const entry of entries) {
    const groupId = typeof entry.pending.groupId === "string" ? entry.pending.groupId : "";
    if (!entriesByGroupId.has(groupId)) {
      entriesByGroupId.set(groupId, []);
    }
    entriesByGroupId.get(groupId).push(entry);
  }
  const candidates = [];

  for (const wall of walls) {
    for (const groupEntries of entriesByGroupId.values()) {
      for (const cluster of clusterRequiredOpeningMarkersForWall(groupEntries, wall, defaults)) {
        const span = projectOpeningClusterToWallSpan(cluster, wall, defaults);
        if (!span) {
          continue;
        }

        candidates.push({
          wall,
          cluster,
          span,
          score: span.maxAbsOffset
            + span.averageAbsOffset
            + span.normalSpan * 0.2
            + span.extensionBefore
            + span.extensionAfter
            - Math.min(pointDistance(wall.start, wall.end), 5) * 0.001,
        });
      }
    }
  }

  candidates.sort((left, right) => left.score - right.score);
  return candidates;
}

function getAttachedOpeningSpan(opening, wallsById) {
  const wall = wallsById.get(opening.wallId);
  const wallLength = wall ? pointDistance(wall.start, wall.end) : 0;
  if (wallLength <= 0 || !Number.isFinite(opening.position) || !Number.isFinite(opening.width) || opening.width <= 0) {
    return null;
  }
  const center = opening.position * wallLength;
  return {
    wall,
    wallLength,
    start: center - opening.width / 2,
    end: center + opening.width / 2,
  };
}

function mergeRequiredOpeningClusterOpenings(openings, walls, defaults = {}) {
  if (openings.length < 2) {
    return openings;
  }

  const maxGap = defaults.requiredOpeningClusterMergeGapMeters
    ?? CAD_REQUIRED_OPENING_CLUSTER_MERGE_GAP_METERS;
  const maxWidth = defaults.requiredOpeningClusterMaxWidthMeters
    ?? CAD_REQUIRED_OPENING_CLUSTER_MAX_WIDTH_METERS;
  const wallsById = new Map(walls.map((wall) => [wall.id, wall]));
  const entries = openings
    .map((opening) => {
      const span = getAttachedOpeningSpan(opening, wallsById);
      return span ? { opening, ...span } : null;
    })
    .filter(Boolean)
    .sort((left, right) => (
      left.opening.wallId.localeCompare(right.opening.wallId)
      || left.start - right.start
    ));

  const merged = [];
  for (const entry of entries) {
    const current = merged.at(-1);
    if (
      current
      && current.opening.wallId === entry.opening.wallId
      && entry.start <= current.end + maxGap
      && Math.max(current.end, entry.end) - Math.min(current.start, entry.start) <= maxWidth
    ) {
      current.start = Math.min(current.start, entry.start);
      current.end = Math.max(current.end, entry.end);
      current.opening.width = current.end - current.start;
      current.opening.position = ((current.start + current.end) / 2) / current.wallLength;
      current.opening.center = addScaledPoint(current.wall.start, current.wallUnit, (current.start + current.end) / 2);
      current.consumedOpenings.push(...(entry.opening.consumedOpenings || []));
      continue;
    }
    const wallUnit = getUnitSegmentVector(entry.wall);
    if (!wallUnit) {
      continue;
    }
    merged.push({
      ...entry,
      wallUnit,
      consumedOpenings: [...(entry.opening.consumedOpenings || [])],
    });
  }

  return merged.map((entry) => {
    entry.opening.consumedOpenings = entry.consumedOpenings;
    return entry.opening;
  });
}

function attachRequiredOpeningClusters(pendingOpenings, walls, defaults = {}) {
  if (!walls.length || !pendingOpenings.length) {
    return { openings: [], consumedOpenings: new Set(), attachedCount: 0, extendedWallCount: 0 };
  }

  const inferredOpenings = [];
  let extendedWallCount = 0;
  const consumedPendings = new Set();
  let clusterIndex = 0;
  for (const candidate of getRequiredOpeningClusterCandidates(pendingOpenings, walls, defaults)) {
    if (candidate.cluster.entries.some((entry) => consumedPendings.has(entry.pending))) {
      continue;
    }

    const attachment = createRequiredOpeningClusterAttachment(candidate.wall, candidate.span);
    if (!attachment) {
      continue;
    }

    const template = candidate.cluster.entries[0].pending.opening;
    const groupId = candidate.cluster.entries[0].pending.groupId;
    const opening = {
      id: createOutputId("opening", `${groupId || "required"}-cluster`, clusterIndex),
      sourceEntityKind: "CLUSTER",
      center: attachment.center,
      rotation: 0,
      width: attachment.width,
      height: template.height,
      baseHeight: template.baseHeight,
      wallId: attachment.wallId,
      position: attachment.position,
      groupId,
      consumedOpenings: candidate.cluster.entries.map((entry) => entry.pending.opening),
      ...(template.sourceColorHex ? { sourceColorHex: template.sourceColorHex } : {}),
      ...(Number.isFinite(template.sourceAciColor) ? { sourceAciColor: template.sourceAciColor } : {}),
    };
    inferredOpenings.push(opening);
    candidate.cluster.entries.forEach((entry) => consumedPendings.add(entry.pending));
    clusterIndex += 1;
    if (attachment.wallExtended) {
      extendedWallCount += 1;
    }
  }

  const mergedOpenings = mergeRequiredOpeningClusterOpenings(inferredOpenings, walls, defaults);
  const consumedOpenings = new Set();
  for (const opening of mergedOpenings) {
    for (const consumedOpening of opening.consumedOpenings || []) {
      consumedOpenings.add(consumedOpening);
    }
    delete opening.consumedOpenings;
  }

  for (const pending of pendingOpenings) {
    if (consumedOpenings.has(pending.opening)) {
      pending.clusterConsumed = true;
      delete pending.opening.wallId;
      delete pending.opening.position;
    }
  }

  return {
    openings: mergedOpenings,
    consumedOpenings,
    attachedCount: mergedOpenings.length,
    extendedWallCount,
  };
}

function attachHighConfidenceOpeningsToWalls(pendingOpenings, walls) {
  if (!walls.length || !pendingOpenings.length) {
    return 0;
  }

  let attachedCount = 0;
  for (const pending of pendingOpenings) {
    const attachment = findOpeningAttachment(pending.opening, pending.segment, walls);
    if (!attachment) {
      continue;
    }

    pending.opening.wallId = attachment.wallId;
    pending.opening.position = attachment.position;
    attachedCount += 1;
  }
  return attachedCount;
}

function attachRequiredOpeningsToNearestWalls(pendingOpenings, walls, defaults = {}) {
  if (!walls.length || !pendingOpenings.length) {
    return { attachedCount: 0, extendedWallCount: 0 };
  }

  let attachedCount = 0;
  let extendedWallCount = 0;
  for (const pending of pendingOpenings) {
    if (!pending.required || pending.clusterConsumed || pending.opening.wallId) {
      continue;
    }
    const attachment = findRequiredOpeningAttachment(pending.opening, pending.segment, walls, defaults);
    if (!attachment) {
      continue;
    }

    pending.opening.wallId = attachment.wallId;
    pending.opening.position = attachment.position;
    attachedCount += 1;
    if (attachment.wallExtended) {
      extendedWallCount += 1;
    }
  }

  return { attachedCount, extendedWallCount };
}

function finalizeAttachedOpening(opening) {
  if (typeof opening?.wallId !== "string" || !Number.isFinite(opening.position)) {
    return null;
  }
  return {
    id: opening.id,
    wallId: opening.wallId,
    position: opening.position,
    width: opening.width,
    height: opening.height,
    baseHeight: opening.baseHeight,
    ...(opening.sourceColorHex ? { sourceColorHex: opening.sourceColorHex } : {}),
    ...(Number.isFinite(opening.sourceAciColor) ? { sourceAciColor: opening.sourceAciColor } : {}),
  };
}

function normalizeAttachedSameLengthOverlappingOpenings(openings = [], walls = []) {
  if (openings.length < 2) {
    return { openings, removedCount: 0 };
  }

  const wallsById = new Map(walls.map((wall) => [wall.id, wall]));
  const kept = [];
  let removedCount = 0;

  for (const opening of openings) {
    const wall = wallsById.get(opening.wallId);
    const wallLength = wall ? pointDistance(wall.start, wall.end) : 0;
    if (wallLength <= 0 || !Number.isFinite(opening.width) || opening.width <= 0) {
      kept.push(opening);
      continue;
    }

    const center = opening.position * wallLength;
    const start = center - opening.width / 2;
    const end = center + opening.width / 2;
    const overlapsExisting = kept.some((candidate) => {
      if (candidate.wallId !== opening.wallId || Math.abs(candidate.width - opening.width) > CAD_POSTPROCESS_SAME_LENGTH_OVERLAP_TOLERANCE_METERS) {
        return false;
      }
      const candidateCenter = candidate.position * wallLength;
      const candidateStart = candidateCenter - candidate.width / 2;
      const candidateEnd = candidateCenter + candidate.width / 2;
      const overlap = Math.max(0, Math.min(end, candidateEnd) - Math.max(start, candidateStart));
      return overlap / Math.min(opening.width, candidate.width) >= CAD_POSTPROCESS_SAME_LENGTH_OVERLAP_MIN_RATIO;
    });

    if (overlapsExisting) {
      removedCount += 1;
      continue;
    }

    kept.push(opening);
  }

  return { openings: kept, removedCount };
}

export function postprocessCadDraft({ groups = [], calibration = {}, defaults = {} } = {}) {
  const originOffset = normalizeOffset(calibration.originOffset);
  const anchorPoints = [];
  const warnings = [];
  const errors = [];
  const seenSegmentsByRole = new Map();
  let walls = [];
  let beams = [];
  let openings = [];
  const pendingOpenings = [];
  const requiredOpeningGroupIds = new Set();

  for (const group of Array.isArray(groups) ? groups : []) {
    const role = normalizePostprocessRole(group?.userRole);
    if (role === "ignore") {
      continue;
    }

    const keptSegments = [];
    const seenSegments = seenSegmentsByRole.get(role) || [];
    seenSegmentsByRole.set(role, seenSegments);

    for (const entity of Array.isArray(group?.entities) ? group.entities : []) {
      const rawSegments = entityToSegments(entity);
      if (rawSegments.length === 0) {
        warnings.push(
          createWarning(
            "cad_degenerate_entity",
            `Ignored ${entity.kind || entity.type || "entity"} without usable geometry during postprocess.`,
            group.id,
          ),
        );
        continue;
      }

      for (const rawSegment of rawSegments) {
        const translatedStart = subtractPoint(rawSegment.start, originOffset);
        const translatedEnd = subtractPoint(rawSegment.end, originOffset);
        const snappedStart = snapPoint(translatedStart, anchorPoints, CAD_POSTPROCESS_ENDPOINT_SNAP_METERS);
        const snappedEnd = snapPoint(translatedEnd, anchorPoints, CAD_POSTPROCESS_ENDPOINT_SNAP_METERS);
        const segment = {
          ...rawSegment,
          start: snappedStart.point,
          end: snappedEnd.point,
        };

        if (snappedStart.snapped || snappedEnd.snapped) {
          warnings.push(
            createWarning(
              "cad_endpoint_snapped",
              `Snapped nearby endpoints in group ${group.id || "group"} to stabilize CAD geometry.`,
              group.id,
            ),
          );
        }

        const lengthMeters = getSegmentLength(segment);
        if (lengthMeters <= CAD_POSTPROCESS_DEGENERATE_SEGMENT_METERS) {
          warnings.push(
            createWarning(
              "cad_degenerate_segment",
              `Skipped degenerate segment in group ${group.id || "group"}.`,
              group.id,
            ),
          );
          continue;
        }
        if (lengthMeters < CAD_POSTPROCESS_SHORT_SEGMENT_METERS) {
          warnings.push(
            createWarning(
              "cad_short_segment",
              `Skipped short segment under ${CAD_POSTPROCESS_SHORT_SEGMENT_METERS}m in group ${group.id || "group"}.`,
              group.id,
            ),
          );
          continue;
        }
        if (seenSegments.some((existing) => segmentsAreEquivalent(existing, segment, CAD_POSTPROCESS_DUPLICATE_TOLERANCE_METERS))) {
          warnings.push(
            createWarning(
              "cad_duplicate_segment",
              `Skipped duplicate segment in group ${group.id || "group"}.`,
              group.id,
            ),
          );
          continue;
        }

        segment.lengthMeters = lengthMeters;
        keptSegments.push(segment);
        seenSegments.push(segment);
      }
    }

    if (role === "wall") {
      const wallBaseIndex = walls.length;
      const defaultWallThicknessMeters = defaults.wallThicknessMeters ?? CAD_DEFAULT_WALL_THICKNESS_METERS;
      const paired = pairWallParallelSegments(keptSegments, {
        defaultThicknessMeters: defaultWallThicknessMeters,
      });
      if (paired.pairedPairCount > 0) {
        warnings.push(
          createWarning(
            "cad_wall_face_pairs_collapsed",
            `Collapsed ${paired.pairedPairCount} parallel CAD wall face pair(s) into centerline wall geometry.`,
            group.id,
          ),
        );
      }
      if (paired.unpairedLineCount > 0) {
        warnings.push(
          createWarning(
            "cad_wall_pair_unpaired_lines",
            `Detected ${paired.unpairedLineCount} unpaired CAD wall line(s); imported them with default ${Math.round(defaultWallThicknessMeters * 100)}cm wall thickness for confirmation.`,
            group.id,
          ),
        );
      }
      if (paired.abnormalThicknesses.length > 0) {
        const thicknessRange = numberRange(paired.abnormalThicknesses);
        if (thicknessRange) {
          const maxThicknessCentimeters = Math.round(thicknessRange.max * 100);
          warnings.push(
            createWarning(
              "cad_wall_pair_abnormal_thickness",
              `Found ${paired.abnormalThicknesses.length} CAD wall pair(s) thicker than 35cm (measured up to ${maxThicknessCentimeters}cm); confirm whether they are shear walls or columns.`,
              group.id,
            ),
          );
        }
      }
      paired.segments.forEach((segment, index) => {
        walls.push({
          id: createOutputId("wall", group.id, wallBaseIndex + index),
          start: segment.start,
          end: segment.end,
          thickness: inferThicknessMeters(segment, defaultWallThicknessMeters),
          height: inferHeightMeters(segment, defaults.wallHeightMeters ?? CAD_DEFAULT_WALL_HEIGHT_METERS),
          ...buildSourceColorFields(group, segment),
        });
      });
      continue;
    }

    if (role === "beam") {
      const beamBaseIndex = beams.length;
      const collapsed = collapseParallelFacePairs(keptSegments, {
        preferredThicknessMeters: defaults.beamThicknessMeters ?? CAD_DEFAULT_BEAM_THICKNESS_METERS,
        maxIterations: defaults.beamFaceCollapseMaxIterations ?? 4,
      });
      if (collapsed.collapsedPairCount > 0) {
        warnings.push(
          createWarning(
            "cad_beam_face_pairs_collapsed",
            `Collapsed ${collapsed.collapsedPairCount} parallel CAD beam face pair(s) into centerline beam geometry.`,
            group.id,
          ),
        );
      }
      const merged = mergeCollinearSegments(collapsed.segments, {
        maxGapMeters: defaults.beamCollinearMergeGapMeters ?? 0,
        lineToleranceMeters: defaults.beamCollinearMergeToleranceMeters ?? CAD_POSTPROCESS_COLLINEAR_MERGE_TOLERANCE_METERS,
      });
      if (merged.mergedSegmentCount > 0) {
        warnings.push(
          createWarning(
            "cad_beam_collinear_segments_merged",
            `Merged ${merged.mergedSegmentCount} collinear CAD beam segment(s) across small drafting gaps.`,
            group.id,
          ),
        );
      }
      merged.segments.forEach((segment, index) => {
        beams.push({
          id: createOutputId("beam", group.id, beamBaseIndex + index),
          start: segment.start,
          end: segment.end,
          thickness: inferThicknessMeters(segment, defaults.beamThicknessMeters ?? CAD_DEFAULT_BEAM_THICKNESS_METERS),
          height: inferHeightMeters(segment, defaults.beamHeightMeters ?? CAD_DEFAULT_BEAM_HEIGHT_METERS),
          baseHeight: inferBaseHeightMeters(segment, defaults.beamBaseHeightMeters ?? CAD_DEFAULT_BEAM_BASE_HEIGHT_METERS),
          ...buildSourceColorFields(group, segment),
        });
      });
      continue;
    }

    if (role === "opening") {
      const required = isRequiredOpeningGroup(group, defaults);
      if (required) {
        requiredOpeningGroupIds.add(group.id);
      }
      const openingBaseIndex = openings.length;
      keptSegments.forEach((segment, index) => {
        const opening = {
          id: createOutputId("opening", group.id, openingBaseIndex + index),
          sourceEntityKind: segment.sourceEntityKind,
          center: {
            x: (segment.start.x + segment.end.x) / 2,
            y: (segment.start.y + segment.end.y) / 2,
          },
          rotation: toOpeningRotationDegrees(segment),
          width: segment.lengthMeters,
          height: inferHeightMeters(
            segment,
            defaults.openingHeightMeters ?? CAD_DEFAULT_OPENING_HEIGHT_METERS,
          ),
          baseHeight: inferBaseHeightMeters(
            segment,
            defaults.openingBaseHeightMeters ?? CAD_DEFAULT_OPENING_BASE_HEIGHT_METERS,
          ),
          ...buildSourceColorFields(group, segment),
        };
        openings.push(opening);
        pendingOpenings.push({ opening, segment, groupId: group.id, required });
      });
    }
  }

  const normalizedWalls = normalizeMostlyOverlappingSameLengthLines(walls);
  walls = normalizedWalls.elements;
  if (normalizedWalls.removedCount > 0) {
    warnings.push(
      createWarning(
        "cad_wall_same_length_overlap_normalized",
        `Removed ${normalizedWalls.removedCount} mostly-overlapping same-length CAD wall segment(s).`,
      ),
    );
  }

  const normalizedBeams = normalizeMostlyOverlappingSameLengthLines(beams);
  beams = normalizedBeams.elements;
  if (normalizedBeams.removedCount > 0) {
    warnings.push(
      createWarning(
        "cad_beam_same_length_overlap_normalized",
        `Removed ${normalizedBeams.removedCount} mostly-overlapping same-length CAD beam segment(s).`,
      ),
    );
  }

  const normalizedOpenings = normalizeMostlyOverlappingSameLengthOpenings(openings);
  openings = normalizedOpenings.openings;
  if (normalizedOpenings.removedCount > 0) {
    warnings.push(
      createWarning(
        "cad_opening_same_length_overlap_normalized",
        `Removed ${normalizedOpenings.removedCount} mostly-overlapping same-length CAD opening segment(s).`,
      ),
    );
  }

  const keptOpenings = new Set(openings);
  const keptPendingOpenings = pendingOpenings.filter((pending) => keptOpenings.has(pending.opening));
  attachHighConfidenceOpeningsToWalls(keptPendingOpenings, walls);
  const inferredRequiredClusters = attachRequiredOpeningClusters(keptPendingOpenings, walls, defaults);
  const inferredRequired = attachRequiredOpeningsToNearestWalls(keptPendingOpenings, walls, defaults);
  const inferredRequiredOpeningCount = inferredRequiredClusters.attachedCount + inferredRequired.attachedCount;
  const inferredRequiredExtendedWallCount = inferredRequiredClusters.extendedWallCount + inferredRequired.extendedWallCount;
  if (inferredRequiredOpeningCount > 0) {
    warnings.push(
      createWarning(
        "cad_required_opening_nearest_wall_inferred",
        `Inferred ${inferredRequiredOpeningCount} required CAD opening marker(s) onto nearby wall geometry and extended ${inferredRequiredExtendedWallCount} wall segment(s) to host them.`,
      ),
    );
  }
  const outputOpeningCandidates = openings.filter((opening) => !inferredRequiredClusters.consumedOpenings.has(opening));
  const finalizedRawOpenings = outputOpeningCandidates.map(finalizeAttachedOpening).filter(Boolean);
  const unattachedOpeningCount = outputOpeningCandidates.length - finalizedRawOpenings.length;
  if (unattachedOpeningCount > 0) {
    warnings.push(
      createWarning(
        "cad_opening_unattached_skipped",
        `Skipped ${unattachedOpeningCount} CAD opening segment(s) that could not be attached to a wall.`,
      ),
    );
  }
  let finalizedOpenings = [
    ...inferredRequiredClusters.openings.map(finalizeAttachedOpening).filter(Boolean),
    ...finalizedRawOpenings,
  ];
  const normalizedAttachedOpenings = normalizeAttachedSameLengthOverlappingOpenings(finalizedOpenings, walls);
  finalizedOpenings = normalizedAttachedOpenings.openings;
  if (normalizedAttachedOpenings.removedCount > 0) {
    warnings.push(
      createWarning(
        "cad_opening_same_length_overlap_normalized",
        `Removed ${normalizedAttachedOpenings.removedCount} mostly-overlapping same-length CAD opening segment(s).`,
      ),
    );
  }
  for (const groupId of requiredOpeningGroupIds) {
    const requiredPending = keptPendingOpenings.filter((pending) => pending.required && pending.groupId === groupId);
    const handledCount = requiredPending.filter((pending) => pending.opening.wallId || pending.clusterConsumed).length;
    if (requiredPending.length > 0 && handledCount === 0) {
      errors.push(
        createError(
          CAD_REQUIRED_OPENING_UNATTACHED_CODE,
          `Required CAD opening group ${groupId} could not be attached to any wall. Adjust wall/opening roles or source geometry before importing.`,
          groupId,
        ),
      );
    }
  }

  const report = buildCadImportReport({ errors, warnings });
  return createCadImportCommitInput({
    units: "m",
    walls,
    beams,
    openings: finalizedOpenings,
    originOffset,
    report,
  });
}
