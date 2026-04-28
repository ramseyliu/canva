const DB_NAME = "canvaspace-db";
const DB_VERSION = 2;
const PLAN_STORE_NAME = "plans";
const WORKSPACE_STORE_NAME = "workspace";
const CURRENT_WORKSPACE_KEY = "current";
const WORKSPACE_SCHEMA_VERSION = 2;
const LEGACY_AUTOSAVE_KEY = "canvaspace:autosave:v1";
export const PLAN_LIST_LIMIT = 10;
const ROOM_PROJECT_FILE_KIND = "canvaspace-room-project";
const ROOM_PROJECT_FILE_VERSION = 3;
export const SCENE_CONTRACT_KIND = "canvaspace-scene";
export const SCENE_CONTRACT_VERSION = 2;
export const SCENE_RUNTIME_UNITS = "m";
export const CURRENT_PROJECT_SCHEMA_VERSION = "1.2";
const SUPPORTED_PROJECT_VERSIONS = new Set([CURRENT_PROJECT_SCHEMA_VERSION]);
const DEFAULT_ROOM_HEIGHT = 3;
const CEILING_ROOM_TYPES = new Set(["flat", "multi-level", "coffered"]);
const FLOOR_ZONE_SOURCES = new Set(["manual", "cad"]);
const SUPPORTED_SCENE_UNITS = new Map([
  ["m", "m"],
  ["meter", "m"],
  ["meters", "m"],
  ["metre", "m"],
  ["metres", "m"],
  ["cm", "cm"],
  ["centimeter", "cm"],
  ["centimeters", "cm"],
  ["centimetre", "cm"],
  ["centimetres", "cm"],
  ["mm", "mm"],
  ["millimeter", "mm"],
  ["millimeters", "mm"],
  ["millimetre", "mm"],
  ["millimetres", "mm"],
]);

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return Number.isFinite(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function createInvalidPlanError(code = "INVALID_PLAN_SNAPSHOT") {
  const error = new Error(code);
  error.code = code;
  return error;
}

function sanitizeNonEmptyString(value) {
  return isNonEmptyString(value) ? value : null;
}

function sanitizeHexColor(value) {
  if (typeof value !== "string") return null;
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value : null;
}

function sanitizeFiniteNumber(value, { min = -Infinity, max = Infinity } = {}) {
  return isFiniteNumber(value) && value >= min && value <= max ? value : null;
}

function sanitizeFurnitureToken(value) {
  if (!isNonEmptyString(value)) return null;
  return /^[a-z][a-z0-9-]*$/.test(value) ? value : null;
}

function sanitizePositiveHeight(value, fallback = DEFAULT_ROOM_HEIGHT) {
  return isFiniteNumber(value) && value > 0 ? value : fallback;
}

function sanitizePoint2(point) {
  if (!isRecord(point)) return null;
  const x = sanitizeFiniteNumber(point.x);
  const y = sanitizeFiniteNumber(point.y);
  if (x === null || y === null) return null;
  return { x, y };
}

function clonePayload(payload) {
  return structuredClone(payload);
}

function isLegacyProjectVersion(version) {
  if (version == null) return true;
  if (version === CURRENT_PROJECT_SCHEMA_VERSION) return false;
  const match = String(version).trim().match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2] ?? 0);
  return major < 1 || (major === 1 && minor < 2);
}

function hasLegacyPosition3(position) {
  return isRecord(position)
    && Number.isFinite(position.x)
    && Number.isFinite(position.y)
    && Number.isFinite(position.z);
}

function migrateLegacyFurniture(item, forceLegacy = false) {
  if (!isRecord(item)) return item;
  const usesLegacyPosition = hasLegacyPosition3(item.position)
    && (forceLegacy || !Number.isFinite(item.baseHeight));
  if (!usesLegacyPosition) return item;
  return {
    ...item,
    position: {
      x: item.position.x,
      y: item.position.z,
    },
    baseHeight: Number.isFinite(item.position.y) ? item.position.y : 0,
  };
}

function migrateLegacyLight(light, forceLegacy = false) {
  if (!isRecord(light)) return light;
  const usesLegacyPosition = hasLegacyPosition3(light.position)
    && (forceLegacy || !Number.isFinite(light.height));
  if (!usesLegacyPosition) return light;
  return {
    ...light,
    position: {
      x: light.position.x,
      y: light.position.z,
    },
    height: Number.isFinite(light.position.y) ? light.position.y : 0,
  };
}

function migrateLegacyCamera(camera) {
  if (!isRecord(camera)) return null;
  if (Number.isFinite(camera.alpha)
    && Number.isFinite(camera.beta)
    && Number.isFinite(camera.radius)
    && isRecord(camera.target)
    && Number.isFinite(camera.target.height)) {
    return camera;
  }
  if (!hasLegacyPosition3(camera.position) || !hasLegacyPosition3(camera.target)) {
    return null;
  }

  const target = {
    x: camera.target.x,
    y: camera.target.z,
    height: camera.target.y,
  };
  const dx = camera.position.x - camera.target.x;
  const dy = camera.position.y - camera.target.y;
  const dz = camera.position.z - camera.target.z;
  const radius = Math.hypot(dx, dy, dz);
  if (!(radius > 0)) {
    return {
      alpha: -Math.PI / 2,
      beta: 1.05,
      radius: 14,
      target,
    };
  }
  return {
    alpha: Math.atan2(dz, dx),
    beta: Math.acos(Math.min(Math.max(dy / radius, -1), 1)),
    radius,
    target,
  };
}

