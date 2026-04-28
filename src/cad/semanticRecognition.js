import { createCadImportGroup } from "./types.js";

const OPENING_PAIR_MAX_DISTANCE_METERS = 0.8;
const OPENING_MARKER_MAX_DISTANCE_METERS = 3.2;
const OPENING_MARKER_MIN_LENGTH_METERS = 0.35;
const OPENING_MARKER_MAX_LENGTH_METERS = 8;
const FALLBACK_MIN_WALL_LENGTH_METERS = 8;
const FALLBACK_MIN_WALL_ENTITY_COUNT = 4;

function normalizeString(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function normalizePoint(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y)
    ? { x: point.x, y: point.y }
    : null;
}

function distance(left, right) {
  return Math.hypot(right.x - left.x, right.y - left.y);
}

function midpoint(start, end) {
  return {
    x: (start.x + end.x) / 2,
    y: (start.y + end.y) / 2,
  };
}

function getEntityPoints(entity = {}) {
  switch (entity.kind || entity.type) {
    case "LINE": {
      const start = normalizePoint(entity.start) || normalizePoint(entity.vertices?.[0]);
      const end = normalizePoint(entity.end) || normalizePoint(entity.vertices?.[1]);
      return start && end ? [start, end] : [];
    }
    case "LWPOLYLINE":
    case "POLYLINE":
      return (Array.isArray(entity.points) ? entity.points : entity.vertices || [])
        .map(normalizePoint)
        .filter(Boolean);
    case "ARC": {
      const center = normalizePoint(entity.center);
      const radius = Number.isFinite(entity.radius) ? entity.radius : null;
      return center && radius !== null && radius > 0
        ? [
          { x: center.x - radius, y: center.y - radius },
          { x: center.x + radius, y: center.y + radius },
        ]
        : [];
    }
    default:
      return [];
  }
}

function getEntityBounds(entity = {}) {
  return getEntityPoints(entity).reduce((bounds, point) => {
    if (!bounds) {
      return { minX: point.x, minY: point.y, maxX: point.x, maxY: point.y };
    }
    return {
      minX: Math.min(bounds.minX, point.x),
      minY: Math.min(bounds.minY, point.y),
      maxX: Math.max(bounds.maxX, point.x),
      maxY: Math.max(bounds.maxY, point.y),
    };
  }, null);
}

function combineBounds(left, right) {
  if (!left) return right;
  if (!right) return left;
  return {
    minX: Math.min(left.minX, right.minX),
    minY: Math.min(left.minY, right.minY),
    maxX: Math.max(left.maxX, right.maxX),
    maxY: Math.max(left.maxY, right.maxY),
  };
}

function getGroupBounds(group = {}) {
  return (Array.isArray(group.entities) ? group.entities : [])
    .reduce((bounds, entity) => combineBounds(bounds, getEntityBounds(entity)), null);
}

function getLineSegment(entity = {}) {
  const start = normalizePoint(entity.start) || normalizePoint(entity.vertices?.[0]);
  const end = normalizePoint(entity.end) || normalizePoint(entity.vertices?.[1]);
  if (!start || !end) {
    return null;
  }
  const lengthMeters = distance(start, end);
  return Number.isFinite(lengthMeters) && lengthMeters > 0
    ? { start, end, midpoint: midpoint(start, end), lengthMeters }
    : null;
}

function parseAnnotationLabel(entity = {}) {
  const text = normalizeString(entity.plainText || entity.text).trim();
  const match = text.match(/^(H1|H2|H|W)\s*[:：]?\s*(-?\d+(?:\.\d+)?)/i);
  if (!match) {
    return null;
  }
  const position = normalizePoint(entity.position);
  if (!position) {
    return null;
  }
  return {
    key: match[1].toUpperCase(),
    value: Number(match[2]),
    position,
    sourceBlockName: normalizeString(entity.sourceBlockName),
    sourceEntityId: normalizeString(entity.sourceEntityId),
  };
}

function annotationValueToMeters(value, calibration = {}) {
  if (!Number.isFinite(value)) {
    return null;
  }
  if (Number.isFinite(calibration.scaleToMeters) && calibration.scaleToMeters > 0) {
    return value * calibration.scaleToMeters;
  }
  if (calibration.sourceUnit === "mm") {
    return value / 1000;
  }
  if (calibration.sourceUnit === "cm") {
    return value / 100;
  }
  return value;
}

function inferLayerRole(layerName) {
  const normalized = normalizeString(layerName).trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (/(^|[-_ .])(door|doors|window|windows|win|opening|openings|fenestration|门|窗|开口)([-_ .]|$)/.test(normalized)) {
    return "opening";
  }
  if (/(^|[-_ .])(column|columns|pillar|pillars)([-_ .]|$)/.test(normalized) || normalized.includes("柱子") || normalized.includes("柱")) {
    return "wall";
  }
  if (/(^|[-_ .])(wall|walls|partition|room|outline|boundary|perimeter|墙|外框|轮廓|边界)([-_ .]|$)/.test(normalized)) {
    return "wall";
  }
  return null;
}

