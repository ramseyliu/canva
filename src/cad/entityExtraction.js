import { transformCadOcsPointToWcs } from "./ocsTransform.js";
import { createCadImportIssue } from "./types.js";

const CAD_ARC_EXTRACTION_MAX_STEP_RADIANS = Math.PI / 36;

function normalizeString(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function normalizeFiniteNumber(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function normalizePoint(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y)
    ? { x: point.x, y: point.y }
    : null;
}

function normalizeEntityId(entity, index) {
  if (typeof entity?.__cadSourceId === "string" && entity.__cadSourceId.trim()) {
    return entity.__cadSourceId.trim();
  }
  if (entity?.handle != null && `${entity.handle}`.trim()) {
    return `cad-entity-${String(entity.handle).trim()}`;
  }
  return `cad-entity-${index + 1}`;
}

function normalizeColorHex(color) {
  if (!Number.isFinite(color)) {
    return "";
  }
  const clamped = Math.max(0, Math.min(0xffffff, Math.round(color)));
  return `#${clamped.toString(16).padStart(6, "0")}`;
}

function getEntityBlockName(entity = {}) {
  return normalizeString(entity.name || entity.block || entity.blockName).trim();
}

function getCadBlock(blocks, blockName) {
  if (!blockName || !blocks) {
    return null;
  }
  if (blocks instanceof Map) {
    return blocks.get(blockName) || null;
  }
  return blocks[blockName] || null;
}

function isLayerZero(layerName) {
  const normalized = normalizeString(layerName).trim();
  return !normalized || normalized === "0";
}

function isInheritedColorIndex(colorIndex) {
  return !Number.isFinite(colorIndex) || colorIndex === 0 || colorIndex === 256;
}

function isCadPrintFrameLayerName(layerName) {
  const normalized = normalizeString(layerName).trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  const compact = normalized.replace(/[\s_.-]+/g, "");
  return compact.includes("打印框")
    || compact.includes("图框")
    || compact.includes("titleblock")
    || compact.includes("sheetborder")
    || compact.includes("paperborder")
    || compact.includes("plotframe")
    || ((compact.includes("print") || compact.includes("plot") || compact.includes("sheet") || compact.includes("title"))
      && (compact.includes("frame") || compact.includes("border")));
}

function shouldSkipCadEntity(entity = {}, inheritedLayerName = "") {
  const layerName = normalizeString(entity.layer, inheritedLayerName);
  return isCadPrintFrameLayerName(layerName);
}

function createIdentityTransform() {
  return {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    tx: 0,
    ty: 0,
    zScale: 1,
    tz: 0,
    rotationDegrees: 0,
  };
}

function composeTransforms(parent, child) {
  return {
    a: parent.a * child.a + parent.c * child.b,
    b: parent.b * child.a + parent.d * child.b,
    c: parent.a * child.c + parent.c * child.d,
    d: parent.b * child.c + parent.d * child.d,
    tx: parent.a * child.tx + parent.c * child.ty + parent.tx,
    ty: parent.b * child.tx + parent.d * child.ty + parent.ty,
    zScale: parent.zScale * child.zScale,
    tz: parent.zScale * child.tz + parent.tz,
    rotationDegrees: parent.rotationDegrees + child.rotationDegrees,
  };
}

function createInsertTransform(insert = {}, block = {}) {
  const position = insert.position || {};
  const base = block.position || {};
  const xScale = Number.isFinite(insert.xScale) ? insert.xScale : 1;
  const yScale = Number.isFinite(insert.yScale) ? insert.yScale : 1;
  const zScale = Number.isFinite(insert.zScale) ? insert.zScale : 1;
  const rotationDegrees = Number.isFinite(insert.rotation) ? insert.rotation : 0;
  const rotationRadians = (rotationDegrees * Math.PI) / 180;
  const cos = Math.cos(rotationRadians);
  const sin = Math.sin(rotationRadians);
  const a = cos * xScale;
  const b = sin * xScale;
  const c = -sin * yScale;
  const d = cos * yScale;
  const baseX = normalizeFiniteNumber(base.x);
  const baseY = normalizeFiniteNumber(base.y);
  const baseZ = normalizeFiniteNumber(base.z);

  return {
    a,
    b,
    c,
    d,
    tx: normalizeFiniteNumber(position.x) - a * baseX - c * baseY,
    ty: normalizeFiniteNumber(position.y) - b * baseX - d * baseY,
    zScale,
    tz: normalizeFiniteNumber(position.z) - zScale * baseZ,
    rotationDegrees,
  };
}

function applyTransformToPoint(point = {}, transform) {
  return {
    x: transform.a * point.x + transform.c * point.y + transform.tx,
    y: transform.b * point.x + transform.d * point.y + transform.ty,
    z: transform.zScale * normalizeFiniteNumber(point.z) + transform.tz,
  };
}

function transformRawEntityPoint(point, rawEntity, transform, fallbackZ = 0) {
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) {
    return null;
  }
  const wcsPoint = transformCadOcsPointToWcs({
    x: point.x,
    y: point.y,
    z: getPointZ(point, fallbackZ),
  }, rawEntity);
  return applyTransformToPoint(wcsPoint, transform);
}