function createDefaultCamera3D() {
  return {
    alpha: -Math.PI / 2,
    beta: 1.05,
    radius: 14,
    target: { x: 0, y: 0, height: 0 },
  };
}

export function migrateLegacyProjectCoordinates(project) {
  if (!isRecord(project)) return project;
  const migrated = clonePayload(project);
  const forceLegacy = isLegacyProjectVersion(migrated.version);
  let changed = forceLegacy;

  if (Array.isArray(migrated.furniture)) {
    migrated.furniture = migrated.furniture.map((item) => {
      const nextItem = migrateLegacyFurniture(item, forceLegacy);
      if (nextItem !== item) changed = true;
      return nextItem;
    });
  }
  if (Array.isArray(migrated.lights)) {
    migrated.lights = migrated.lights.map((light) => {
      const nextLight = migrateLegacyLight(light, forceLegacy);
      if (nextLight !== light) changed = true;
      return nextLight;
    });
  }

  const migratedCamera3D = migrateLegacyCamera(migrated.camera3D) || migrateLegacyCamera(migrated.camera);
  if (migratedCamera3D) {
    migrated.camera3D = migratedCamera3D;
    delete migrated.camera;
    changed = true;
  } else if (forceLegacy && !isRecord(migrated.camera3D)) {
    migrated.camera3D = createDefaultCamera3D();
    delete migrated.camera;
    changed = true;
  }

  if (forceLegacy || changed) {
    migrated.version = CURRENT_PROJECT_SCHEMA_VERSION;
    migrated.materials ||= {};
    migrated.floorplan ||= { walls: [], beams: [], openings: [], rooms: [] };
    migrated.floorplan.walls ||= [];
    migrated.floorplan.beams ||= [];
    migrated.floorplan.openings ||= [];
    migrated.floorplan.rooms ||= [];
    migrated.furniture ||= [];
    migrated.lights ||= [];
  }
  return migrated;
}

function sanitizeWall(wall) {
  if (!isRecord(wall)) return null;
  const id = sanitizeNonEmptyString(wall.id);
  const start = sanitizePoint2(wall.start);
  const end = sanitizePoint2(wall.end);
  const thickness = sanitizeFiniteNumber(wall.thickness, { min: 0.001 });
  if (!id || !start || !end || thickness === null) return null;
  const sanitized = { ...wall, id, start, end, thickness };
  if ("height" in wall) {
    const height = sanitizeFiniteNumber(wall.height, { min: 0.001 });
    if (height === null) return null;
    sanitized.height = height;
  }
  return sanitized;
}

function sanitizeBeam(beam) {
  if (!isRecord(beam)) return null;
  const id = sanitizeNonEmptyString(beam.id);
  const start = sanitizePoint2(beam.start);
  const end = sanitizePoint2(beam.end);
  const width = sanitizeFiniteNumber(beam.width ?? beam.thickness, { min: 0.001 });
  const height = sanitizeFiniteNumber(beam.height, { min: 0.001 });
  if (!id || !start || !end || width === null || height === null) return null;
  const sanitized = { ...beam, id, start, end, width, height };
  delete sanitized.thickness;
  if ("baseHeight" in beam) {
    const baseHeight = sanitizeFiniteNumber(beam.baseHeight, { min: 0 });
    if (baseHeight === null) return null;
    sanitized.baseHeight = baseHeight;
  }
  return sanitized;
}

function sanitizeOpening(opening) {
  if (!isRecord(opening)) return null;
  const id = sanitizeNonEmptyString(opening.id);
  const wallId = sanitizeNonEmptyString(opening.wallId);
  const position = sanitizeFiniteNumber(opening.position, { min: 0 });
  const width = sanitizeFiniteNumber(opening.width, { min: 0.001 });
  const height = sanitizeFiniteNumber(opening.height, { min: 0.001 });
  const baseHeight = sanitizeFiniteNumber(opening.baseHeight, { min: 0 });
  if (!id || !wallId || position === null || width === null || height === null || baseHeight === null) {
    return null;
  }
  const sanitized = {
    id,
    wallId,
    position,
    width,
    height,
    baseHeight,
  };
  const sourceColorHex = sanitizeHexColor(opening.sourceColorHex);
  if (sourceColorHex) sanitized.sourceColorHex = sourceColorHex;
  if (Number.isFinite(opening.sourceAciColor)) sanitized.sourceAciColor = opening.sourceAciColor;
  const importId = sanitizeNonEmptyString(opening.importId);
  if (importId) sanitized.importId = importId;
  const sourceCadId = sanitizeNonEmptyString(opening.sourceCadId);
  if (sourceCadId) sanitized.sourceCadId = sourceCadId;
  if (opening.importMode === "geometry-only") {
    sanitized.importMode = "geometry-only";
  }
  return sanitized;
}