function inferSourceSemanticRole(entity = {}) {
  const hints = [
    entity.sourceBlockName,
    entity.sourceInsertLayer,
    entity.plainText,
    entity.text,
  ];
  return hints.some((hint) => inferLayerRole(hint) === "wall") ? "wall" : null;
}

function cloneGroupWithRole(group, role) {
  return createCadImportGroup({
    ...group,
    suggestedRole: role,
    userRole: group.userRole === "ignore" || group.userRole === group.suggestedRole ? role : group.userRole,
  });
}

function listAnnotations(groups = []) {
  return groups
    .flatMap((group) => (Array.isArray(group.entities) ? group.entities : []))
    .filter((entity) => entity?.kind === "TEXT" || entity?.kind === "MTEXT")
    .map(parseAnnotationLabel)
    .filter(Boolean);
}

function pairOpeningHeightLabels(labels = []) {
  const h1Labels = labels.filter((label) => label.key === "H1");
  const h2Labels = labels.filter((label) => label.key === "H2");
  const usedH2 = new Set();
  const pairs = [];

  for (const h1 of h1Labels) {
    let best = null;
    for (const h2 of h2Labels) {
      if (usedH2.has(h2)) {
        continue;
      }
      const labelDistance = distance(h1.position, h2.position);
      if (labelDistance > OPENING_PAIR_MAX_DISTANCE_METERS) {
        continue;
      }
      if (!best || labelDistance < best.labelDistance) {
        best = { h1, h2, labelDistance };
      }
    }
    if (best) {
      usedH2.add(best.h2);
      pairs.push(best);
    }
  }

  return pairs;
}

function listMarkerLines(groups = []) {
  return groups.flatMap((group) => (
    (Array.isArray(group.entities) ? group.entities : [])
      .filter((entity) => entity?.kind === "LINE")
      .map((entity) => {
        const segment = getLineSegment(entity);
        if (!segment) {
          return null;
        }
        return {
          entity,
          group,
          ...segment,
          sourceBlockName: normalizeString(entity.sourceBlockName),
        };
      })
      .filter(Boolean)
  ));
}

function isLikelyOpeningMarker(marker, pair) {
  if (marker.lengthMeters < OPENING_MARKER_MIN_LENGTH_METERS || marker.lengthMeters > OPENING_MARKER_MAX_LENGTH_METERS) {
    return false;
  }
  const pairBlock = pair.h1.sourceBlockName || pair.h2.sourceBlockName;
  if (pairBlock && marker.sourceBlockName && pairBlock !== marker.sourceBlockName) {
    return false;
  }
  return true;
}

function findNearestMarker(pair, markers, usedMarkers) {
  const pairPosition = midpoint(pair.h1.position, pair.h2.position);
  let best = null;
  for (const marker of markers) {
    if (usedMarkers.has(marker.entity)) {
      continue;
    }
    if (!isLikelyOpeningMarker(marker, pair)) {
      continue;
    }
    const markerDistance = distance(pairPosition, marker.midpoint);
    if (markerDistance > OPENING_MARKER_MAX_DISTANCE_METERS) {
      continue;
    }
    const hasSharedBlock = marker.sourceBlockName && (marker.sourceBlockName === pair.h1.sourceBlockName || marker.sourceBlockName === pair.h2.sourceBlockName);
    const score = markerDistance + (hasSharedBlock ? 0 : 0.75);
    if (!best || score < best.score) {
      best = { marker, markerDistance, score };
    }
  }
  return best;
}

function createOpeningCandidate(pair, marker, calibration) {
  const h1Meters = annotationValueToMeters(pair.h1.value, calibration);
  const h2Meters = annotationValueToMeters(pair.h2.value, calibration);
  if (h1Meters === null || h2Meters === null) {
    return null;
  }
  const low = Math.min(h1Meters, h2Meters);
  const high = Math.max(h1Meters, h2Meters);
  const entity = structuredClone(marker.entity);
  entity.sourceSemanticRole = "opening";
  const sourceAnnotationIds = [pair.h1.sourceEntityId, pair.h2.sourceEntityId].filter(Boolean);
  entity.sourceAnnotationIds = sourceAnnotationIds;
  entity.baseHeightMeters = Math.max(0, low);
  entity.heightMeters = Math.max(0.1, high - low);
  return {
    entity,
    sourceMarkerId: normalizeString(marker.entity.sourceEntityId),
    sourceAnnotationIds,
  };
}

function recognizeOpeningCandidates(groups = [], calibration = {}) {
  const pairs = pairOpeningHeightLabels(listAnnotations(groups));
  if (pairs.length === 0) {
    return [];
  }
  const markers = listMarkerLines(groups);
  const usedMarkers = new Set();
  const candidates = [];

  for (const pair of pairs) {
    const match = findNearestMarker(pair, markers, usedMarkers);
    if (!match) {
      continue;
    }
    const candidate = createOpeningCandidate(pair, match.marker, calibration);
    if (!candidate) {
      continue;
    }
    usedMarkers.add(match.marker.entity);
    candidates.push(candidate);
  }

  return candidates;
}

