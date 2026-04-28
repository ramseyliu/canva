import { createEmptyPlan } from "./sample.js";
import { cloneCadImportSession } from "./cad/importSession.js";
import { preserveRoomMetadata, detectRooms } from "./roomDetector.js";
import {
  SCENE_RUNTIME_UNITS,
  CURRENT_PROJECT_SCHEMA_VERSION,
  clearWorkspaceSnapshot,
  migrateLegacyProjectCoordinates,
  normalizeProjectSchemaVersion,
  normalizeSceneUnit,
  saveWorkspaceSnapshot,
} from "./storage.js";
import { deepClone, samePoint, uid } from "./utils.js";

const listeners = new Map();
let history = [];
let historyIndex = -1;
let redoHistory = [];
let autosaveTimer = null;
let autosaveGeneration = 0;
const SELECTION_KINDS = new Set(["wall", "opening", "furniture", "light", "room", "floorZone", "beam"]);
const DEFAULT_ROOM_HEIGHT = 3;
const DEFAULT_BEAM_WIDTH = 0.3;
const DEFAULT_BEAM_HEIGHT = 0.3;
const ACTION_METADATA = Object.freeze({
  LOAD_PROJECT: { dirty: true, detectsRooms: true },
  ADD_WALL: { dirty: true, detectsRooms: true },
  UPDATE_WALL: { dirty: true, detectsRooms: (action) => Boolean(action.changes?.start || action.changes?.end) },
  DELETE_WALL: { dirty: true, detectsRooms: true },
  ADD_BEAM: { dirty: true, detectsRooms: false },
  DELETE_BEAM: { dirty: true, detectsRooms: false },
  UPDATE_BEAM: { dirty: true, detectsRooms: false },
  ADD_OPENING: { dirty: true, detectsRooms: false },
  UPDATE_OPENING: { dirty: true, detectsRooms: false },
  DELETE_OPENING: { dirty: true, detectsRooms: false },
  SET_SELECTION: { dirty: false, detectsRooms: false },
  DELETE_SELECTION: { dirty: true, detectsRooms: (_action, project) => project.selection?.kind === "wall" },
  ADD_FLOOR_ZONE: { dirty: true, detectsRooms: false },
  UPDATE_FLOOR_ZONE: { dirty: true, detectsRooms: false },
  DELETE_FLOOR_ZONE: { dirty: true, detectsRooms: false },
  UPDATE_MATERIAL: { dirty: true, detectsRooms: false },
  UPDATE_ROOM_FLOOR_MATERIAL: { dirty: true, detectsRooms: false },
  APPLY_MATERIAL_TO_ALL: { dirty: true, detectsRooms: false },
  SET_LIGHT_PRESET: { dirty: true, detectsRooms: false },
  ADD_LIGHT: { dirty: true, detectsRooms: false },
  UPDATE_LIGHT: { dirty: true, detectsRooms: false },
  DELETE_LIGHT: { dirty: true, detectsRooms: false },
  ADD_FURNITURE: { dirty: true, detectsRooms: false },
  UPDATE_FURNITURE: { dirty: true, detectsRooms: false },
  DUPLICATE_FURNITURE: { dirty: true, detectsRooms: false },
  DELETE_FURNITURE: { dirty: true, detectsRooms: false },
  DELETE_BATCH: { dirty: true, detectsRooms: (action) => Boolean(action.wallIds?.length) },
  MOVE_FURNITURE: { dirty: true, detectsRooms: false },
  RENAME_ROOM: { dirty: true, detectsRooms: false },
  UPDATE_ROOM_STRUCTURAL_HEIGHT: { dirty: true, detectsRooms: false },
  MOVE_CONNECTED_WALL_ENDPOINT: { dirty: true, detectsRooms: true },
  SET_VIEW_2D: { dirty: false, detectsRooms: false },
  PAN_VIEW_2D: { dirty: false, detectsRooms: false },
});
const DEFAULT_ACTION_METADATA = Object.freeze({ dirty: true, detectsRooms: true });
const UNDO_REPLAY_TOPICS = [
  "project:changed",
  "floorplan:changed",
  "openings:changed",
  "furniture:changed",
  "materials:changed",
  "lights:preset",
  "lights:changed",
  "selection:changed",
  "view2d:changed",
  "history:changed",
];
function normalizeProjectVersion(version) {
  return normalizeProjectSchemaVersion(version) || CURRENT_PROJECT_SCHEMA_VERSION;
}

function normalizeOpening(opening) {
  if (!opening || typeof opening !== "object") return null;
  const id = typeof opening.id === "string" && opening.id.trim() ? opening.id : null;
  const wallId = typeof opening.wallId === "string" && opening.wallId.trim() ? opening.wallId : null;
  if (!id || !wallId) return null;
  const normalized = {
    id,
    wallId,
    position: Number.isFinite(opening.position) ? opening.position : 0.5,
    width: Number.isFinite(opening.width) && opening.width > 0 ? opening.width : 1.2,
    height: Number.isFinite(opening.height) && opening.height > 0 ? opening.height : 2.1,
    baseHeight: Number.isFinite(opening.baseHeight) && opening.baseHeight >= 0 ? opening.baseHeight : 0,
  };
  if (typeof opening.sourceColorHex === "string") normalized.sourceColorHex = opening.sourceColorHex;
  if (Number.isFinite(opening.sourceAciColor)) normalized.sourceAciColor = opening.sourceAciColor;
  if (typeof opening.importId === "string") normalized.importId = opening.importId;
  if (typeof opening.sourceCadId === "string") normalized.sourceCadId = opening.sourceCadId;
  if (opening.importMode === "geometry-only") normalized.importMode = "geometry-only";
  return normalized;
}

function getWallLength(wall) {
  if (!wall?.start || !wall?.end) return 0;
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  return Math.hypot(dx, dy);
}

function clampNumber(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

const OPENING_DRAG_POSITION_MIN = 0.05;
const OPENING_DRAG_POSITION_MAX = 0.95;

function pointInPolygon(point, polygon) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    const intersects = ((currentPoint.y > point.y) !== (previousPoint.y > point.y))
      && (point.x < ((previousPoint.x - currentPoint.x) * (point.y - currentPoint.y)) / ((previousPoint.y - currentPoint.y) || 1e-9) + currentPoint.x);
    if (intersects) inside = !inside;
  }
  return inside;
}