export function normalizeProjectSchemaVersion(version) {
  if (version == null) return null;
  return SUPPORTED_PROJECT_VERSIONS.has(version) ? version : null;
}

export function normalizeSceneUnit(unit, fallback = SCENE_RUNTIME_UNITS) {
  if (!isNonEmptyString(unit)) return fallback;
  return SUPPORTED_SCENE_UNITS.get(unit.trim().toLowerCase()) || fallback;
}

export function getSceneUnitScaleToRuntime(unit) {
  const normalizedUnit = normalizeSceneUnit(unit);
  if (normalizedUnit === "cm") return 0.01;
  if (normalizedUnit === "mm") return 0.001;
  return 1;
}

function createSceneUnitNormalization(unit) {
  const source = normalizeSceneUnit(unit);
  return {
    source,
    runtime: SCENE_RUNTIME_UNITS,
    scaleToRuntime: getSceneUnitScaleToRuntime(source),
  };
}

function sanitizeFileNamePart(value, fallback = "方案") {
  if (!isNonEmptyString(value)) return fallback;
  const sanitized = value
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  return sanitized || fallback;
}

function sanitizePersistedRoom(room) {
  if (!isRecord(room)) return null;
  const id = sanitizeNonEmptyString(room.id);
  const name = sanitizeNonEmptyString(room.name);
  if (!id || !name) return null;
  const sanitized = { id, name };
  sanitized.structuralHeight = sanitizePositiveHeight(room.structuralHeight);
  sanitized.finishedHeight = sanitizePositiveHeight(room.finishedHeight, sanitized.structuralHeight);
  if (room.floorMaterialId != null) {
    const floorMaterialId = sanitizeNonEmptyString(room.floorMaterialId);
    if (!floorMaterialId) return null;
    sanitized.floorMaterialId = floorMaterialId;
  } else {
    delete sanitized.floorMaterialId;
  }
  return sanitized;
}

function serializePersistedRoom(room) {
  const sanitized = sanitizePersistedRoom(room);
  if (!sanitized) return null;
  return sanitized;
}

function sanitizeFloorZone(floorZone, roomIds = new Set()) {
  if (!isRecord(floorZone)) return null;
  const id = sanitizeNonEmptyString(floorZone.id);
  const name = typeof floorZone.name === "string" ? floorZone.name : null;
  const source = sanitizeNonEmptyString(floorZone.source);
  if (!id || name === null || !source || !FLOOR_ZONE_SOURCES.has(source) || !Array.isArray(floorZone.polygon)) {
    return null;
  }
  const polygon = floorZone.polygon.map((point) => sanitizePoint2(point));
  if (polygon.some((point) => !point) || polygon.length < 3) return null;

  let roomId = null;
  if (floorZone.roomId != null) {
    if (typeof floorZone.roomId !== "string") return null;
    const sanitizedRoomId = floorZone.roomId.trim();
    roomId = roomIds.has(sanitizedRoomId) ? sanitizedRoomId : null;
  }

  let floorMaterialId = null;
  if (floorZone.floorMaterialId != null) {
    if (typeof floorZone.floorMaterialId !== "string") return null;
    floorMaterialId = floorZone.floorMaterialId.trim() || null;
  }

  return {
    id,
    roomId,
    polygon,
    floorMaterialId,
    name,
    source,
  };
}

function sanitizeCeilingRoom(ceilingRoom) {
  if (!isRecord(ceilingRoom)) return null;
  const type = sanitizeNonEmptyString(ceilingRoom.type);
  if (!type || !CEILING_ROOM_TYPES.has(type)) return null;
  return {
    ...ceilingRoom,
    type,
  };
}

function sanitizeCeilingShape(ceiling) {
  if (ceiling == null) return { rooms: {} };
  if (!isRecord(ceiling)) return null;
  if (ceiling.rooms == null) return { ...ceiling, rooms: {} };
  if (!isRecord(ceiling.rooms)) return null;

  const rooms = {};
  for (const [roomId, ceilingRoom] of Object.entries(ceiling.rooms)) {
    const sanitizedRoomId = sanitizeNonEmptyString(roomId);
    const sanitizedRoom = sanitizeCeilingRoom(ceilingRoom);
    if (!sanitizedRoomId || !sanitizedRoom) return null;
    rooms[sanitizedRoomId] = sanitizedRoom;
  }
  return {
    ...ceiling,
    rooms,
  };
}