function removeExtrusionProperties(entity = {}) {
  const {
    extrusionDirection,
    extrusionDirectionX,
    extrusionDirectionY,
    extrusionDirectionZ,
    ...rest
  } = entity;
  return rest;
}

function getAffineAverageScale(transform) {
  const xScale = Math.hypot(transform.a, transform.b);
  const yScale = Math.hypot(transform.c, transform.d);
  if (Number.isFinite(xScale) && Number.isFinite(yScale) && xScale > 0 && yScale > 0) {
    return (xScale + yScale) / 2;
  }
  return 1;
}

function inheritInsertedEntityProperties(entity = {}, insert = {}, blockName = "", sourceId = "") {
  const inheritedLayer = isLayerZero(entity.layer) ? normalizeString(insert.layer, "0") : normalizeString(entity.layer, "0");
  const inheritedColorIndex = isInheritedColorIndex(entity.colorIndex) && Number.isFinite(insert.colorIndex)
    ? insert.colorIndex
    : entity.colorIndex;
  const inheritedColor = isInheritedColorIndex(entity.colorIndex) && Number.isFinite(insert.color)
    ? insert.color
    : entity.color;

  return {
    ...entity,
    layer: inheritedLayer,
    colorIndex: inheritedColorIndex,
    color: inheritedColor,
    lineType: typeof entity.lineType === "string" ? entity.lineType : insert.lineType,
    __cadSourceId: sourceId,
    __cadSourceBlockName: blockName,
    __cadSourceInsertHandle: insert.handle != null ? String(insert.handle) : null,
    __cadSourceInsertLayer: normalizeString(insert.layer, "0"),
  };
}

function transformExpandedEntity(entity = {}, transform) {
  const transformed = removeExtrusionProperties(structuredClone(entity));
  const averageScale = getAffineAverageScale(transform);

  switch (entity.type) {
    case "LINE":
    case "LWPOLYLINE":
    case "POLYLINE":
      if (Array.isArray(entity.vertices)) {
        transformed.vertices = entity.vertices
          .map((point) => transformRawEntityPoint(point, entity, transform, normalizeFiniteNumber(entity.elevation)))
          .filter(Boolean);
      }
      if (Number.isFinite(entity.elevation)) {
        transformed.elevation = applyTransformToPoint({ x: 0, y: 0, z: entity.elevation }, transform).z;
      }
      if (Number.isFinite(entity.width)) {
        transformed.width = entity.width * averageScale;
      }
      return transformed;
    case "ARC": {
      transformed.center = transformRawEntityPoint(entity.center, entity, transform);
      if (Number.isFinite(entity.radius)) {
        transformed.radius = entity.radius * averageScale;
      }
      const rotationRadians = (transform.rotationDegrees * Math.PI) / 180;
      if (Number.isFinite(entity.startAngle)) {
        transformed.startAngle = entity.startAngle + rotationRadians;
      }
      if (Number.isFinite(entity.endAngle)) {
        transformed.endAngle = entity.endAngle + rotationRadians;
      }
      if (Number.isFinite(entity.angleLength)) {
        transformed.angleLength = entity.angleLength;
      }
      return transformed;
    }
    case "MTEXT":
      transformed.position = transformRawEntityPoint(entity.position, entity, transform);
      if (Number.isFinite(entity.height)) {
        transformed.height = entity.height * averageScale;
      }
      if (Number.isFinite(entity.width)) {
        transformed.width = entity.width * averageScale;
      }
      transformed.rotation = normalizeFiniteNumber(entity.rotation) + transform.rotationDegrees;
      return transformed;
    case "TEXT":
      transformed.startPoint = transformRawEntityPoint(entity.startPoint, entity, transform);
      transformed.endPoint = transformRawEntityPoint(entity.endPoint, entity, transform);
      if (Number.isFinite(entity.textHeight)) {
        transformed.textHeight = entity.textHeight * averageScale;
      }
      transformed.rotation = normalizeFiniteNumber(entity.rotation) + transform.rotationDegrees;
      return transformed;
    default:
      return transformed;
  }
}