function normalizeOpeningForWalls(opening, walls = [], options = {}) {
  const normalized = normalizeOpening(opening);
  if (!normalized) return null;
  const wall = walls.find((entry) => entry.id === normalized.wallId);
  const wallLength = getWallLength(wall);
  if (!(wallLength > 0)) return null;
  const width = clampNumber(normalized.width, 0.05, wallLength);
  const halfRatio = (width / wallLength) / 2;
  const minPosition = options.fixedPositionClamp ? OPENING_DRAG_POSITION_MIN : halfRatio;
  const maxPosition = options.fixedPositionClamp ? OPENING_DRAG_POSITION_MAX : 1 - halfRatio;
  return {
    ...normalized,
    width,
    position: clampNumber(normalized.position, minPosition, maxPosition),
  };
}

function isFurnitureToken(value) {
  return typeof value === "string" && /^[a-z][a-z0-9-]*$/.test(value);
}

function isHexColor(value) {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

function normalizeFurniture(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const id = typeof item.id === "string" && item.id.trim() ? item.id : null;
  const name = typeof item.name === "string" && item.name.trim() ? item.name : null;
  if (!id || !name || !item.position || !item.dimensions) return null;
  const positionX = Number.isFinite(item.position.x) ? item.position.x : null;
  const positionY = Number.isFinite(item.position.y) ? item.position.y : null;
  const baseHeight = Number.isFinite(item.baseHeight) && item.baseHeight >= 0 ? item.baseHeight : 0;
  const width = Number.isFinite(item.dimensions.width) && item.dimensions.width > 0 ? item.dimensions.width : null;
  const depth = Number.isFinite(item.dimensions.depth) && item.dimensions.depth > 0 ? item.dimensions.depth : null;
  const height = Number.isFinite(item.dimensions.height) && item.dimensions.height > 0 ? item.dimensions.height : null;
  if (positionX === null || positionY === null || width === null || depth === null || height === null) return null;
  const normalized = {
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
    rotation: Number.isFinite(item.rotation) ? item.rotation : 0,
    scale: Number.isFinite(item.scale) && item.scale > 0 ? item.scale : 1,
  };
  if (isFurnitureToken(item.modelId)) normalized.modelId = item.modelId;
  if (isFurnitureToken(item.category)) normalized.category = item.category;
  if (isFurnitureToken(item.shape)) normalized.shape = item.shape;
  if (isHexColor(item.color)) normalized.color = item.color;
  return normalized;
}

function normalizeLight(light) {
  if (!light || typeof light !== "object" || Array.isArray(light)) return null;
  const id = typeof light.id === "string" && light.id.trim() ? light.id : null;
  const type = typeof light.type === "string" && light.type.trim() ? light.type : null;
  const color = isHexColor(light.color) ? light.color : null;
  const positionX = Number.isFinite(light.position?.x) ? light.position.x : null;
  const positionY = Number.isFinite(light.position?.y) ? light.position.y : null;
  const height = Number.isFinite(light.height) && light.height >= 0 ? light.height : null;
  const intensity = Number.isFinite(light.intensity) && light.intensity >= 0 ? light.intensity : null;
  const range = Number.isFinite(light.range) && light.range > 0 ? light.range : null;
  const angle = Number.isFinite(light.angle) && light.angle > 0 ? light.angle : 45;
  if (!id || !type || !color || positionX === null || positionY === null || height === null || intensity === null || range === null) {
    return null;
  }
  const normalized = {
    ...light,
    id,
    type,
    position: { x: positionX, y: positionY },
    height,
    color,
    intensity,
    range,
    angle,
  };
  if (light.direction && typeof light.direction === "object") {
    normalized.direction = {
      x: Number.isFinite(light.direction.x) ? light.direction.x : 0,
      y: Number.isFinite(light.direction.y) ? light.direction.y : 0,
      height: Number.isFinite(light.direction.height) ? light.direction.height : -1,
    };
  }
  return normalized;
}

function normalizeCamera3D(camera3D) {
  if (!camera3D || typeof camera3D !== "object" || Array.isArray(camera3D)) return null;
  const alpha = Number.isFinite(camera3D.alpha) ? camera3D.alpha : -Math.PI / 2;
  const beta = Number.isFinite(camera3D.beta) && camera3D.beta > 0 ? camera3D.beta : 1.05;
  const radius = Number.isFinite(camera3D.radius) && camera3D.radius > 0 ? camera3D.radius : 14;
  const target = camera3D.target && typeof camera3D.target === "object" ? camera3D.target : {};
  return {
    alpha,
    beta,
    radius,
    target: {
      x: Number.isFinite(target.x) ? target.x : 0,
      y: Number.isFinite(target.y) ? target.y : 0,
      height: Number.isFinite(target.height) ? target.height : 0,
    },
  };
}

function resolveHostedOpeningForWallChange(opening, previousWall, nextWall) {
  const normalized = normalizeOpening(opening);
  if (!previousWall || !nextWall) return null;

  const nextWallLength = getWallLength(nextWall);
  const previousWallLength = getWallLength(previousWall);
  const width = Number.isFinite(normalized.width) && normalized.width > 0 ? normalized.width : 0;
  if (!(nextWallLength > 0) || !(width > 0)) return null;

  const nextWidth = clampNumber(width, 0.05, nextWallLength);
  const halfWidth = nextWidth / 2;
  const centerDistance = (Number.isFinite(normalized.position) ? normalized.position : 0) * previousWallLength;
  const nextCenterDistance = clampNumber(centerDistance, halfWidth, nextWallLength - halfWidth);
  return normalizeOpeningForWalls({
    ...normalized,
    width: nextWidth,
    position: nextCenterDistance / nextWallLength,
  }, [nextWall]);
}

function resolveHostedOpeningsForWallChanges(project, previousWallsById, changedWallIds, deletedWallIds = new Set()) {
  if (!changedWallIds.size) return;
  const nextWallsById = new Map(project.floorplan.walls.map((wall) => [wall.id, wall]));
  project.floorplan.openings = project.floorplan.openings
    .map((opening) => {
      const normalized = normalizeOpening(opening);
      if (!normalized) return null;
      if (deletedWallIds.has(normalized.wallId)) return null;
      if (!changedWallIds.has(normalized.wallId)) return normalized;
      return resolveHostedOpeningForWallChange(
        normalized,
        previousWallsById.get(normalized.wallId),
        nextWallsById.get(normalized.wallId),
      );
    })
    .filter(Boolean);
}

function normalizePositiveHeight(value, fallback = DEFAULT_ROOM_HEIGHT) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function findRoomContainingBeam(project, beam) {
  if (!beam?.start || !beam?.end) return null;
  const midpoint = {
    x: (beam.start.x + beam.end.x) / 2,
    y: (beam.start.y + beam.end.y) / 2,
  };
  return (project.floorplan.rooms || []).find((room) => (
    Array.isArray(room.polygon) && room.polygon.length >= 3 && pointInPolygon(midpoint, room.polygon)
  )) || null;
}

function normalizeBeamForProject(project, beam) {
  if (!beam || typeof beam !== "object") return null;
  const width = clampNumber(
    Number.isFinite(beam.width) ? beam.width : Number.isFinite(beam.thickness) ? beam.thickness : DEFAULT_BEAM_WIDTH,
    0.05,
    1,
  );
  const height = clampNumber(
    Number.isFinite(beam.height) ? beam.height : DEFAULT_BEAM_HEIGHT,
    0.05,
    1,
  );
  const room = findRoomContainingBeam(project, beam);
  const structuralHeight = Number.isFinite(room?.structuralHeight) && room.structuralHeight > 0
    ? room.structuralHeight
    : null;
  const maxBaseHeight = structuralHeight === null
    ? Number.POSITIVE_INFINITY
    : Math.max(structuralHeight - height, 0);
  const normalized = {
    ...beam,
    width,
    height,
  };
  if (Number.isFinite(beam.baseHeight)) {
    normalized.baseHeight = clampNumber(beam.baseHeight, 0, maxBaseHeight);
  }
  return normalized;
}

function normalizeRoom(room) {
  if (!room || typeof room !== "object") return room;
  const structuralHeight = normalizePositiveHeight(room.structuralHeight);
  return {
    ...room,
    structuralHeight,
    finishedHeight: normalizePositiveHeight(room.finishedHeight, structuralHeight),
  };
}

function hasRoomGeometry(room) {
  return Array.isArray(room?.polygon)
    && room.polygon.length >= 3
    && room.polygon.every((point) => (
      point
      && typeof point === "object"
      && Number.isFinite(point.x)
      && Number.isFinite(point.y)
    ));
}

function applyAuthoredRoomMetadata(room, previousRoom) {
  if (!previousRoom || typeof previousRoom !== "object") return room;
  const floorMaterialId = previousRoom.floorMaterialId || room.floorMaterialId;
  const nextRoom = {
    ...room,
    id: typeof previousRoom.id === "string" && previousRoom.id ? previousRoom.id : room.id,
    name: typeof previousRoom.name === "string" && previousRoom.name ? previousRoom.name : room.name,
    structuralHeight: Number.isFinite(previousRoom.structuralHeight)
      ? previousRoom.structuralHeight
      : room.structuralHeight,
    finishedHeight: Number.isFinite(previousRoom.finishedHeight)
      ? previousRoom.finishedHeight
      : (Number.isFinite(previousRoom.structuralHeight) ? previousRoom.structuralHeight : room.finishedHeight),
  };
  if (floorMaterialId) {
    nextRoom.floorMaterialId = floorMaterialId;
  } else {
    delete nextRoom.floorMaterialId;
  }
  return nextRoom;
}

function mergeDerivedRoomMetadata(previousRooms, nextRooms) {
  const normalizedPreviousRooms = Array.isArray(previousRooms)
    ? previousRooms.map(normalizeRoom).filter(Boolean)
    : [];
  const normalizedNextRooms = nextRooms.map(normalizeRoom);
  const roomsWithGeometry = normalizedPreviousRooms.filter(hasRoomGeometry);
  const roomsWithoutGeometry = normalizedPreviousRooms.filter((room) => !hasRoomGeometry(room));
  const preservedRooms = preserveRoomMetadata(roomsWithGeometry, normalizedNextRooms).map(normalizeRoom);
  if (!roomsWithoutGeometry.length) {
    return preservedRooms;
  }

  const previousRoomIds = new Set(normalizedPreviousRooms.map((room) => room.id).filter((id) => typeof id === "string"));
  const unmatchedPreviousRooms = roomsWithoutGeometry.filter((room) => !preservedRooms.some((nextRoom) => nextRoom.id === room.id));
  let nextFallbackIndex = 0;

  return preservedRooms.map((room) => {
    if (previousRoomIds.has(room.id)) {
      return room;
    }
    const previousRoom = unmatchedPreviousRooms[nextFallbackIndex];
    if (!previousRoom) {
      return room;
    }
    nextFallbackIndex += 1;
    return applyAuthoredRoomMetadata(room, previousRoom);
  });
}

function normalizeFloorZone(zone, roomIds = null) {
  if (!zone || typeof zone !== "object") return null;
  if (typeof zone.id !== "string" || !zone.id.trim()) return null;
  if (!Array.isArray(zone.polygon)) return null;
  const polygon = zone.polygon
    .map((point) => {
      if (!point || typeof point !== "object") return null;
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
      return { x: point.x, y: point.y };
    });
  if (polygon.length < 3 || polygon.some((point) => !point)) return null;
  const roomId = typeof zone.roomId === "string" && zone.roomId.trim()
    ? zone.roomId
    : null;
  const floorMaterialId = typeof zone.floorMaterialId === "string" && zone.floorMaterialId.trim()
    ? zone.floorMaterialId
    : null;
  return {
    id: zone.id,
    roomId: roomId && (!roomIds || roomIds.has(roomId)) ? roomId : null,
    polygon,
    floorMaterialId,
    name: typeof zone.name === "string" ? zone.name : "Floor zone",
    source: zone.source === "cad" ? "cad" : "manual",
  };
}

function normalizeFloorZones(floorZones, rooms = []) {
  if (!Array.isArray(floorZones)) return [];
  const roomIds = new Set((rooms || []).map((room) => room.id).filter((id) => typeof id === "string"));
  const seen = new Set();
  const normalized = [];
  floorZones.forEach((zone) => {
    const nextZone = normalizeFloorZone(zone, roomIds);
    if (!nextZone || seen.has(nextZone.id)) return;
    seen.add(nextZone.id);
    normalized.push(nextZone);
  });
  return normalized;
}

function normalizeCeilingShape(ceiling) {
  if (!ceiling || typeof ceiling !== "object" || Array.isArray(ceiling)) {
    return { rooms: {} };
  }
  return {
    ...ceiling,
    rooms: ceiling.rooms && typeof ceiling.rooms === "object" && !Array.isArray(ceiling.rooms)
      ? { ...ceiling.rooms }
      : {},
  };
}

function normalizeSelection(selection) {
  const candidate = Array.isArray(selection) ? selection[0] : selection;
  if (!candidate || typeof candidate !== "object") return null;
  if (!SELECTION_KINDS.has(candidate.kind) || typeof candidate.id !== "string") return null;
  return { kind: candidate.kind, id: candidate.id };
}

function normalizeProject(project) {
  const normalized = migrateLegacyProjectCoordinates(project);
  normalized.version = normalizeProjectVersion(normalized.version);
  normalized.metadata = {
    id: normalized.metadata?.id || uid("scene"),
    name: normalized.metadata?.name || "未命名方案",
    createdAt: normalized.metadata?.createdAt || Date.now(),
    updatedAt: normalized.metadata?.updatedAt || Date.now(),
    units: normalizeSceneUnit(normalized.metadata?.units, SCENE_RUNTIME_UNITS),
  };
  normalized.floorplan ||= { walls: [], beams: [], openings: [], rooms: [] };
  normalized.floorplan.walls ||= [];
  normalized.floorplan.beams ||= [];
  normalized.floorplan.openings = (normalized.floorplan.openings || [])
    .map((opening) => normalizeOpeningForWalls(opening, normalized.floorplan.walls))
    .filter(Boolean);
  normalized.floorplan.rooms = (normalized.floorplan.rooms || []).map(normalizeRoom);
  normalized.floorplan.floorZones = normalizeFloorZones(normalized.floorplan.floorZones, normalized.floorplan.rooms);
  normalized.floorplan.ceiling = normalizeCeilingShape(normalized.floorplan.ceiling);
  normalized.floorplan.beams = (normalized.floorplan.beams || [])
    .map((beam) => normalizeBeamForProject(normalized, beam))
    .filter(Boolean);
  normalized.materials ||= {};
  normalized.furniture = (normalized.furniture || []).map(normalizeFurniture).filter(Boolean);
  normalized.lights = (normalized.lights || []).map(normalizeLight).filter(Boolean);
  normalized.camera3D = normalizeCamera3D(normalized.camera3D) || {
    alpha: -Math.PI / 2,
    beta: 1.05,
    radius: 14,
    target: { x: 0, y: 0, height: 0 },
  };
  delete normalized["camera"];
  normalized.view2d ||= { zoom: 1, pan: { x: 0, y: 0 } };
  normalized.selection = normalizeSelection(normalized.selection);
  return normalized;
}

function prepareProjectSnapshot(project) {
  const candidate = normalizeProject(project);
  recomputeDerivedProjectData(candidate);
  return candidate;
}

function isRoomDetectionWall(wall) {
  return wall?.importMode !== "geometry-only";
}

function recomputeDerivedProjectData(project, { detectRoomGeometry = true } = {}) {
  project.floorplan.ceiling = normalizeCeilingShape(project.floorplan.ceiling);
  if (detectRoomGeometry) {
    const nextRooms = detectRooms(project.floorplan.walls.filter(isRoomDetectionWall));
    project.floorplan.rooms = mergeDerivedRoomMetadata(project.floorplan.rooms || [], nextRooms);
  } else {
    project.floorplan.rooms = (project.floorplan.rooms || []).map(normalizeRoom);
  }
  project.floorplan.floorZones = normalizeFloorZones(project.floorplan.floorZones, project.floorplan.rooms);
  project.floorplan.beams = (project.floorplan.beams || [])
    .map((beam) => normalizeBeamForProject(project, beam))
    .filter(Boolean);
  const wallIds = new Set(project.floorplan.walls.map((wall) => wall.id));
  project.floorplan.openings = project.floorplan.openings
    .map((opening) => normalizeOpeningForWalls(opening, project.floorplan.walls, { fixedPositionClamp: true }))
    .filter((opening) => opening && wallIds.has(opening.wallId));
  project.furniture = (project.furniture || []).map(normalizeFurniture).filter(Boolean);
  project.lights = (project.lights || []).map(normalizeLight).filter(Boolean);
  project.camera3D = normalizeCamera3D(project.camera3D) || {
    alpha: -Math.PI / 2,
    beta: 1.05,
    radius: 14,
    target: { x: 0, y: 0, height: 0 },
  };
  delete project["camera"];
  project.selection = normalizeSelection(project.selection);
  if (project.selection) {
    const { kind, id } = project.selection;
    const stillExists = (
      (kind === "wall" && project.floorplan.walls.some((wall) => wall.id === id))
      || (kind === "opening" && project.floorplan.openings.some((opening) => opening.id === id))
      || (kind === "furniture" && project.furniture.some((item) => item.id === id))
      || (kind === "light" && project.lights.some((item) => item.id === id))
      || (kind === "room" && project.floorplan.rooms.some((room) => room.id === id))
      || (kind === "floorZone" && project.floorplan.floorZones.some((zone) => zone.id === id))
      || (kind === "beam" && project.floorplan.beams.some((beam) => beam.id === id))
    );
    if (!stillExists) {
      project.selection = null;
    }
  }
}

function emit(state, topic) {
  const scoped = listeners.get(topic) || [];
  const wildcard = listeners.get("*") || [];
  [...scoped, ...wildcard].forEach((listener) => listener(state, topic));
}

function emitSceneDiff(diff) {
  const scoped = listeners.get("scene:diff") || [];
  const wildcard = listeners.get("*") || [];
  scoped.forEach((listener) => listener(diff, "scene:diff"));
  wildcard.forEach((listener) => listener(diff, "scene:diff"));
}

function emitTopics(state, topics) {
  topics.forEach((topic) => emit(state, topic));
}

function emitActionTopic(state, topic) {
  if (Array.isArray(topic)) {
    emitTopics(state, topic);
    return;
  }
  emit(state, topic);
}

function scheduleAutosave(project) {
  if (typeof indexedDB === "undefined") return;
  const snapshot = structuredClone(project);
  const generation = ++autosaveGeneration;
  window.clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(async () => {
    try {
      await saveWorkspaceSnapshot(snapshot, { source: "autosave" });
      if (generation !== autosaveGeneration) {
        await clearWorkspaceSnapshot();
      }
    } catch {
      // Best effort autosave.
    }
  }, 2000);
}

async function clearWorkspaceAutosave() {
  autosaveGeneration += 1;
  window.clearTimeout(autosaveTimer);
  autosaveTimer = null;
  try {
    await clearWorkspaceSnapshot();
    return true;
  } catch {
    return false;
  }
}

function isDirtyProjectAction(action) {
  if (typeof action.dirty === "boolean") return action.dirty;
  return (ACTION_METADATA[action.type] || DEFAULT_ACTION_METADATA).dirty !== false;
}

function shouldDetectRoomsForAction(action, project) {
  if (!isDirtyProjectAction(action)) return false;
  const detectsRooms = (ACTION_METADATA[action.type] || DEFAULT_ACTION_METADATA).detectsRooms;
  return typeof detectsRooms === "function"
    ? Boolean(detectsRooms(action, project))
    : detectsRooms !== false;
}

function getEntityId(entity) {
  return typeof entity?.id === "string" && entity.id ? entity.id : null;
}

function getEntitySignature(entity) {
  return JSON.stringify(entity);
}

function diffEntityArray(previous = [], next = [], type, changes) {
  const previousById = new Map((previous || []).map((entity) => [getEntityId(entity), entity]).filter(([id]) => id));
  const nextById = new Map((next || []).map((entity) => [getEntityId(entity), entity]).filter(([id]) => id));
  previousById.forEach((entity, id) => {
    if (!nextById.has(id)) {
      changes.push({ op: "remove", type, id });
    }
  });
  nextById.forEach((entity, id) => {
    const previousEntity = previousById.get(id);
    if (!previousEntity) {
      changes.push({ op: "add", type, entity });
      return;
    }
    if (getEntitySignature(previousEntity) !== getEntitySignature(entity)) {
      changes.push({ op: "update", type, entity });
    }
  });
}

function diffMaterials(previous = {}, next = {}, changes) {
  const previousMaterials = previous || {};
  const nextMaterials = next || {};
  const surfaceIds = new Set([
    ...Object.keys(previousMaterials),
    ...Object.keys(nextMaterials),
  ]);
  surfaceIds.forEach((surfaceId) => {
    if (JSON.stringify(previousMaterials[surfaceId] || null) !== JSON.stringify(nextMaterials[surfaceId] || null)) {
      changes.push({ op: "update", type: "material", surfaceId });
    }
  });
}

export function computeSceneDiff(previousProject, nextProject) {
  const changes = [];
  diffEntityArray(previousProject?.floorplan?.walls, nextProject?.floorplan?.walls, "wall", changes);
  diffEntityArray(previousProject?.floorplan?.beams, nextProject?.floorplan?.beams, "beam", changes);
  diffEntityArray(previousProject?.floorplan?.openings, nextProject?.floorplan?.openings, "opening", changes);
  diffEntityArray(previousProject?.floorplan?.rooms, nextProject?.floorplan?.rooms, "room", changes);
  diffEntityArray(previousProject?.floorplan?.floorZones, nextProject?.floorplan?.floorZones, "floorZone", changes);
  diffEntityArray(previousProject?.furniture, nextProject?.furniture, "furniture", changes);
  diffEntityArray(previousProject?.lights, nextProject?.lights, "light", changes);
  diffMaterials(previousProject?.materials, nextProject?.materials, changes);
  return changes;
}

function getEntityCollection(project, type) {
  if (type === "wall") return project?.floorplan?.walls || [];
  if (type === "beam") return project?.floorplan?.beams || [];
  if (type === "opening") return project?.floorplan?.openings || [];
  if (type === "room") return project?.floorplan?.rooms || [];
  if (type === "floorZone") return project?.floorplan?.floorZones || [];
  if (type === "furniture") return project?.furniture || [];
  if (type === "light") return project?.lights || [];
  return [];
}

function getEntityById(project, type, id) {
  if (!id) return null;
  return getEntityCollection(project, type).find((entity) => getEntityId(entity) === id) || null;
}

function diffEntityById(previousProject, nextProject, type, id, changes) {
  if (!id) return;
  const previousEntity = getEntityById(previousProject, type, id);
  const nextEntity = getEntityById(nextProject, type, id);
  if (!previousEntity && !nextEntity) return;
  if (!previousEntity) {
    changes.push({ op: "add", type, entity: nextEntity });
    return;
  }
  if (!nextEntity) {
    changes.push({ op: "remove", type, id });
    return;
  }
  if (getEntitySignature(previousEntity) !== getEntitySignature(nextEntity)) {
    changes.push({ op: "update", type, entity: nextEntity });
  }
}

function computeSceneDiffForAction(previousProject, nextProject, action) {
  if (!action) return computeSceneDiff(previousProject, nextProject);
  const changes = [];
  switch (action.type) {
    case "SET_SELECTION":
    case "SET_VIEW_2D":
    case "PAN_VIEW_2D":
      return changes;

    case "ADD_OPENING":
      diffEntityById(previousProject, nextProject, "opening", action.opening?.id, changes);
      return changes;
    case "UPDATE_OPENING":
    case "DELETE_OPENING":
      diffEntityById(previousProject, nextProject, "opening", action.id, changes);
      return changes;

    case "ADD_BEAM":
      diffEntityById(previousProject, nextProject, "beam", action.beam?.id, changes);
      return changes;
    case "DELETE_BEAM":
    case "UPDATE_BEAM":
      diffEntityById(previousProject, nextProject, "beam", action.id, changes);
      return changes;

    case "ADD_FLOOR_ZONE":
      diffEntityById(previousProject, nextProject, "floorZone", (action.floorZone || action.zone)?.id, changes);
      return changes;
    case "UPDATE_FLOOR_ZONE":
    case "DELETE_FLOOR_ZONE":
      diffEntityById(previousProject, nextProject, "floorZone", action.id, changes);
      return changes;

    case "ADD_LIGHT":
      diffEntityById(previousProject, nextProject, "light", action.light?.id, changes);
      return changes;
    case "UPDATE_LIGHT":
    case "DELETE_LIGHT":
      diffEntityById(previousProject, nextProject, "light", action.id, changes);
      return changes;

    case "ADD_FURNITURE":
      diffEntityById(previousProject, nextProject, "furniture", action.furniture?.id, changes);
      return changes;
    case "UPDATE_FURNITURE":
    case "MOVE_FURNITURE":
    case "DELETE_FURNITURE":
      diffEntityById(previousProject, nextProject, "furniture", action.id, changes);
      return changes;

    case "UPDATE_MATERIAL":
      changes.push({ op: "update", type: "material", surfaceId: action.surfaceId });
      return changes;

    default:
      return computeSceneDiff(previousProject, nextProject);
  }
}

export const ProjectActions = {
  renameRoom(id, name, options = {}) {
    return { type: "RENAME_ROOM", id, name, ...options };
  },
  updateRoomStructuralHeight(id, structuralHeight, options = {}) {
    return { type: "UPDATE_ROOM_STRUCTURAL_HEIGHT", id, structuralHeight, ...options };
  },
  updateRoomFloorMaterial(id, changes, options = {}) {
    return {
      type: "UPDATE_ROOM_FLOOR_MATERIAL",
      id,
      changes: { ...changes },
      ...options,
    };
  },
  updateFloorZoneMaterial(id, changes, options = {}) {
    return {
      type: "UPDATE_ROOM_FLOOR_MATERIAL",
      id,
      changes: { ...changes },
      ...options,
    };
  },
  moveConnectedWallEndpoint(wallId, anchor, point, options = {}) {
    return {
      type: "MOVE_CONNECTED_WALL_ENDPOINT",
      wallId,
      anchor: { x: anchor.x, y: anchor.y },
      point: { x: point.x, y: point.y },
      ...options,
    };
  },
  moveFurniture(id, position, options = {}) {
    return {
      type: "MOVE_FURNITURE",
      id,
      position: { x: position.x, y: position.y },
      ...options,
    };
  },
  addBeam(beam, options = {}) {
    return {
      type: "ADD_BEAM",
      beam: {
        ...beam,
        start: { x: beam.start.x, y: beam.start.y },
        end: { x: beam.end.x, y: beam.end.y },
      },
      ...options,
    };
  },
  setView2D(view2d, options = {}) {
    return {
      type: "SET_VIEW_2D",
      dirty: false,
      view2d: {
        ...(typeof view2d.zoom === "number" ? { zoom: view2d.zoom } : {}),
        ...(view2d.pan ? { pan: { x: view2d.pan.x, y: view2d.pan.y } } : {}),
      },
      ...options,
    };
  },
  panView2D(delta, options = {}) {
    return {
      type: "PAN_VIEW_2D",
      dirty: false,
      delta: { x: delta.x, y: delta.y },
      ...options,
    };
  },
};

function getDeleteActionTypeForSelection(kind) {
  if (kind === "floorZone") return "DELETE_FLOOR_ZONE";
  return `DELETE_${kind.toUpperCase()}`;
}

function applyProjectAction(project, action) {
  switch (action.type) {
    case "LOAD_PROJECT":
      return normalizeProject(action.project);

    case "ADD_WALL":
      project.floorplan.walls.push(action.wall);
      return project;

    case "UPDATE_WALL":
      if (action.changes?.start || action.changes?.end) {
        const previousWallsById = new Map(project.floorplan.walls.map((wall) => [wall.id, wall]));
        project.floorplan.walls = project.floorplan.walls.map((wall) => wall.id === action.id ? { ...wall, ...action.changes } : wall);
        resolveHostedOpeningsForWallChanges(project, previousWallsById, new Set([action.id]));
        return project;
      }
      project.floorplan.walls = project.floorplan.walls.map((wall) => wall.id === action.id ? { ...wall, ...action.changes } : wall);
      return project;

    case "DELETE_WALL":
      project.floorplan.openings = project.floorplan.openings
        .map(normalizeOpening)
        .filter((opening) => opening && opening.wallId !== action.id);
      project.floorplan.walls = project.floorplan.walls.filter((wall) => wall.id !== action.id);
      return project;

    case "ADD_BEAM":
      {
        const beam = normalizeBeamForProject(project, action.beam);
        if (!beam) return project;
        project.floorplan.beams.push(beam);
        project.selection = { kind: "beam", id: beam.id };
      }
      return project;

    case "DELETE_BEAM":
      project.floorplan.beams = project.floorplan.beams.filter((beam) => beam.id !== action.id);
      if (project.selection?.kind === "beam" && project.selection.id === action.id) {
        project.selection = null;
      }
      return project;

    case "UPDATE_BEAM":
      project.floorplan.beams = project.floorplan.beams.map((beam) => (
        beam.id === action.id
          ? normalizeBeamForProject(project, { ...beam, ...(action.changes || {}) }) || beam
          : beam
      ));
      return project;

    case "ADD_OPENING":
      {
        const opening = normalizeOpeningForWalls(action.opening, project.floorplan.walls);
        if (!opening) return project;
        project.floorplan.openings.push(opening);
        project.selection = { kind: "opening", id: opening.id };
      }
      return project;

    case "UPDATE_OPENING":
      project.floorplan.openings = project.floorplan.openings.map((opening) => (
        opening.id === action.id
          ? normalizeOpeningForWalls(
            { ...opening, ...action.changes },
            project.floorplan.walls,
            { fixedPositionClamp: action.positionClamp === "drag" },
          ) || opening
          : opening
      ));
      return project;

    case "DELETE_OPENING":
      project.floorplan.openings = project.floorplan.openings.filter((opening) => opening.id !== action.id);
      if (project.selection?.kind === "opening" && project.selection.id === action.id) {
        project.selection = null;
      }
      return project;

    case "SET_SELECTION":
      project.selection = normalizeSelection(action.selection);
      return project;

    case "DELETE_SELECTION":
      if (!project.selection) return project;
      return applyProjectAction(project, {
        type: getDeleteActionTypeForSelection(project.selection.kind),
        id: project.selection.id,
      });

    case "ADD_FLOOR_ZONE": {
      const floorZone = normalizeFloorZone(action.floorZone || action.zone, new Set(project.floorplan.rooms.map((room) => room.id)));
      if (!floorZone) return project;
      project.floorplan.floorZones = [
        ...project.floorplan.floorZones.filter((zone) => zone.id !== floorZone.id),
        floorZone,
      ];
      project.selection = { kind: "floorZone", id: floorZone.id };
      return project;
    }

    case "UPDATE_FLOOR_ZONE":
      project.floorplan.floorZones = project.floorplan.floorZones.map((zone) => {
        if (zone.id !== action.id) return zone;
        return normalizeFloorZone(
          { ...zone, ...(action.changes || {}), id: zone.id },
          new Set(project.floorplan.rooms.map((room) => room.id)),
        ) || zone;
      });
      return project;

    case "DELETE_FLOOR_ZONE":
      project.floorplan.floorZones = project.floorplan.floorZones.filter((zone) => zone.id !== action.id);
      delete project.materials[action.id];
      if (project.selection?.kind === "floorZone" && project.selection.id === action.id) {
        project.selection = null;
      }
      return project;

    case "UPDATE_MATERIAL":
      project.materials[action.surfaceId] = {
        ...(project.materials[action.surfaceId] || {}),
        ...action.changes,
      };
      return project;

    case "UPDATE_ROOM_FLOOR_MATERIAL": {
      const nextMaterial = {
        ...(project.materials[action.id] || {}),
        ...action.changes,
      };
      project.materials[action.id] = nextMaterial;
      project.floorplan.rooms = project.floorplan.rooms.map((room) => (
        room.id === action.id
          ? {
              ...room,
              ...(nextMaterial.presetId ? { floorMaterialId: nextMaterial.presetId } : {}),
            }
          : room
      ));
      project.floorplan.floorZones = project.floorplan.floorZones.map((zone) => (
        zone.id === action.id
          ? {
              ...zone,
              floorMaterialId: nextMaterial.presetId || zone.floorMaterialId,
            }
          : zone
      ));
      return project;
    }

    case "APPLY_MATERIAL_TO_ALL":
      if (action.surfaceType === "wall") {
        project.floorplan.walls.forEach((wall) => {
          project.materials[wall.id] = { ...action.changes };
        });
      }
      if (action.surfaceType === "floor") {
        project.floorplan.rooms.forEach((room) => {
          project.materials[room.id] = { ...action.changes };
          if (action.changes?.presetId) {
            room.floorMaterialId = action.changes.presetId;
          }
        });
        project.floorplan.floorZones.forEach((zone) => {
          project.materials[zone.id] = { ...action.changes };
          if (action.changes?.presetId) {
            zone.floorMaterialId = action.changes.presetId;
          }
        });
      }
      return project;

    case "SET_LIGHT_PRESET":
      project.lights = (action.lights || []).map(normalizeLight).filter(Boolean);
      project.selection = null;
      return project;

    case "ADD_LIGHT": {
      const light = normalizeLight(action.light);
      if (!light) return project;
      project.lights.push(light);
      project.selection = { kind: "light", id: light.id };
      return project;
    }

    case "UPDATE_LIGHT":
      project.lights = project.lights.map((light) => {
        if (light.id !== action.id) return light;
        return normalizeLight({ ...light, ...action.changes }) || light;
      });
      return project;

    case "DELETE_LIGHT":
      project.lights = project.lights.filter((light) => light.id !== action.id);
      return project;

    case "ADD_FURNITURE": {
      const furniture = normalizeFurniture(action.furniture);
      if (!furniture) return project;
      project.furniture.push(furniture);
      project.selection = { kind: "furniture", id: furniture.id };
      return project;
    }

    case "UPDATE_FURNITURE":
      project.furniture = project.furniture.map((item) => {
        if (item.id !== action.id) return item;
        return normalizeFurniture({ ...item, ...action.changes }) || item;
      });
      return project;

    case "DUPLICATE_FURNITURE": {
      const current = project.furniture.find((item) => item.id === action.id);
      if (!current) return project;
      const clone = structuredClone(current);
      clone.id = uid("furniture");
      clone.position.x += 0.3;
      clone.position.y += 0.3;
      project.furniture.push(clone);
      project.selection = { kind: "furniture", id: clone.id };
      return project;
    }

    case "DELETE_FURNITURE":
      project.furniture = project.furniture.filter((item) => item.id !== action.id);
      return project;

    case "DELETE_BATCH": {
      const wallIds = new Set(action.wallIds || []);
      const beamIds = new Set(action.beamIds || []);
      const openingIds = new Set(action.openingIds || []);
      const furnitureIds = new Set(action.furnitureIds || []);
      const selectedOpening = project.selection?.kind === "opening"
        ? project.floorplan.openings.find((opening) => opening.id === project.selection.id)
        : null;
      project.floorplan.walls = project.floorplan.walls.filter((wall) => !wallIds.has(wall.id));
      project.floorplan.beams = project.floorplan.beams.filter((beam) => !beamIds.has(beam.id));
      project.floorplan.openings = project.floorplan.openings.filter((opening) => (
        !openingIds.has(opening.id) && !wallIds.has(opening.wallId)
      ));
      project.furniture = project.furniture.filter((item) => !furnitureIds.has(item.id));
      if (project.selection) {
        const { kind, id } = project.selection;
        const selectionDeleted = (
          (kind === "wall" && wallIds.has(id))
          || (kind === "beam" && beamIds.has(id))
          || (kind === "opening" && (openingIds.has(id) || wallIds.has(selectedOpening?.wallId)))
          || (kind === "furniture" && furnitureIds.has(id))
        );
        if (selectionDeleted) project.selection = null;
      }
      return project;
    }

    case "MOVE_FURNITURE":
      project.furniture = project.furniture.map((item) => item.id === action.id
        ? normalizeFurniture({ ...item, position: { ...item.position, x: action.position.x, y: action.position.y } }) || item
        : item);
      return project;

    case "RENAME_ROOM":
      project.floorplan.rooms = project.floorplan.rooms.map((room) => room.id === action.id ? { ...room, name: action.name } : room);
      return project;

    case "UPDATE_ROOM_STRUCTURAL_HEIGHT": {
      const structuralHeight = normalizePositiveHeight(action.structuralHeight);
      project.floorplan.rooms = project.floorplan.rooms.map((room) => (
        room.id === action.id
          ? {
              ...room,
              structuralHeight,
              finishedHeight: structuralHeight,
            }
          : room
      ));
      return project;
    }

    case "MOVE_CONNECTED_WALL_ENDPOINT":
      if (!project.floorplan.walls.some((wall) => wall.id === action.wallId)) return project;
      {
        const previousWallsById = new Map(project.floorplan.walls.map((wall) => [wall.id, wall]));
        const changedWallIds = new Set(
          project.floorplan.walls
            .filter((wall) => samePoint(wall.start, action.anchor) || samePoint(wall.end, action.anchor))
            .map((wall) => wall.id),
        );
        project.floorplan.walls = project.floorplan.walls.map((wall) => {
          const startMatches = samePoint(wall.start, action.anchor);
          const endMatches = samePoint(wall.end, action.anchor);
          if (!startMatches && !endMatches) return wall;
          return {
            ...wall,
            start: startMatches ? { ...action.point } : wall.start,
            end: endMatches ? { ...action.point } : wall.end,
          };
        });
        resolveHostedOpeningsForWallChanges(project, previousWallsById, changedWallIds);
        return project;
      }

    case "SET_VIEW_2D":
      project.view2d = {
        ...project.view2d,
        ...(typeof action.view2d?.zoom === "number" ? { zoom: action.view2d.zoom } : {}),
        ...(action.view2d?.pan ? { pan: { x: action.view2d.pan.x, y: action.view2d.pan.y } } : {}),
      };
      return project;

    case "PAN_VIEW_2D":
      project.view2d = {
        ...project.view2d,
        pan: {
          x: project.view2d.pan.x + action.delta.x,
          y: project.view2d.pan.y + action.delta.y,
        },
      };
      return project;

    default:
      return project;
  }
}

export const State = (() => {
  const initialProject = prepareProjectSnapshot(createEmptyPlan());
  const state = {
    appReady: false,
    mode: "welcome",
    currentTool: "pan",
    hoveredSnapPoint: null,
    drawing: {
      active: false,
      start: null,
      current: null,
      sequenceStart: null,
      anchorWallId: null,
    },
    project: initialProject,
    runtime: {
      engine: null,
      guidedTooltipDismissed: false,
      performanceMode: "auto",
      cadImport: null,
      selectedSurface: null,
      selectedMeshType: null,
      selectionPanel: "empty",
      activeLightPreset: "ambient",
      furnitureCategory: "sofa",
      pendingFurnitureModelId: null,
      placingFurniture: false,
    },
  };
  function getState() {
    return state;
  }

  function subscribe(topic, listener) {
    if (!listeners.has(topic)) {
      listeners.set(topic, []);
    }
    listeners.get(topic).push(listener);
    return () => {
      listeners.set(
        topic,
        (listeners.get(topic) || []).filter((entry) => entry !== listener),
      );
    };
  }

  function pushHistorySnapshot({ clearRedo = true } = {}) {
    const snapshot = deepClone(state.project);
    history = history.slice(0, historyIndex + 1);
    history.push(snapshot);
    if (history.length > 100) {
      history.shift();
    } else {
      historyIndex += 1;
    }
    if (clearRedo) {
      redoHistory = [];
    }
  }

  function emitProjectDiff(previousProject, sourceTopic = null, action = null) {
    const diff = computeSceneDiffForAction(previousProject, state.project, action);
    if (diff.length) {
      Object.defineProperty(diff, "sourceTopic", {
        value: sourceTopic,
        enumerable: false,
      });
      emitSceneDiff(diff);
    }
  }

  function patch(mutator, topic = "state:changed", { recordHistory = false } = {}) {
    if (recordHistory) {
      pushHistorySnapshot();
    }
    const previousProject = deepClone(state.project);
    mutator(state);
    recomputeDerivedProjectData(state.project);
    state.project.metadata.updatedAt = Date.now();
    scheduleAutosave(state.project);
    emitActionTopic(state, topic);
    emitProjectDiff(previousProject, topic);
  }

  function runtimePatch(mutator, topic = "state:changed") {
    mutator(state);
    emitActionTopic(state, topic);
  }

  function dispatch(action) {
    if (action.recordHistory) {
      pushHistorySnapshot();
    }
    const previousProject = state.project;
    if (action.type === "LOAD_PROJECT") {
      const loadedProject = prepareProjectSnapshot(action.project);
      loadedProject.metadata.updatedAt = Date.now();
      state.project = loadedProject;
      scheduleAutosave(state.project);
      emitActionTopic(state, action.topic || "project:replaced");
      emitProjectDiff(previousProject, action.topic || "project:replaced", action);
      return;
    }
    const actionTopic = action.topic || "project:changed";
    if (!isDirtyProjectAction(action)) {
      if (action.type === "SET_SELECTION") {
        state.project = {
          ...state.project,
          selection: normalizeSelection(action.selection),
        };
      } else if (action.type === "SET_VIEW_2D") {
        state.project = {
          ...state.project,
          view2d: {
            ...state.project.view2d,
            ...(typeof action.view2d?.zoom === "number" ? { zoom: action.view2d.zoom } : {}),
            ...(action.view2d?.pan ? { pan: { x: action.view2d.pan.x, y: action.view2d.pan.y } } : {}),
          },
        };
      } else if (action.type === "PAN_VIEW_2D") {
        state.project = {
          ...state.project,
          view2d: {
            ...state.project.view2d,
            pan: {
              x: state.project.view2d.pan.x + action.delta.x,
              y: state.project.view2d.pan.y + action.delta.y,
            },
          },
        };
      } else {
        const nextProject = deepClone(state.project);
        applyProjectAction(nextProject, action);
        nextProject.selection = normalizeSelection(nextProject.selection);
        state.project = nextProject;
      }
      emitActionTopic(state, actionTopic);
      emitProjectDiff(previousProject, actionTopic, action);
      return;
    }
    const nextProject = deepClone(state.project);
    const detectRoomGeometry = shouldDetectRoomsForAction(action, state.project);
    applyProjectAction(nextProject, action);
    recomputeDerivedProjectData(nextProject, { detectRoomGeometry });
    nextProject.metadata.updatedAt = Date.now();
    state.project = nextProject;
    scheduleAutosave(state.project);
    emitActionTopic(state, actionTopic);
    emitProjectDiff(previousProject, actionTopic, action);
  }

  function replaceProject(project, topic = "project:replaced", { resetHistory = true } = {}) {
    const previousProject = state.project;
    const nextProject = prepareProjectSnapshot(project);
    if (resetHistory) {
      history = [];
      historyIndex = -1;
      redoHistory = [];
    }
    state.project = nextProject;
    scheduleAutosave(state.project);
    emitActionTopic(state, topic);
    emitProjectDiff(previousProject, topic);
  }

  function undo() {
    if (historyIndex < 0) return false;
    const previousProject = state.project;
    const snapshot = history[historyIndex];
    redoHistory.push(deepClone(state.project));
    if (redoHistory.length > 100) {
      redoHistory.shift();
    }
    const nextProject = prepareProjectSnapshot(snapshot);
    historyIndex -= 1;
    state.project = nextProject;
    scheduleAutosave(state.project);
    emitTopics(state, UNDO_REPLAY_TOPICS);
    emitProjectDiff(previousProject, UNDO_REPLAY_TOPICS);
    return true;
  }

  function redo() {
    if (!redoHistory.length) return false;
    const previousProject = state.project;
    const snapshot = redoHistory.pop();
    pushHistorySnapshot({ clearRedo: false });
    const nextProject = prepareProjectSnapshot(snapshot);
    state.project = nextProject;
    scheduleAutosave(state.project);
    emitTopics(state, UNDO_REPLAY_TOPICS);
    emitProjectDiff(previousProject, UNDO_REPLAY_TOPICS);
    return true;
  }

  return {
    getState,
    getCadImportSession() {
      return state.runtime.cadImport;
    },
    getPrimarySelection() {
      return normalizeSelection(state.project.selection);
    },
    setCadImportSession(session, topic = "cad:import") {
      runtimePatch((draft) => {
        draft.runtime.cadImport = cloneCadImportSession(session);
      }, topic);
    },
    clearCadImportSession(topic = "cad:import") {
      runtimePatch((draft) => {
        draft.runtime.cadImport = null;
      }, topic);
    },
    select(selection, topic = "selection:changed") {
      dispatch({ type: "SET_SELECTION", selection, topic, dirty: false });
    },
    subscribe,
    patch,
    runtimePatch,
    dispatch,
    replaceProject,
    undo,
    redo,
    clearWorkspaceAutosave,
  };
})();