function sanitizeFurniture(item) {
  if (!isRecord(item)) return null;
  const id = sanitizeNonEmptyString(item.id);
  const name = sanitizeNonEmptyString(item.name);
  if (!id || !name || !isRecord(item.position) || !isRecord(item.dimensions)) return null;
  const positionX = sanitizeFiniteNumber(item.position.x);
  const positionY = sanitizeFiniteNumber(item.position.y);
  const baseHeight = sanitizeFiniteNumber(item.baseHeight, { min: 0 }) ?? 0;
  const width = sanitizeFiniteNumber(item.dimensions.width, { min: 0.001 });
  const depth = sanitizeFiniteNumber(item.dimensions.depth, { min: 0.001 });
  const height = sanitizeFiniteNumber(item.dimensions.height, { min: 0.001 });
  if (positionX === null || positionY === null || width === null || depth === null || height === null) return null;
  const sanitized = {
    id,
    name,
    position: {
      x: positionX,
      y: positionY,
    },
    baseHeight,
    dimensions: {
      width,
      depth,
      height,
    },
    rotation: sanitizeFiniteNumber(item.rotation) ?? 0,
    scale: sanitizeFiniteNumber(item.scale, { min: 0.001 }) ?? 1,
  };
  if ("modelId" in item) {
    const modelId = sanitizeFurnitureToken(item.modelId);
    if (modelId) sanitized.modelId = modelId;
  }
  if ("category" in item) {
    const category = sanitizeFurnitureToken(item.category);
    if (category) sanitized.category = category;
  }
  if ("shape" in item) {
    const shape = sanitizeFurnitureToken(item.shape);
    if (shape) sanitized.shape = shape;
  }
  if ("color" in item) {
    const color = sanitizeHexColor(item.color);
    if (color) sanitized.color = color;
  }
  return sanitized;
}

function sanitizeLight(light) {
  if (!isRecord(light)) return null;
  const id = sanitizeNonEmptyString(light.id);
  const type = sanitizeNonEmptyString(light.type);
  const color = sanitizeNonEmptyString(light.color);
  const position = sanitizePoint2(light.position);
  const height = sanitizeFiniteNumber(light.height, { min: 0 });
  const intensity = sanitizeFiniteNumber(light.intensity, { min: 0 });
  const range = sanitizeFiniteNumber(light.range, { min: 0.001 });
  const angle = sanitizeFiniteNumber(light.angle, { min: 0.001 });
  if (!id || !type || !color || !position || height === null || intensity === null || range === null || angle === null) {
    return null;
  }
  const sanitized = {
    ...light,
    id,
    type,
    color,
    position,
    height,
    intensity,
    range,
    angle,
  };
  if (light.direction && isRecord(light.direction)) {
    const direction = {
      x: sanitizeFiniteNumber(light.direction.x) ?? 0,
      height: sanitizeFiniteNumber(light.direction.height) ?? -1,
      y: sanitizeFiniteNumber(light.direction.y) ?? 0,
    };
    sanitized.direction = direction;
  }
  return sanitized;
}

function sanitizeMaterialBlob(material) {
  if (!isRecord(material)) return null;
  const presetId = sanitizeNonEmptyString(material.presetId);
  const albedoColor = sanitizeHexColor(material.albedoColor);
  const roughness = sanitizeFiniteNumber(material.roughness, { min: 0, max: 1 });
  const metallic = sanitizeFiniteNumber(material.metallic, { min: 0, max: 1 });
  if (!presetId || !albedoColor || roughness === null || metallic === null) {
    return null;
  }
  const sanitized = {
    presetId,
    albedoColor,
    roughness,
    metallic,
  };
  if ("color" in material) {
    const color = sanitizeHexColor(material.color);
    if (!color) return null;
    sanitized.color = color;
  }
  return sanitized;
}

function sanitizeMaterials(materials) {
  if (!isRecord(materials)) return null;
  const sanitizedEntries = [];
  for (const [key, value] of Object.entries(materials)) {
    const sanitizedKey = sanitizeNonEmptyString(key);
    const sanitizedValue = sanitizeMaterialBlob(value);
    if (!sanitizedKey || !sanitizedValue) {
      return null;
    }
    sanitizedEntries.push([sanitizedKey, sanitizedValue]);
  }
  return Object.fromEntries(sanitizedEntries);
}

function sanitizeCamera(camera) {
  if (!isRecord(camera)) return null;
  const alpha = sanitizeFiniteNumber(camera.alpha);
  const beta = sanitizeFiniteNumber(camera.beta, { min: 0.001 });
  const radius = sanitizeFiniteNumber(camera.radius, { min: 0.001 });
  const target = sanitizeCameraTarget(camera.target);
  if (alpha === null || beta === null || radius === null || !target) return null;
  return {
    alpha,
    beta,
    radius,
    target,
  };
}

function sanitizeCameraTarget(target) {
  if (!isRecord(target)) return null;
  const x = sanitizeFiniteNumber(target.x);
  const y = sanitizeFiniteNumber(target.y);
  const height = sanitizeFiniteNumber(target.height);
  if (x === null || y === null || height === null) return null;
  return { x, y, height };
}

function sanitizeMemberArray(items, sanitizeItem, { rejectOnInvalid = true } = {}) {
  if (!Array.isArray(items)) return null;
  const sanitized = [];
  for (const item of items) {
    const next = sanitizeItem(item);
    if (!next) {
      if (rejectOnInvalid) return null;
      continue;
    }
    sanitized.push(next);
  }
  return sanitized;
}