function createOpeningGroup(candidates) {
  const entities = candidates.map((candidate) => candidate.entity);
  if (entities.length === 0) {
    return null;
  }
  const totalLengthMeters = entities.reduce((total, entity) => {
    const segment = getLineSegment(entity);
    return total + (segment?.lengthMeters || 0);
  }, 0);
  return createCadImportGroup({
    id: "cad-semantic-openings",
    layerName: "semantic-opening",
    aciColor: null,
    colorHex: "#6ec88e",
    entityCount: entities.length,
    totalLengthMeters,
    suggestedRole: "opening",
    userRole: "opening",
    entities,
  });
}

function hasTextEntities(group = {}) {
  return (Array.isArray(group.entities) ? group.entities : [])
    .some((entity) => entity?.kind === "TEXT" || entity?.kind === "MTEXT");
}

function hasInsertedBlockEntities(group = {}) {
  return (Array.isArray(group.entities) ? group.entities : [])
    .some((entity) => typeof entity?.sourceBlockName === "string" && entity.sourceBlockName);
}

function isFallbackWallCandidate(group = {}) {
  if (group.userRole !== "ignore" || hasTextEntities(group) || hasInsertedBlockEntities(group)) {
    return false;
  }
  const bounds = getGroupBounds(group);
  if (!bounds) {
    return false;
  }
  const spanX = bounds.maxX - bounds.minX;
  const spanY = bounds.maxY - bounds.minY;
  return group.totalLengthMeters >= FALLBACK_MIN_WALL_LENGTH_METERS
    && group.entityCount >= FALLBACK_MIN_WALL_ENTITY_COUNT
    && spanX >= 1
    && spanY >= 1
    && spanX <= 250
    && spanY <= 250;
}

function applyLayerRoles(groups = []) {
  return groups.map((group) => {
    const layerRole = inferLayerRole(group.layerName);
    return layerRole ? cloneGroupWithRole(group, layerRole) : group;
  });
}

function applySourceSemanticRoles(groups = []) {
  return groups.map((group) => {
    if (group.userRole !== "ignore") {
      return group;
    }
    const sourceRole = (Array.isArray(group.entities) ? group.entities : [])
      .map(inferSourceSemanticRole)
      .find(Boolean);
    return sourceRole ? cloneGroupWithRole(group, sourceRole) : group;
  });
}

function suppressSourceEntities(groups = [], suppressedSourceIds) {
  if (!(suppressedSourceIds instanceof Set) || suppressedSourceIds.size === 0) {
    return groups;
  }
  return groups.map((group) => {
    const entities = (Array.isArray(group.entities) ? group.entities : [])
      .filter((entity) => !suppressedSourceIds.has(entity?.sourceEntityId));
    if (entities.length === group.entities?.length) {
      return group;
    }
    const totalLengthMeters = entities.reduce((total, entity) => total + (getLineSegment(entity)?.lengthMeters || 0), 0);
    return createCadImportGroup({
      ...group,
      entityCount: entities.length,
      totalLengthMeters,
      entities,
    });
  });
}

export function recognizeCadSemanticRoles(draft = {}) {
  const groups = Array.isArray(draft.groups) ? draft.groups : [];
  const layerRecognizedGroups = applySourceSemanticRoles(applyLayerRoles(groups));
  const openingCandidates = recognizeOpeningCandidates(layerRecognizedGroups, draft.calibration);
  const suppressedSourceIds = new Set(
    openingCandidates
      .flatMap((candidate) => [candidate.sourceMarkerId, ...(candidate.sourceAnnotationIds || [])])
      .filter(Boolean),
  );
  const sourceGroups = suppressSourceEntities(layerRecognizedGroups, suppressedSourceIds)
    .filter((group) => (Array.isArray(group.entities) ? group.entities : []).length > 0);
  const openingGroups = [createOpeningGroup(openingCandidates)].filter(Boolean);

  const hasWall = sourceGroups.some((group) => group.userRole === "wall");
  const fallbackGroups = [];
  if (!hasWall && openingCandidates.length >= 3) {
    const wallCandidate = sourceGroups
      .filter(isFallbackWallCandidate)
      .sort((left, right) => right.totalLengthMeters - left.totalLengthMeters)[0];
    if (wallCandidate) {
      fallbackGroups.push(cloneGroupWithRole(wallCandidate, "wall"));
    }
  }

  const fallbackIds = new Set(fallbackGroups.map((group) => group.id));
  return {
    ...draft,
    groups: [
      ...sourceGroups.filter((group) => !fallbackIds.has(group.id)),
      ...fallbackGroups,
      ...openingGroups,
    ],
  };
}
