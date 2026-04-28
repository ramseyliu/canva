import { detectRooms } from "../roomDetector.js";
import { numberRange } from "../utils.js";
import { createCadImportIssue } from "./types.js";

export const CAD_COMMIT_NO_CLOSED_ROOM_CODE = "cad_wall_groups_no_closed_room";
export const CAD_COMMIT_NO_CLOSED_ROOM_MESSAGE = "墙体分组必须形成至少一个闭合房间。请调整分组分类，或修正 CAD 源文件中的断开/开放墙线后重试。";
export const CAD_COMMIT_UNUSABLE_ROOM_FLOOR_CODE = "cad_wall_groups_unusable_room_floor";
// Keep these thresholds conservative: the intent is to block false-positive sliver rooms,
// not to rebuild room topology or reject legitimate compact rooms.
export const CAD_COMMIT_MIN_DOMINANT_ROOM_AREA_SQM = 1;
export const CAD_COMMIT_MIN_DOMINANT_ROOM_COVERAGE_RATIO = 0.02;
export const CAD_COMMIT_UNUSABLE_ROOM_FLOOR_MESSAGE = "墙体已经形成房间，但房间轮廓过小或与墙体范围不匹配，无法生成可用楼板。请检查墙体分组，或修正 CAD 源文件中的闭合边界后重试。";
export const CAD_COMMIT_GEOMETRY_ONLY_FALLBACK_CODES = Object.freeze([
  CAD_COMMIT_NO_CLOSED_ROOM_CODE,
  CAD_COMMIT_UNUSABLE_ROOM_FLOOR_CODE,
]);

function createError(code, message) {
  return createCadImportIssue({
    code,
    message,
    severity: "error",
  });
}

function getWallBounds(walls) {
  const points = [];
  for (const wall of Array.isArray(walls) ? walls : []) {
    if (wall?.start) points.push(wall.start);
    if (wall?.end) points.push(wall.end);
  }
  if (points.length === 0) {
    return null;
  }

  const xRange = numberRange(points.map((point) => point.x));
  const yRange = numberRange(points.map((point) => point.y));
  if (!xRange || !yRange) {
    return null;
  }

  const minX = xRange.min;
  const maxX = xRange.max;
  const minY = yRange.min;
  const maxY = yRange.max;
  const width = maxX - minX;
  const height = maxY - minY;
  if (!(width > 0) || !(height > 0)) {
    return null;
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width,
    height,
    area: width * height,
  };
}

function getRoomSummary(rooms) {
  let dominantRoomArea = 0;
  let totalRoomArea = 0;

  for (const room of Array.isArray(rooms) ? rooms : []) {
    const area = Number.isFinite(room?.area) ? room.area : 0;
    if (area > dominantRoomArea) {
      dominantRoomArea = area;
    }
    totalRoomArea += area;
  }

  return {
    dominantRoomArea,
    totalRoomArea,
  };
}

export function validateCadImportCommitInput(commitInput = {}) {
  const walls = Array.isArray(commitInput?.walls) ? commitInput.walls : [];
  const rooms = walls.length > 0 ? detectRooms(walls) : [];
  const errors = [];

  if (walls.length > 0 && rooms.length === 0) {
    errors.push(createError(CAD_COMMIT_NO_CLOSED_ROOM_CODE, CAD_COMMIT_NO_CLOSED_ROOM_MESSAGE));
  }

  if (rooms.length > 0) {
    const wallBounds = getWallBounds(walls);
    const { dominantRoomArea } = getRoomSummary(rooms);
    const dominantRoomCoverageRatio = wallBounds?.area > 0
      ? dominantRoomArea / wallBounds.area
      : 0;

    if (
      dominantRoomArea < CAD_COMMIT_MIN_DOMINANT_ROOM_AREA_SQM
      || dominantRoomCoverageRatio < CAD_COMMIT_MIN_DOMINANT_ROOM_COVERAGE_RATIO
    ) {
      errors.push(createError(CAD_COMMIT_UNUSABLE_ROOM_FLOOR_CODE, CAD_COMMIT_UNUSABLE_ROOM_FLOOR_MESSAGE));
    }
  }

  return {
    passed: errors.length === 0,
    errors,
    warnings: [],
    counts: {
      walls: walls.length,
      rooms: rooms.length,
    },
  };
}

export function canUseCadGeometryOnlyFallback(validation = {}) {
  const errors = Array.isArray(validation?.errors) ? validation.errors : [];
  return errors.length > 0
    && errors.every((error) => CAD_COMMIT_GEOMETRY_ONLY_FALLBACK_CODES.includes(error?.code));
}