export function sanitizePersistedProject(project) {
  const migratedProject = migrateLegacyProjectCoordinates(project);
  if (!isRecord(migratedProject) || !isRecord(migratedProject.metadata) || !isRecord(migratedProject.floorplan)) {
    return null;
  }

  const version = normalizeProjectSchemaVersion(migratedProject.version);
  const metadata = {
    id: sanitizeNonEmptyString(migratedProject.metadata.id),
    name: sanitizeNonEmptyString(migratedProject.metadata.name),
    createdAt: sanitizeFiniteNumber(migratedProject.metadata.createdAt),
    updatedAt: sanitizeFiniteNumber(migratedProject.metadata.updatedAt),
    units: normalizeSceneUnit(migratedProject.metadata.units),
  };
  if (!version || !metadata.id || !metadata.name || metadata.createdAt === null || metadata.updatedAt === null) {
    return null;
  }

  const walls = sanitizeMemberArray(migratedProject.floorplan.walls, sanitizeWall);
  const beams = sanitizeMemberArray(migratedProject.floorplan.beams ?? [], sanitizeBeam);
  const openings = sanitizeMemberArray(migratedProject.floorplan.openings, sanitizeOpening);
  const rooms = sanitizeMemberArray(migratedProject.floorplan.rooms, sanitizePersistedRoom, { rejectOnInvalid: false });
  const roomIds = new Set((rooms || []).map((room) => room.id));
  const floorZones = sanitizeMemberArray(
    migratedProject.floorplan.floorZones ?? [],
    (floorZone) => sanitizeFloorZone(floorZone, roomIds),
  );
  const ceiling = sanitizeCeilingShape(migratedProject.floorplan.ceiling);
  const furniture = sanitizeMemberArray(migratedProject.furniture, sanitizeFurniture);
  const lights = sanitizeMemberArray(migratedProject.lights, sanitizeLight);
  const camera3D = sanitizeCamera(migratedProject.camera3D);
  if (!walls || !beams || !openings || !rooms || !floorZones || !ceiling || !furniture || !lights || !camera3D) {
    return null;
  }

  const materials = sanitizeMaterials(migratedProject.materials);
  if (materials === null) {
    return null;
  }

  return {
    version,
    metadata,
    floorplan: {
      walls,
      beams,
      openings,
      rooms,
      floorZones,
      ceiling,
    },
    materials,
    furniture,
    lights,
    camera3D,
  };
}

function scalePoint2(point, scale) {
  return {
    ...point,
    x: point.x * scale,
    y: point.y * scale,
  };
}

function scalePersistedWall(wall, scale) {
  const scaled = {
    ...wall,
    start: scalePoint2(wall.start, scale),
    end: scalePoint2(wall.end, scale),
    thickness: wall.thickness * scale,
  };
  if (Number.isFinite(wall.height)) {
    scaled.height = wall.height * scale;
  }
  return scaled;
}

function scalePersistedBeam(beam, scale) {
  const scaled = {
    ...beam,
    start: scalePoint2(beam.start, scale),
    end: scalePoint2(beam.end, scale),
    width: beam.width * scale,
    height: beam.height * scale,
  };
  if (Number.isFinite(beam.baseHeight)) {
    scaled.baseHeight = beam.baseHeight * scale;
  }
  return scaled;
}

function scalePersistedOpening(opening, scale) {
  return {
    ...opening,
    width: opening.width * scale,
    height: opening.height * scale,
    baseHeight: opening.baseHeight * scale,
  };
}

function scalePersistedRoom(room, scale) {
  return {
    ...room,
    structuralHeight: room.structuralHeight * scale,
    finishedHeight: room.finishedHeight * scale,
  };
}

function scalePersistedFloorZone(floorZone, scale) {
  return {
    ...floorZone,
    polygon: floorZone.polygon.map((point) => scalePoint2(point, scale)),
  };
}

function scalePersistedFurniture(item, scale) {
  return {
    ...item,
    position: {
      x: item.position.x * scale,
      y: item.position.y * scale,
    },
    baseHeight: item.baseHeight * scale,
    dimensions: {
      ...item.dimensions,
      width: item.dimensions.width * scale,
      depth: item.dimensions.depth * scale,
      height: item.dimensions.height * scale,
    },
  };
}

function scalePersistedLight(light, scale) {
  return {
    ...light,
    position: scalePoint2(light.position, scale),
    height: light.height * scale,
    range: light.range * scale,
  };
}

function scalePersistedCamera(camera, scale) {
  return {
    ...camera,
    radius: camera.radius * scale,
    target: {
      x: camera.target.x * scale,
      y: camera.target.y * scale,
      height: camera.target.height * scale,
    },
  };
}

function normalizePersistedProjectToRuntimeUnits(project, unitNormalization) {
  const scale = unitNormalization?.scaleToRuntime ?? 1;
  if (scale === 1) {
    return {
      ...project,
      metadata: {
        ...project.metadata,
        units: SCENE_RUNTIME_UNITS,
      },
    };
  }
  return {
    ...project,
    metadata: {
      ...project.metadata,
      units: SCENE_RUNTIME_UNITS,
    },
    floorplan: {
      ...project.floorplan,
      walls: project.floorplan.walls.map((wall) => scalePersistedWall(wall, scale)),
      beams: project.floorplan.beams.map((beam) => scalePersistedBeam(beam, scale)),
      openings: project.floorplan.openings.map((opening) => scalePersistedOpening(opening, scale)),
      rooms: project.floorplan.rooms.map((room) => scalePersistedRoom(room, scale)),
      floorZones: project.floorplan.floorZones.map((floorZone) => scalePersistedFloorZone(floorZone, scale)),
    },
    furniture: project.furniture.map((item) => scalePersistedFurniture(item, scale)),
    lights: project.lights.map((light) => scalePersistedLight(light, scale)),
    camera3D: scalePersistedCamera(project.camera3D, scale),
  };
}