function createSourceMetadata(rawEntity = {}) {
  const metadata = {};
  if (typeof rawEntity.__cadSourceBlockName === "string" && rawEntity.__cadSourceBlockName) {
    metadata.sourceBlockName = rawEntity.__cadSourceBlockName;
  }
  if (typeof rawEntity.__cadSourceInsertHandle === "string" && rawEntity.__cadSourceInsertHandle) {
    metadata.sourceInsertHandle = rawEntity.__cadSourceInsertHandle;
  }
  if (typeof rawEntity.__cadSourceInsertLayer === "string" && rawEntity.__cadSourceInsertLayer) {
    metadata.sourceInsertLayer = rawEntity.__cadSourceInsertLayer;
  }
  return metadata;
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

function normalizeAnnotationText(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value
    .replace(/\\P/g, "\n")
    .replace(/\\[fFHhWwCcTtQqAa][^;{}]*;/g, "")
    .replace(/[{}]/g, "")
    .replace(/\\[A-Za-z]+/g, "")
    .trim();
}

function isAngleWithinSweep(angle, startAngle, endAngle) {
  let candidate = angle;
  while (candidate < startAngle) {
    candidate += Math.PI * 2;
  }
  return candidate >= startAngle && candidate <= endAngle;
}

function getEntityBoundsPoints(entity = {}) {
  switch (entity.kind) {
    case "LINE":
      return [entity.start, entity.end].map(normalizePoint).filter(Boolean);
    case "LWPOLYLINE":
    case "POLYLINE":
      return (Array.isArray(entity.points) ? entity.points : []).map(normalizePoint).filter(Boolean);
    case "ARC": {
      const center = normalizePoint(entity.center);
      if (!center || !Number.isFinite(entity.radius) || entity.radius <= 0) {
        return [];
      }
      const { startAngle, endAngle } = normalizeArcAngles(entity);
      const points = [startAngle, endAngle]
        .map((angle) => ({
          x: center.x + Math.cos(angle) * entity.radius,
          y: center.y + Math.sin(angle) * entity.radius,
        }));
      for (const angle of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
        if (isAngleWithinSweep(angle, startAngle, endAngle)) {
          points.push({
            x: center.x + Math.cos(angle) * entity.radius,
            y: center.y + Math.sin(angle) * entity.radius,
          });
        }
      }
      return points;
    }
    default:
      return [];
  }
}

function accumulateBounds(bounds, point) {
  if (!point) {
    return bounds;
  }
  if (!bounds) {
    return {
      minX: point.x,
      minY: point.y,
      maxX: point.x,
      maxY: point.y,
    };
  }
  return {
    minX: Math.min(bounds.minX, point.x),
    minY: Math.min(bounds.minY, point.y),
    maxX: Math.max(bounds.maxX, point.x),
    maxY: Math.max(bounds.maxY, point.y),
  };
}

function getPointZ(point = {}, fallback = 0) {
  return Number.isFinite(point.z) ? point.z : fallback;
}

export function transformCadWcsPointToAppWorldMeters(point, scaleToMeters) {
  return {
    x: point.x * scaleToMeters,
    y: point.y * scaleToMeters,
  };
}

function transformRawPointToAppWorldMeters(rawPoint, rawEntity, scaleToMeters, fallbackZ = 0) {
  if (!Number.isFinite(rawPoint?.x) || !Number.isFinite(rawPoint?.y)) {
    return null;
  }
  const wcsPoint = transformCadOcsPointToWcs({
    x: rawPoint.x,
    y: rawPoint.y,
    z: getPointZ(rawPoint, fallbackZ),
  }, rawEntity);
  return transformCadWcsPointToAppWorldMeters(wcsPoint, scaleToMeters);
}

function createArcPolylinePoints(rawEntity, scaleToMeters) {
  const center = rawEntity?.center;
  const radius = Number.isFinite(rawEntity?.radius) ? rawEntity.radius : null;
  if (!center || radius === null || radius <= 0) {
    return [];
  }
  const centerZ = getPointZ(center);
  const { startAngle, endAngle } = normalizeArcAngles(rawEntity);
  const sweep = endAngle - startAngle;
  if (sweep <= 0) {
    return [];
  }
  const segmentCount = Math.max(1, Math.ceil(sweep / CAD_ARC_EXTRACTION_MAX_STEP_RADIANS));
  const points = [];
  for (let index = 0; index <= segmentCount; index += 1) {
    const angle = startAngle + (sweep * index) / segmentCount;
    points.push(transformRawPointToAppWorldMeters({
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius,
      z: centerZ,
    }, rawEntity, scaleToMeters));
  }
  return points.filter(Boolean);
}

function createNormalizedGeometryEntity(rawEntity, scaleToMeters) {
  const layerName = normalizeString(rawEntity?.layer, "0");
  const aciColor = Number.isFinite(rawEntity?.colorIndex) ? rawEntity.colorIndex : null;
  const colorHex = normalizeColorHex(rawEntity?.color);

  switch (rawEntity?.type) {
    case "LINE": {
      const start = transformRawPointToAppWorldMeters(rawEntity?.vertices?.[0], rawEntity, scaleToMeters);
      const end = transformRawPointToAppWorldMeters(rawEntity?.vertices?.[1], rawEntity, scaleToMeters);
      if (!start || !end) {
        return null;
      }
      return {
        layerName,
        aciColor,
        colorHex,
        entity: {
          kind: "LINE",
          start,
          end,
        },
      };
    }
    case "LWPOLYLINE": {
      const elevation = normalizeFiniteNumber(rawEntity?.elevation);
      const points = (Array.isArray(rawEntity?.vertices) ? rawEntity.vertices : [])
        .map((point) => transformRawPointToAppWorldMeters(point, rawEntity, scaleToMeters, elevation))
        .filter(Boolean);
      if (points.length < 2) {
        return null;
      }
      return {
        layerName,
        aciColor,
        colorHex,
        entity: {
          kind: "LWPOLYLINE",
          points,
          closed: rawEntity?.shape === true,
          widthMeters: Number.isFinite(rawEntity?.width) ? rawEntity.width * scaleToMeters : null,
        },
      };
    }
    case "POLYLINE": {
      const points = (Array.isArray(rawEntity?.vertices) ? rawEntity.vertices : [])
        .map((point) => transformRawPointToAppWorldMeters(point, rawEntity, scaleToMeters))
        .filter(Boolean);
      if (points.length < 2) {
        return null;
      }
      return {
        layerName,
        aciColor,
        colorHex,
        entity: {
          kind: "POLYLINE",
          points,
          closed: rawEntity?.shape === true,
        },
      };
    }
    case "ARC": {
      const points = createArcPolylinePoints(rawEntity, scaleToMeters);
      if (points.length < 2) {
        return null;
      }
      return {
        layerName,
        aciColor,
        colorHex,
        entity: {
          kind: "POLYLINE",
          points,
          closed: false,
        },
      };
    }
    case "MTEXT": {
      const position = transformRawPointToAppWorldMeters(rawEntity?.position, rawEntity, scaleToMeters);
      const rawText = normalizeString(rawEntity?.text);
      if (!position || !rawText) {
        return null;
      }
      return {
        layerName,
        aciColor,
        colorHex,
        entity: {
          kind: "MTEXT",
          position,
          text: rawText,
          plainText: normalizeAnnotationText(rawText),
          heightMeters: Number.isFinite(rawEntity?.height) ? rawEntity.height * scaleToMeters : null,
          widthMeters: Number.isFinite(rawEntity?.width) ? rawEntity.width * scaleToMeters : null,
          rotationDegrees: Number.isFinite(rawEntity?.rotation) ? rawEntity.rotation : 0,
          attachmentPoint: Number.isFinite(rawEntity?.attachmentPoint) ? rawEntity.attachmentPoint : null,
          drawingDirection: Number.isFinite(rawEntity?.drawingDirection) ? rawEntity.drawingDirection : null,
        },
      };
    }
    case "TEXT": {
      const position = transformRawPointToAppWorldMeters(rawEntity?.startPoint, rawEntity, scaleToMeters);
      const rawText = normalizeString(rawEntity?.text);
      if (!position || !rawText) {
        return null;
      }
      return {
        layerName,
        aciColor,
        colorHex,
        entity: {
          kind: "TEXT",
          position,
          text: rawText,
          plainText: normalizeAnnotationText(rawText),
          heightMeters: Number.isFinite(rawEntity?.textHeight) ? rawEntity.textHeight * scaleToMeters : null,
          rotationDegrees: Number.isFinite(rawEntity?.rotation) ? rawEntity.rotation : 0,
          horizontalJustification: Number.isFinite(rawEntity?.halign) ? rawEntity.halign : null,
          verticalJustification: Number.isFinite(rawEntity?.valign) ? rawEntity.valign : null,
        },
      };
    }
    default:
      return null;
  }
}

function createUnresolvedInsertWarning(entity = {}) {
  const blockName = normalizeString(entity.name || entity.block || entity.blockName, "unnamed");
  const layerName = normalizeString(entity.layer, "0");
  const handle = entity.handle != null && `${entity.handle}`.trim() ? `, handle ${String(entity.handle).trim()}` : "";
  return createCadImportIssue({
    code: "cad_unresolved_insert",
    message: `Unresolved INSERT "${blockName}" on layer "${layerName}"${handle} was not expanded and may contain omitted geometry.`,
    severity: "warning",
  });
}

function expandInsertEntity({
  insert,
  insertIndex,
  blocks,
  transform,
  warnings,
  expandedEntities,
  sourcePrefix,
  depth,
}) {
  if (shouldSkipCadEntity(insert)) {
    return;
  }

  const blockName = getEntityBlockName(insert);
  const block = getCadBlock(blocks, blockName);
  if (!block || !Array.isArray(block.entities)) {
    warnings.push(createUnresolvedInsertWarning(insert));
    return;
  }
  if (depth > 16) {
    warnings.push(createUnresolvedInsertWarning(insert));
    return;
  }

  const insertSourceId = normalizeEntityId(insert, insertIndex);
  const nextTransform = composeTransforms(transform, createInsertTransform(insert, block));
  block.entities.forEach((blockEntity, blockEntityIndex) => {
    const inheritedLayer = isLayerZero(blockEntity?.layer) ? normalizeString(insert.layer, "0") : normalizeString(blockEntity?.layer, "0");
    if (shouldSkipCadEntity(blockEntity, inheritedLayer)) {
      return;
    }

    const childSourceId = `${sourcePrefix}${insertSourceId}:${blockEntity?.handle != null ? String(blockEntity.handle) : blockEntityIndex + 1}`;
    const inheritedEntity = inheritInsertedEntityProperties(blockEntity, insert, blockName, childSourceId);
    if (inheritedEntity.type === "INSERT") {
      expandInsertEntity({
        insert: inheritedEntity,
        insertIndex: blockEntityIndex,
        blocks,
        transform: nextTransform,
        warnings,
        expandedEntities,
        sourcePrefix: "",
        depth: depth + 1,
      });
      return;
    }

    expandedEntities.push(transformExpandedEntity(inheritedEntity, nextTransform));
  });
}

function expandCadModelSpaceEntities(rawEntities = [], blocks = null) {
  const expandedEntities = [];
  const warnings = [];

  (Array.isArray(rawEntities) ? rawEntities : []).forEach((rawEntity, index) => {
    if (shouldSkipCadEntity(rawEntity)) {
      return;
    }
    if (rawEntity?.type === "INSERT") {
      expandInsertEntity({
        insert: rawEntity,
        insertIndex: index,
        blocks,
        transform: createIdentityTransform(),
        warnings,
        expandedEntities,
        sourcePrefix: "",
        depth: 0,
      });
      return;
    }
    expandedEntities.push(rawEntity);
  });

  return {
    entities: expandedEntities,
    warnings,
  };
}

export function createCadUnresolvedInsertWarnings(rawEntities = [], options = {}) {
  const blocks = options?.blocks || options?.document?.blocks || null;
  if (blocks) {
    return expandCadModelSpaceEntities(rawEntities, blocks).warnings;
  }
  return (Array.isArray(rawEntities) ? rawEntities : [])
    .filter((entity) => entity?.type === "INSERT")
    .filter((entity) => !shouldSkipCadEntity(entity))
    .map(createUnresolvedInsertWarning);
}

export function extractCadDraftGeometryFromEntities(rawEntities = [], scaleToMeters, options = {}) {
  const entities = [];
  let bounds = null;
  const blocks = options?.blocks || options?.document?.blocks || null;
  const expanded = expandCadModelSpaceEntities(rawEntities, blocks);

  if (!Number.isFinite(scaleToMeters) || scaleToMeters <= 0) {
    return {
      entities,
      bounds,
      warnings: expanded.warnings,
    };
  }

  expanded.entities.forEach((rawEntity, index) => {
    const normalized = createNormalizedGeometryEntity(rawEntity, scaleToMeters);
    if (!normalized) {
      return;
    }
    const sourceEntityId = normalizeEntityId(rawEntity, index);
    const entityPayload = {
      ...normalized.entity,
      sourceEntityId,
      ...createSourceMetadata(rawEntity),
    };
    bounds = getEntityBoundsPoints(entityPayload).reduce(accumulateBounds, bounds);
    entities.push({
      id: sourceEntityId,
      layerName: normalized.layerName,
      aciColor: normalized.aciColor,
      colorHex: normalized.colorHex,
      entities: [entityPayload],
    });
  });

  return {
    entities,
    bounds,
    warnings: expanded.warnings,
  };
}
