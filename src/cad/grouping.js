import { createCadImportGroup } from "./types.js";

function normalizeString(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function normalizeColorHex(value) {
  return typeof value === "string" ? value : "";
}

function normalizeNumber(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function cloneEntityPayload(entity = {}, source = {}) {
  const cloned = structuredClone(entity);
  if (typeof cloned.sourceEntityId !== "string" && typeof source.id === "string") {
    cloned.sourceEntityId = source.id;
  }
  if (typeof cloned.layerName !== "string") {
    cloned.layerName = normalizeString(source.layerName, "0");
  }
  if (!Number.isFinite(cloned.aciColor) && Number.isFinite(source.aciColor)) {
    cloned.aciColor = source.aciColor;
  }
  if (typeof cloned.colorHex !== "string" && typeof source.colorHex === "string") {
    cloned.colorHex = source.colorHex;
  }
  return cloned;
}

function normalizePoint(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y)
    ? { x: point.x, y: point.y }
    : null;
}

function getPolylinePoints(entity) {
  const points = Array.isArray(entity?.points) ? entity.points : entity?.vertices;
  return Array.isArray(points) ? points.map(normalizePoint).filter(Boolean) : [];
}

function measureLineLikeLength(entity) {
  const start = normalizePoint(entity?.start) || normalizePoint(entity?.vertices?.[0]);
  const end = normalizePoint(entity?.end) || normalizePoint(entity?.vertices?.[1]);
  if (!start || !end) {
    return 0;
  }
  return Math.hypot(end.x - start.x, end.y - start.y);
}

function measurePolylineLength(entity) {
  const points = getPolylinePoints(entity);
  if (points.length < 2) {
    return 0;
  }
  let total = 0;
  for (let index = 0; index < points.length - 1; index += 1) {
    total += Math.hypot(points[index + 1].x - points[index].x, points[index + 1].y - points[index].y);
  }
  if (entity?.closed === true || entity?.shape === true) {
    total += Math.hypot(points[0].x - points[points.length - 1].x, points[0].y - points[points.length - 1].y);
  }
  return total;
}

function normalizeArcSweep(entity) {
  const startAngle = Number.isFinite(entity?.startAngle) ? entity.startAngle : 0;
  let endAngle = Number.isFinite(entity?.endAngle) ? entity.endAngle : startAngle;
  while (endAngle < startAngle) {
    endAngle += Math.PI * 2;
  }
  return endAngle - startAngle;
}

function measureArcLength(entity) {
  const radius = normalizeNumber(entity?.radius, 0);
  if (radius <= 0) {
    return 0;
  }
  const angleLength = Number.isFinite(entity?.angleLength)
    ? Math.abs(entity.angleLength)
    : normalizeArcSweep(entity);
  return radius * angleLength;
}

function measurePrimitiveLength(entity = {}) {
  switch (entity.kind || entity.type) {
    case "LINE":
      return measureLineLikeLength(entity);
    case "LWPOLYLINE":
    case "POLYLINE":
      return measurePolylineLength(entity);
    case "ARC":
      return measureArcLength(entity);
    default:
      return 0;
  }
}

function listEntityPayloads(source = {}) {
  if (Array.isArray(source.entities) && source.entities.length > 0) {
    return source.entities.map((entity) => cloneEntityPayload(entity, source));
  }
  return [cloneEntityPayload(source, source)];
}

function inferSourceLengthMeters(source = {}) {
  if (Number.isFinite(source.lengthMeters)) {
    return source.lengthMeters;
  }
  return listEntityPayloads(source).reduce((total, entity) => total + measurePrimitiveLength(entity), 0);
}

function createGroupKey(layerName, aciColor) {
  return `${layerName}\u0000${Number.isFinite(aciColor) ? aciColor : "null"}`;
}

function isColumnOrPillarHint(value) {
  const normalized = normalizeString(value).trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return /(^|[-_ .])(column|columns|pillar|pillars)([-_ .]|$)/.test(normalized)
    || normalized.includes("柱子")
    || normalized.includes("柱");
}

export function suggestCadGroupRole(group = {}) {
  const layerName = normalizeString(group.layerName).trim().toLowerCase();
  if (!layerName) {
    return "ignore";
  }
  if (/(^|[-_ .])(beam|girder|joist|梁)([-_ .]|$)/.test(layerName)) {
    return "beam";
  }
  if (/(^|[-_ .])(window|win|opening|door|fenestration|窗|门|开口)([-_ .]|$)/.test(layerName)) {
    return "opening";
  }
  if (isColumnOrPillarHint(layerName)) {
    return "wall";
  }
  if (/(^|[-_ .])(wall|walls|partition|outline|room|boundary|perimeter|墙|外框|轮廓|边界)([-_ .]|$)/.test(layerName)) {
    return "wall";
  }
  return "ignore";
}

export function groupCadEntities(sourceEntities = []) {
  const groupsByKey = new Map();

  for (const source of Array.isArray(sourceEntities) ? sourceEntities : []) {
    const layerName = normalizeString(source?.layerName, "0");
    const aciColor = Number.isFinite(source?.aciColor) ? source.aciColor : null;
    const colorHex = normalizeColorHex(source?.colorHex);
    const key = createGroupKey(layerName, aciColor);
    let group = groupsByKey.get(key);

    if (!group) {
      const suggestedRole = suggestCadGroupRole({ layerName });
      group = {
        id: typeof source?.groupId === "string" ? source.groupId : `cad-group-${groupsByKey.size + 1}`,
        layerName,
        aciColor,
        colorHex,
        entityCount: 0,
        totalLengthMeters: 0,
        suggestedRole,
        userRole: suggestedRole,
        entities: [],
      };
      groupsByKey.set(key, group);
    }

    group.entityCount += 1;
    group.totalLengthMeters += inferSourceLengthMeters(source);
    group.entities.push(...listEntityPayloads(source));
  }

  return [...groupsByKey.values()].map((group) => createCadImportGroup(group));
}