function isSceneContractEnvelope(payload) {
  return isRecord(payload) && payload.kind === SCENE_CONTRACT_KIND;
}

export function createSceneContractEnvelope(project) {
  const sanitizedProject = sanitizePersistedProject(project);
  if (!sanitizedProject) {
    return null;
  }
  const unitNormalization = createSceneUnitNormalization(SCENE_RUNTIME_UNITS);
  return {
    kind: SCENE_CONTRACT_KIND,
    version: SCENE_CONTRACT_VERSION,
    schemaVersion: sanitizedProject.version,
    unitNormalization,
    project: {
      ...sanitizedProject,
      metadata: {
        ...sanitizedProject.metadata,
        units: unitNormalization.source,
      },
    },
  };
}

export function parseSceneContractEnvelope(payload) {
  if (isSceneContractEnvelope(payload)) {
    if (payload.version !== SCENE_CONTRACT_VERSION) {
      return null;
    }
    const sanitizedProject = sanitizePersistedProject(payload.project);
    if (!sanitizedProject) {
      return null;
    }
    const unitNormalization = createSceneUnitNormalization(
      payload.unitNormalization?.source ?? sanitizedProject.metadata.units,
    );
    const normalizedProject = normalizePersistedProjectToRuntimeUnits(sanitizedProject, unitNormalization);
    return {
      kind: SCENE_CONTRACT_KIND,
      version: SCENE_CONTRACT_VERSION,
      schemaVersion: normalizeProjectSchemaVersion(payload.schemaVersion) || normalizedProject.version,
      unitNormalization,
      project: normalizedProject,
    };
  }
  const sanitizedProject = sanitizePersistedProject(payload);
  if (!sanitizedProject) {
    return null;
  }
  const unitNormalization = createSceneUnitNormalization(sanitizedProject.metadata.units);
  const normalizedProject = normalizePersistedProjectToRuntimeUnits(sanitizedProject, unitNormalization);
  return {
    kind: SCENE_CONTRACT_KIND,
    version: SCENE_CONTRACT_VERSION,
    schemaVersion: normalizedProject.version,
    unitNormalization,
    project: normalizedProject,
  };
}

export function serializeProjectForPersistence(project) {
  const persisted = structuredClone(project);
  delete persisted.selection;
  delete persisted.view2d;
  persisted.floorplan ||= {};
  persisted.floorplan.rooms = sanitizeMemberArray(
    persisted.floorplan.rooms ?? [],
    serializePersistedRoom,
    { rejectOnInvalid: false },
  ) || [];
  if (Array.isArray(persisted.furniture)) {
    const furniture = sanitizeMemberArray(persisted.furniture, sanitizeFurniture);
    if (furniture) persisted.furniture = furniture;
  }
  return persisted;
}

export function isValidPersistedProject(project) {
  return Boolean(sanitizePersistedProject(project));
}

export function exportProjectFilePayload(project) {
  const scene = createSceneContractEnvelope(serializeProjectForPersistence(project));
  if (!scene) {
    throw createInvalidPlanError("INVALID_PROJECT_FILE");
  }
  return {
    kind: ROOM_PROJECT_FILE_KIND,
    version: ROOM_PROJECT_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    scene,
  };
}

export function parseProjectFilePayload(text) {
  if (!isNonEmptyString(text)) {
    throw createInvalidPlanError("INVALID_PROJECT_FILE");
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw createInvalidPlanError("INVALID_PROJECT_FILE");
  }

  if (isRecord(parsed) && ("kind" in parsed || "scene" in parsed || "project" in parsed || "exportedAt" in parsed)) {
    if (parsed.kind !== ROOM_PROJECT_FILE_KIND) {
      throw createInvalidPlanError("INVALID_PROJECT_FILE");
    }
    if (parsed.version === ROOM_PROJECT_FILE_VERSION) {
      const scene = parseSceneContractEnvelope(parsed.scene ?? parsed.project);
      if (!scene) {
        throw createInvalidPlanError("INVALID_PROJECT_FILE");
      }
      return scene.project;
    }
    if (parsed.version === 1 || parsed.version === 2) {
      const scene = parseSceneContractEnvelope(parsed.scene ?? parsed.project);
      if (!scene) {
        throw createInvalidPlanError("INVALID_PROJECT_FILE");
      }
      return scene.project;
    }
    throw createInvalidPlanError("INVALID_PROJECT_FILE");
  }

  const scene = parseSceneContractEnvelope(parsed);
  if (!scene) {
    throw createInvalidPlanError("INVALID_PROJECT_FILE");
  }
  return scene.project;
}

