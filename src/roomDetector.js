import { numberRange, pointKey, polygonArea, polygonCentroid, samePoint, uid } from "./utils.js";

const EPSILON = 1e-6;
const MIN_ROOM_AREA = 1;
const ROOM_MATCH_THRESHOLD = 2;
const VERTEX_MERGE_TOLERANCE = 0.01;
const DEFAULT_ROOM_HEIGHT = 3;

function pointDistance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function signedPolygonArea(points) {
  if (points.length < 3) return 0;
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    area += current.x * next.y - next.x * current.y;
  }
  return area / 2;
}

function angleBetween(start, end) {
  return Math.atan2(end.y - start.y, end.x - start.x);
}

function normalizeAngle(angle) {
  const tau = Math.PI * 2;
  return ((angle % tau) + tau) % tau;
}

function simplifyPolygon(points) {
  if (points.length < 3) return points;
  const simplified = [];
  for (let index = 0; index < points.length; index += 1) {
    const previous = points[(index - 1 + points.length) % points.length];
    const current = points[index];
    const next = points[(index + 1) % points.length];
    const cross = ((current.x - previous.x) * (next.y - current.y))
      - ((current.y - previous.y) * (next.x - current.x));
    if (Math.abs(cross) > EPSILON || samePoint(previous, current) || samePoint(current, next)) {
      simplified.push(current);
    }
  }
  return simplified;
}

function rotateToCanonical(keys) {
  let left = 0;
  let right = 1;
  let offset = 0;
  const length = keys.length;
  while (left < length && right < length && offset < length) {
    const leftValue = keys[(left + offset) % length];
    const rightValue = keys[(right + offset) % length];
    if (leftValue === rightValue) {
      offset += 1;
      continue;
    }
    if (leftValue > rightValue) {
      left += offset + 1;
      if (left <= right) left = right + 1;
    } else {
      right += offset + 1;
      if (right <= left) right = left + 1;
    }
    offset = 0;
  }
  const start = Math.min(left, right);
  let canonical = "";
  for (let index = 0; index < length; index += 1) {
    if (index > 0) canonical += "|";
    canonical += keys[(start + index) % length];
  }
  return canonical;
}

function polygonBounds(points) {
  const xRange = numberRange(points.map((point) => point.x));
  const yRange = numberRange(points.map((point) => point.y));
  if (!xRange || !yRange) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  }
  return {
    minX: xRange.min,
    maxX: xRange.max,
    minY: yRange.min,
    maxY: yRange.max,
  };
}

function intersectionArea(a, b) {
  const width = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX));
  const height = Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
  return width * height;
}

function countSharedVertices(a, b) {
  return a.filter((point) => b.some((candidate) => samePoint(point, candidate, 0.05))).length;
}

function canonicalizeWalls(walls) {
  const points = walls.flatMap((wall) => [wall.start, wall.end]);
  const pointIndices = new Map(points.map((point, index) => [point, index]));
  const parents = points.map((_, index) => index);

  function find(index) {
    if (parents[index] !== index) {
      parents[index] = find(parents[index]);
    }
    return parents[index];
  }

  function union(a, b) {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return;
    parents[rootB] = rootA;
  }

  for (let index = 0; index < points.length; index += 1) {
    for (let candidateIndex = index + 1; candidateIndex < points.length; candidateIndex += 1) {
      if (pointDistance(points[index], points[candidateIndex]) < VERTEX_MERGE_TOLERANCE) {
        union(index, candidateIndex);
      }
    }
  }

  const clusters = new Map();
  points.forEach((point, index) => {
    const root = find(index);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root).push(point);
  });

  const representatives = new Map();
  clusters.forEach((members, root) => {
    let best = members[0];
    let bestScore = Infinity;
    members.forEach((candidate) => {
      const score = members.reduce((sum, member) => sum + pointDistance(candidate, member), 0);
      if (score < bestScore) {
        best = candidate;
        bestScore = score;
      }
    });
    representatives.set(root, { x: best.x, y: best.y });
  });

  return walls
    .map((wall) => {
      const startIndex = pointIndices.get(wall.start);
      const endIndex = pointIndices.get(wall.end);
      const start = startIndex === undefined ? null : representatives.get(find(startIndex));
      const end = endIndex === undefined ? null : representatives.get(find(endIndex));
      if (!start || !end || pointDistance(start, end) < EPSILON) return null;
      return {
        ...wall,
        start: { x: start.x, y: start.y },
        end: { x: end.x, y: end.y },
      };
    })
    .filter(Boolean);
}

function buildAdjacency(walls) {
  const adjacency = new Map();
  const nodes = new Map();

  for (const wall of canonicalizeWalls(walls)) {
    const startKey = pointKey(wall.start);
    const endKey = pointKey(wall.end);
    nodes.set(startKey, wall.start);
    nodes.set(endKey, wall.end);
    const entries = [
      { from: startKey, to: endKey, angle: angleBetween(wall.start, wall.end) },
      { from: endKey, to: startKey, angle: angleBetween(wall.end, wall.start) },
    ];
    entries.forEach((entry) => {
      adjacency.set(entry.from, [...(adjacency.get(entry.from) || []), entry]);
    });
  }

  return { adjacency, nodes };
}