export function getProjectFileName(project, extension = ".room.json") {
  const persistedProject = serializeProjectForPersistence(project);
  const sanitizedProject = sanitizePersistedProject(persistedProject);
  if (!sanitizedProject) {
    throw createInvalidPlanError("INVALID_PROJECT_FILE");
  }
  return `${sanitizeFileNamePart(sanitizedProject.metadata.name)}${extension}`;
}

function toPlanListEntry(row) {
  if (!isRecord(row)) return null;
  if (!isNonEmptyString(row.id) || !isNonEmptyString(row.name) || !isFiniteNumber(row.updatedAt)) {
    return null;
  }
  return {
    id: row.id,
    name: row.name,
    updatedAt: row.updatedAt,
    thumbnail: typeof row.thumbnail === "string" ? row.thumbnail : "",
  };
}

function toLoadablePlanSnapshot(row) {
  const listEntry = toPlanListEntry(row);
  const scene = parseSceneContractEnvelope(row?.scene ?? row?.project);
  if (!listEntry || !scene) {
    return null;
  }
  return {
    ...listEntry,
    project: scene.project,
  };
}

function sanitizeWorkspaceSnapshot(row) {
  if (!isRecord(row)) return null;
  const schemaVersion = sanitizeFiniteNumber(row.schemaVersion, { min: 1 });
  const savedAt = sanitizeFiniteNumber(row.savedAt, { min: 0 });
  const source = sanitizeNonEmptyString(row.source);
  const scene = parseSceneContractEnvelope(row.scene ?? row.project);
  if (schemaVersion === null || savedAt === null || !source || !scene) {
    return null;
  }
  return {
    key: CURRENT_WORKSPACE_KEY,
    schemaVersion,
    savedAt,
    source,
    project: scene.project,
  };
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(PLAN_STORE_NAME)) {
        database.createObjectStore(PLAN_STORE_NAME, { keyPath: "id" });
      }
      if (!database.objectStoreNames.contains(WORKSPACE_STORE_NAME)) {
        database.createObjectStore(WORKSPACE_STORE_NAME, { keyPath: "key" });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

function getWorkspaceStore(database, mode = "readonly") {
  return database.transaction(WORKSPACE_STORE_NAME, mode).objectStore(WORKSPACE_STORE_NAME);
}

function buildWorkspaceSnapshot(project, {
  savedAt = Date.now(),
  source = "autosave",
} = {}) {
  const scene = createSceneContractEnvelope(serializeProjectForPersistence(project));
  if (!scene) {
    throw createInvalidPlanError("INVALID_WORKSPACE_SNAPSHOT");
  }
  return {
    key: CURRENT_WORKSPACE_KEY,
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    savedAt,
    source,
    scene,
  };
}

function getWorkspaceSnapshotRow(database) {
  return new Promise((resolve, reject) => {
    const request = getWorkspaceStore(database, "readonly").get(CURRENT_WORKSPACE_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

function putWorkspaceSnapshotRow(database, payload) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(WORKSPACE_STORE_NAME, "readwrite");
    const store = transaction.objectStore(WORKSPACE_STORE_NAME);
    store.put(payload);
    transaction.oncomplete = () => resolve(payload);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function deleteWorkspaceSnapshotRow(database) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(WORKSPACE_STORE_NAME, "readwrite");
    const store = transaction.objectStore(WORKSPACE_STORE_NAME);
    store.delete(CURRENT_WORKSPACE_KEY);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function migrateLegacyAutosave(database) {
  if (typeof window === "undefined" || !window.localStorage) {
    return { project: null, status: "missing" };
  }
  let raw = null;
  try {
    raw = window.localStorage.getItem(LEGACY_AUTOSAVE_KEY);
  } catch {
    return { project: null, status: "missing" };
  }
  if (!raw) {
    return { project: null, status: "missing" };
  }

  try {
    const parsed = JSON.parse(raw);
    const project = sanitizePersistedProject(parsed);
    if (!project) {
      window.localStorage.removeItem(LEGACY_AUTOSAVE_KEY);
      return { project: null, status: "invalid" };
    }
    const snapshot = buildWorkspaceSnapshot(project, {
      savedAt: Date.now(),
      source: "legacy-localstorage",
    });
    await putWorkspaceSnapshotRow(database, snapshot);
    window.localStorage.removeItem(LEGACY_AUTOSAVE_KEY);
    const restoredScene = parseSceneContractEnvelope(snapshot.scene);
    return {
      project: restoredScene?.project || null,
      status: "restored",
      savedAt: snapshot.savedAt,
      source: snapshot.source,
    };
  } catch {
    try {
      window.localStorage.removeItem(LEGACY_AUTOSAVE_KEY);
    } catch {
      // Best effort cleanup.
    }
    return { project: null, status: "invalid" };
  }
}

export async function saveWorkspaceSnapshot(project, options = {}) {
  if (typeof indexedDB === "undefined") {
    return null;
  }
  const database = await openDatabase();
  try {
    const snapshot = buildWorkspaceSnapshot(project, {
      savedAt: Date.now(),
      source: sanitizeNonEmptyString(options.source) || "autosave",
    });
    return await putWorkspaceSnapshotRow(database, snapshot);
  } finally {
    database.close();
  }
}

export async function clearWorkspaceSnapshot() {
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.removeItem(LEGACY_AUTOSAVE_KEY);
    } catch {
      // Best effort cleanup.
    }
  }
  if (typeof indexedDB === "undefined") {
    return false;
  }
  const database = await openDatabase();
  try {
    await deleteWorkspaceSnapshotRow(database);
    return true;
  } finally {
    database.close();
  }
}

export async function loadWorkspaceSnapshot() {
  if (typeof indexedDB === "undefined") {
    return { project: null, status: "unavailable" };
  }

  let database = null;
  try {
    database = await openDatabase();
  } catch {
    return { project: null, status: "unavailable" };
  }

  try {
    const row = await getWorkspaceSnapshotRow(database);
    if (row) {
      const snapshot = sanitizeWorkspaceSnapshot(row);
      if (snapshot) {
        return {
          project: snapshot.project,
          status: "restored",
          savedAt: snapshot.savedAt,
          source: snapshot.source,
        };
      }
      await deleteWorkspaceSnapshotRow(database);
      const legacyRecovery = await migrateLegacyAutosave(database);
      return legacyRecovery.project ? legacyRecovery : { project: null, status: "invalid" };
    }
    return migrateLegacyAutosave(database);
  } catch {
    return { project: null, status: "unavailable" };
  } finally {
    database.close();
  }
}

function generatePlanId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `plan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function ensureProjectId(project, persistedProject) {
  const existingId = persistedProject?.metadata?.id || project?.metadata?.id;
  if (existingId) return existingId;

  const generatedId = generatePlanId();
  if (project) {
    project.metadata ||= {};
    project.metadata.id = generatedId;
  }
  if (persistedProject) {
    persistedProject.metadata ||= {};
    persistedProject.metadata.id = generatedId;
  }
  return generatedId;
}

function createPlanLimitError(limit = PLAN_LIST_LIMIT) {
  const error = new Error("PLAN_LIMIT_REACHED");
  error.code = "PLAN_LIMIT_REACHED";
  error.limit = limit;
  return error;
}

export async function savePlanSnapshot(project) {
  const persistedProject = serializeProjectForPersistence(project);
  const planId = ensureProjectId(project, persistedProject);
  const sanitizedProject = sanitizePersistedProject(persistedProject);
  const scene = createSceneContractEnvelope(persistedProject);
  if (!sanitizedProject || !scene) {
    throw createInvalidPlanError("INVALID_PLAN_PAYLOAD");
  }
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(PLAN_STORE_NAME, "readwrite");
    const store = transaction.objectStore(PLAN_STORE_NAME);
    const getAllRequest = store.getAll();
    let payload = null;
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      database.close();
      reject(error);
    };

    getAllRequest.onsuccess = () => {
      const rows = getAllRequest.result || [];
      rows.forEach((entry) => {
        if (!toPlanListEntry(entry) && isNonEmptyString(entry?.id)) {
          store.delete(entry.id);
        }
      });
      const isExistingPlan = rows.some((entry) => entry.id === planId);
      const visibleRows = rows.filter((entry) => Boolean(toPlanListEntry(entry)));
      if (!isExistingPlan && visibleRows.length >= PLAN_LIST_LIMIT) {
        fail(createPlanLimitError());
        transaction.abort();
        return;
      }
      payload = {
        id: planId,
        name: sanitizedProject.metadata.name,
        updatedAt: sanitizedProject.metadata.updatedAt,
        thumbnail: persistedProject.thumbnail || "",
        scene,
      };
      store.put(payload);
    };
    getAllRequest.onerror = () => fail(getAllRequest.error);
    transaction.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
    transaction.onerror = () => {
      fail(transaction.error);
    };
    transaction.onabort = () => {
      fail(transaction.error || createPlanLimitError());
    };
  });
}

export async function listPlanSnapshots() {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(PLAN_STORE_NAME, "readonly");
    const store = transaction.objectStore(PLAN_STORE_NAME);
    const request = store.getAll();
    request.onsuccess = () => {
      const results = [...(request.result || [])]
        .map((row) => toPlanListEntry(row))
        .filter(Boolean)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      database.close();
      resolve(results);
    };
    request.onerror = () => {
      database.close();
      reject(request.error);
    };
  });
}

export async function loadPlanSnapshot(id) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(PLAN_STORE_NAME, "readonly");
    const store = transaction.objectStore(PLAN_STORE_NAME);
    const request = store.get(id);
    request.onsuccess = () => {
      if (!request.result) {
        database.close();
        resolve(null);
        return;
      }
      const snapshot = toLoadablePlanSnapshot(request.result);
      if (!snapshot) {
        database.close();
        reject(createInvalidPlanError("INVALID_PLAN_SNAPSHOT"));
        return;
      }
      database.close();
      resolve(snapshot);
    };
    request.onerror = () => {
      database.close();
      reject(request.error);
    };
  });
}

export async function deletePlanSnapshot(id) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(PLAN_STORE_NAME, "readwrite");
    const store = transaction.objectStore(PLAN_STORE_NAME);
    store.delete(id);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error);
    };
  });
}