function chooseNextHalfEdge(fromKey, toKey, adjacency) {
  const candidates = adjacency.get(toKey) || [];
  if (!candidates.length) return null;
  const pool = candidates.filter((candidate) => candidate.to !== fromKey);
  const outgoing = pool.length ? pool : candidates;
  const incoming = candidates.find((candidate) => candidate.to === fromKey);
  const incomingAngle = incoming ? normalizeAngle(incoming.angle + Math.PI) : 0;

  let best = null;
  let bestTurn = Infinity;
  let fallback = null;
  let fallbackTurn = Infinity;

  for (const candidate of outgoing) {
    const turn = normalizeAngle(candidate.angle - incomingAngle);
    if (turn > EPSILON && turn < bestTurn) {
      best = candidate;
      bestTurn = turn;
    }
    if (turn < fallbackTurn) {
      fallback = candidate;
      fallbackTurn = turn;
    }
  }

  return best || fallback;
}

function traceFace(startEdge, adjacency, nodes, maxSteps) {
  const polygonKeys = [];
  let fromKey = startEdge.from;
  let toKey = startEdge.to;

  for (let step = 0; step < maxSteps; step += 1) {
    polygonKeys.push(fromKey);
    const next = chooseNextHalfEdge(fromKey, toKey, adjacency);
    if (!next) return null;
    fromKey = toKey;
    toKey = next.to;
    if (fromKey === startEdge.from && toKey === startEdge.to) {
      return polygonKeys;
    }
  }

  return null;
}

function createDetectedRoom(points, index) {
  const polygon = simplifyPolygon(points);
  const area = polygonArea(polygon);
  const centroid = polygonCentroid(polygon);
  return {
    id: uid("room"),
    name: `房间${index + 1}`,
    polygon,
    area,
    centroid,
    structuralHeight: DEFAULT_ROOM_HEIGHT,
    finishedHeight: DEFAULT_ROOM_HEIGHT,
  };
}

export function detectRooms(walls) {
  if (walls.length < 3) return [];
  const { adjacency, nodes } = buildAdjacency(walls);
  const directedEdges = [...adjacency.values()].flat();
  const seenFaces = new Set();
  const rooms = [];
  const maxSteps = directedEdges.length + 2;

  for (const edge of directedEdges) {
    const polygonKeys = traceFace(edge, adjacency, nodes, maxSteps);
    if (!polygonKeys || polygonKeys.length < 3) continue;
    const canonicalKey = rotateToCanonical(polygonKeys);
    if (seenFaces.has(canonicalKey)) continue;
    seenFaces.add(canonicalKey);
    const polygon = polygonKeys.map((key) => nodes.get(key));
    if (signedPolygonArea(polygon) <= EPSILON) continue;
    const room = createDetectedRoom(polygon, rooms.length);
    if (room.area < MIN_ROOM_AREA) continue;
    rooms.push(room);
  }

  return rooms
    .sort((a, b) => {
      if (Math.abs(a.centroid.y - b.centroid.y) > EPSILON) return a.centroid.y - b.centroid.y;
      return a.centroid.x - b.centroid.x;
    })
    .map((room, index) => ({
      id: room.id,
      name: `房间${index + 1}`,
      polygon: room.polygon,
      area: room.area,
      structuralHeight: room.structuralHeight,
      finishedHeight: room.finishedHeight,
    }));
}

function roomSimilarity(previousRoom, nextRoom) {
  const previousBounds = polygonBounds(previousRoom.polygon);
  const nextBounds = polygonBounds(nextRoom.polygon);
  const overlap = intersectionArea(previousBounds, nextBounds);
  const previousArea = Math.max(previousRoom.area || polygonArea(previousRoom.polygon), MIN_ROOM_AREA);
  const nextArea = Math.max(nextRoom.area || polygonArea(nextRoom.polygon), MIN_ROOM_AREA);
  const overlapScore = overlap / Math.max(previousArea, nextArea, EPSILON);
  const sharedVertexScore = countSharedVertices(previousRoom.polygon, nextRoom.polygon)
    / Math.max(previousRoom.polygon.length, nextRoom.polygon.length, 1);
  const areaScore = 1 - Math.min(Math.abs(previousArea - nextArea) / Math.max(previousArea, nextArea, 1), 1);
  return (overlapScore * 6) + (sharedVertexScore * 3) + areaScore;
}

export function preserveRoomMetadata(previousRooms, nextRooms) {
  const rankedMatches = [];
  previousRooms.forEach((previousRoom) => {
    nextRooms.forEach((nextRoom) => {
      rankedMatches.push({
        previousRoom,
        nextRoom,
        score: roomSimilarity(previousRoom, nextRoom),
      });
    });
  });

  const usedPrevious = new Set();
  const usedNext = new Set();
  const matchedRooms = new Map();

  rankedMatches
    .sort((a, b) => b.score - a.score)
    .forEach(({ previousRoom, nextRoom, score }) => {
      if (score < ROOM_MATCH_THRESHOLD) return;
      if (usedPrevious.has(previousRoom.id) || usedNext.has(nextRoom.id)) return;
      usedPrevious.add(previousRoom.id);
      usedNext.add(nextRoom.id);
      matchedRooms.set(nextRoom.id, previousRoom);
    });

  return nextRooms.map((room) => {
    const previousRoom = matchedRooms.get(room.id);
    if (!previousRoom) return room;
    const floorMaterialId = previousRoom.floorMaterialId || room.floorMaterialId;
    return {
      ...room,
      id: previousRoom.id,
      name: previousRoom.name || room.name,
      ...(floorMaterialId ? { floorMaterialId } : {}),
      structuralHeight: Number.isFinite(previousRoom.structuralHeight)
        ? previousRoom.structuralHeight
        : room.structuralHeight,
      finishedHeight: Number.isFinite(previousRoom.finishedHeight)
        ? previousRoom.finishedHeight
        : (Number.isFinite(previousRoom.structuralHeight) ? previousRoom.structuralHeight : room.finishedHeight),
    };
  });
}
