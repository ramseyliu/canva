import { ProjectActions, State } from "./state.js";
import {
  clamp,
  distance,
  formatArea,
  formatMeters,
  nearestPoint,
  numberRange,
  polygonCentroid,
  projectPointToSegment,
  roundMetersToFiveCm,
  snapToAxis,
  toPixels,
  uid,
} from "./utils.js";
import { setStatus } from "./ui.js";
import { getFurnitureModel } from "./catalog.js";

const OPENING_DRAG_POSITION_MIN = 0.05;
const OPENING_DRAG_POSITION_MAX = 0.95;

function collectWallPoints(walls) {
  return walls.flatMap((wall) => [wall.start, wall.end]);
}

function getFurniturePlanAppearance(item, selected) {
  const model = getFurnitureModel(item.modelId);
  const shape = item.shape || model?.shape || "";
  if (selected) {
    return { fill: "rgba(200,169,110,0.32)", stroke: "#c8a96e" };
  }
  if (shape === "component-door") {
    return { fill: "rgba(154,107,69,0.22)", stroke: "#9a6b45" };
  }
  if (shape === "component-window") {
    return { fill: "rgba(127,181,200,0.18)", stroke: "#7fb5c8" };
  }
  return { fill: "rgba(126,184,200,0.22)", stroke: "#7eb8c8" };
}

function getOpeningWorldCenter(wall, opening) {
  return {
    x: wall.start.x + (wall.end.x - wall.start.x) * opening.position,
    y: wall.start.y + (wall.end.y - wall.start.y) * opening.position,
  };
}

function getOpeningEndpoints(wall, opening) {
  const wallLength = distance(wall.start, wall.end);
  const halfRatio = (opening.width / wallLength) / 2;
  const startT = clamp(opening.position - halfRatio, 0.02, 0.98);
  const endT = clamp(opening.position + halfRatio, 0.02, 0.98);
  return [
    {
      x: wall.start.x + (wall.end.x - wall.start.x) * startT,
      y: wall.start.y + (wall.end.y - wall.start.y) * startT,
    },
    {
      x: wall.start.x + (wall.end.x - wall.start.x) * endT,
      y: wall.start.y + (wall.end.y - wall.start.y) * endT,
    },
  ];
}

function normalizeSourceColorHex(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}

function hexToRgba(hex, alpha) {
  const source = normalizeSourceColorHex(hex);
  if (!source) return null;
  const value = Number.parseInt(source.slice(1), 16);
  const red = (value >> 16) & 255;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return `rgba(${red},${green},${blue},${alpha})`;
}

function isEditableTarget(target) {
  return target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
    || target?.isContentEditable;
}

export function createEditor2D() {
  const WALL_HANDLE_NAME = "wall-handle";
  const BEAM_HANDLE_NAME = "beam-endpoint-handle";
  const FLOOR_ZONE_HANDLE_NAME = "floor-zone-handle";
  const DELETE_DRAG_THRESHOLD = 8;
  const TOUCH_NAVIGATION_THRESHOLD = 8;
  const FLOOR_ZONE_CLOSE_THRESHOLD = 14;
  const DELETE_HIGHLIGHT_STROKE = "#d86f52";
  const DELETE_HIGHLIGHT_FILL = "rgba(216,111,82,0.12)";
  const FLOOR_ZONE_STROKE = "#e7b560";
  const FLOOR_ZONE_SELECTED_STROKE = "#f3df9d";
  const BEAM_COLOR = "#d45454";
  const container = document.getElementById("editor-2d");
  const stage = new Konva.Stage({
    container: "editor-2d",
    width: container.clientWidth,
    height: container.clientHeight,
  });

  const gridLayer = new Konva.Layer({ listening: false });
  const roomLayer = new Konva.Layer();
  const furnitureLayer = new Konva.Layer();
  const wallLayer = new Konva.Layer();
  const openingLayer = new Konva.Layer();
  const overlayLayer = new Konva.Layer();
  const measureLayer = new Konva.Layer();

  stage.add(gridLayer);
  stage.add(roomLayer);
  stage.add(furnitureLayer);
  stage.add(wallLayer);
  stage.add(openingLayer);
  stage.add(overlayLayer);
  stage.add(measureLayer);

  let draggingHandle = null;
  let draggingWall = null;
  let draggingBeam = null;
  let draggingOpening = null;
  let draggingFloorZoneVertex = null;
  let draggingFurnitureId = null;
  let draggingFurnitureHistoryRecorded = false;
  let hoveredDimensionTarget = null;
  let hoverSnapCircle = null;
  let floorZoneDraftHoverPoint = null;
  let measureHoverPoint = null;
  const measurements = [];
  const floorZoneDraftPoints = [];
  let measureDraftPoints = [];
  let pendingAngleMeasurementId = null;
  const deleteState = {
    armedTarget: null,
    armedBatch: null,
    gesture: null,
  };
  const interactionState = {
    keyboard: {
      spacePressed: false,
    },
    mousePan: {
      active: false,
      previousPointer: null,
    },
    touch: {
      pointers: new Map(),
      gesture: null,
    },
  };
  const wallDrawingActions = document.getElementById("wall-drawing-actions");
  const finishWallButton = document.getElementById("finish-wall-btn");
  const cancelWallButton = document.getElementById("cancel-wall-btn");
  const floorZoneDrawingActions = document.getElementById("floor-zone-drawing-actions");
  const finishFloorZoneButton = document.getElementById("finish-floor-zone-btn");
  const cancelFloorZoneButton = document.getElementById("cancel-floor-zone-btn");

  function cloneWorldPoint(point) {
    return {
      x: Number(point.x.toFixed(3)),
      y: Number(point.y.toFixed(3)),
    };
  }

  function worldPointsEqual(a, b) {
    const first = cloneWorldPoint(a);
    const second = cloneWorldPoint(b);
    return first.x === second.x && first.y === second.y;
  }

  function getMeasurementById(id) {
    return measurements.find((annotation) => annotation.id === id) || null;
  }

  function cloneScreenPoint(point) {
    return {
      x: Number(point.x.toFixed(2)),
      y: Number(point.y.toFixed(2)),
    };
  }

  function getDeleteLabel(kind) {
    if (kind === "wall") return "墙体";
    if (kind === "beam") return "梁";
    if (kind === "opening") return "开口";
    if (kind === "light") return "灯光";
    if (kind === "furniture") return "家具";
    if (kind === "room") return "房间";
    if (kind === "floorZone") return "地板区";
    return "对象";
  }

  function normalizeDeleteRect(start, end) {
    return {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    };
  }

  function pointInDeleteRect(point, rect) {
    return point.x >= rect.x
      && point.x <= rect.x + rect.width
      && point.y >= rect.y
      && point.y <= rect.y + rect.height;
  }

  function rectsIntersect(a, b) {
    return a.x <= b.x + b.width
      && a.x + a.width >= b.x
      && a.y <= b.y + b.height
      && a.y + a.height >= b.y;
  }

  function getMeasurementAngleDegrees(annotation) {
    if (annotation.points.length < 3) return null;
    const [start, pivot, end] = annotation.points;
    const ax = start.x - pivot.x;
    const ay = start.y - pivot.y;
    const bx = end.x - pivot.x;
    const by = end.y - pivot.y;
    const aLength = Math.hypot(ax, ay);
    const bLength = Math.hypot(bx, by);
    if (!aLength || !bLength) return null;
    const dot = clamp((ax * bx + ay * by) / (aLength * bLength), -1, 1);
    return Math.round(Math.acos(dot) * (180 / Math.PI));
  }

  function describeMeasurement(annotation) {
    const angleDegrees = getMeasurementAngleDegrees(annotation);
    return {
      id: annotation.id,
      points: annotation.points.map(cloneWorldPoint),
      distanceLabel: formatMeters(distance(annotation.points[0], annotation.points[1])),
      angleDegrees,
      angleLabel: angleDegrees === null ? null : `${angleDegrees}°`,
    };
  }

  function clearMeasurementDraft() {
    measureDraftPoints = [];
    pendingAngleMeasurementId = null;
    measureHoverPoint = null;
    renderMeasurements();
  }

  function isWallHandleTarget(target) {
    return target !== stage && typeof target?.hasName === "function" && target.hasName(WALL_HANDLE_NAME);
  }

  function isSameHoveredDimensionTarget(a, b) {
    return (a?.kind || null) === (b?.kind || null)
      && (a?.id || null) === (b?.id || null);
  }

  function setHoveredDimensionTarget(target) {
    const nextTarget = target?.kind && target?.id ? { kind: target.kind, id: target.id } : null;
    if (isSameHoveredDimensionTarget(hoveredDimensionTarget, nextTarget)) return;
    hoveredDimensionTarget = nextTarget;
    renderWalls();
    renderOpenings();
  }

  function clearHoveredDimension() {
    setHoveredDimensionTarget(null);
  }

  function resize() {
    stage.width(container.clientWidth);
    stage.height(container.clientHeight);
    drawGrid();
    render();
  }

  function worldToScreen(point) {
    const view2d = State.getState().project.view2d;
    return {
      x: stage.width() / 2 + view2d.pan.x + point.x * toPixels(1) * view2d.zoom,
      y: stage.height() / 2 + view2d.pan.y - point.y * toPixels(1) * view2d.zoom,
    };
  }

  function screenToWorld(point) {
    const view2d = State.getState().project.view2d;
    return {
      x: (point.x - stage.width() / 2 - view2d.pan.x) / (toPixels(1) * view2d.zoom),
      y: -(point.y - stage.height() / 2 - view2d.pan.y) / (toPixels(1) * view2d.zoom),
    };
  }

  function drawGrid() {
    gridLayer.destroyChildren();
    const step = 25 * State.getState().project.view2d.zoom;
    for (let x = 0; x < stage.width(); x += step) {
      gridLayer.add(new Konva.Line({
        points: [x, 0, x, stage.height()],
        stroke: x % (step * 4) === 0 ? "rgba(255,255,255,0.08)" : "rgba(255,255,255,0.04)",
        strokeWidth: 1,
      }));
    }
    for (let y = 0; y < stage.height(); y += step) {
      gridLayer.add(new Konva.Line({
        points: [0, y, stage.width(), y],
        stroke: y % (step * 4) === 0 ? "rgba(255,255,255,0.08)" : "rgba(255,255,255,0.04)",
        strokeWidth: 1,
      }));
    }
    gridLayer.batchDraw();
  }

  function setSelection(selection) {
    hoveredDimensionTarget = null;
    State.select(selection, "selection:changed");
    render();
  }

  function deleteEntityExists(target) {
    const state = State.getState();
    if (!target) return false;
    if (target.kind === "wall") {
      return state.project.floorplan.walls.some((wall) => wall.id === target.id);
    }
    if (target.kind === "beam") {
      return state.project.floorplan.beams.some((beam) => beam.id === target.id);
    }
    if (target.kind === "opening") {
      return state.project.floorplan.openings.some((opening) => opening.id === target.id);
    }
    if (target.kind === "furniture") {
      return state.project.furniture.some((item) => item.id === target.id);
    }
    if (target.kind === "light") {
      return state.project.lights.some((light) => light.id === target.id);
    }
    if (target.kind === "room") {
      return state.project.floorplan.rooms.some((room) => room.id === target.id);
    }
    if (target.kind === "floorZone") {
      return state.project.floorplan.floorZones.some((zone) => zone.id === target.id);
    }
    return false;
  }

  function syncDeleteStateWithProject() {
    if (deleteState.armedTarget && !deleteEntityExists(deleteState.armedTarget)) {
      deleteState.armedTarget = null;
    }
    if (deleteState.armedBatch) {
      deleteState.armedBatch.targets = deleteState.armedBatch.targets.filter(deleteEntityExists);
      if (!deleteState.armedBatch.targets.length) {
        deleteState.armedBatch = null;
      }
    }
  }

  function clearDeleteState() {
    deleteState.armedTarget = null;
    deleteState.armedBatch = null;
    deleteState.gesture = null;
  }

  function getScreenPointFromEvent(evt) {
    const rect = stage.container().getBoundingClientRect();
    return {
      x: evt.clientX - rect.left,
      y: evt.clientY - rect.top,
    };
  }

  function updateEditorCursor() {
    const cursor = interactionState.mousePan.active
      || draggingHandle
      || draggingWall
      || draggingBeam
      || draggingOpening
      || draggingFloorZoneVertex
      || draggingFurnitureId
      ? "grabbing"
      : State.getState().currentTool === "pan"
        ? "grab"
        : State.getState().currentTool === "floorZone"
          ? "crosshair"
          : State.getState().currentTool === "beam"
            ? "crosshair"
            : "";
    stage.container().style.cursor = cursor;
  }

  function startMousePan(pointer) {
    interactionState.mousePan.active = true;
    interactionState.mousePan.previousPointer = pointer;
    updateEditorCursor();
  }

  function clearMousePanState() {
    interactionState.mousePan.active = false;
    interactionState.mousePan.previousPointer = null;
    updateEditorCursor();
  }

  function clearTouchDragTargets() {
    draggingHandle = null;
    draggingWall = null;
    draggingBeam = null;
    draggingOpening = null;
    draggingFloorZoneVertex = null;
    draggingFurnitureId = null;
    draggingFurnitureHistoryRecorded = false;
  }

  function clearDragTargets() {
    draggingHandle = null;
    draggingWall = null;
    draggingBeam = null;
    draggingOpening = null;
    draggingFloorZoneVertex = null;
    draggingFurnitureId = null;
    draggingFurnitureHistoryRecorded = false;
    updateEditorCursor();
  }

  function clearTouchGesture() {
    interactionState.touch.gesture = null;
  }

  function clearTouchState({ clearPointers = true } = {}) {
    if (clearPointers) {
      interactionState.touch.pointers.clear();
    }
    clearTouchGesture();
  }

  function clearInteractionState({ clearTouchPointers = true } = {}) {
    clearMousePanState();
    clearTouchState({ clearPointers: clearTouchPointers });
  }

  function syncWallDrawingActions() {
    if (!wallDrawingActions) return;
    const drawing = State.getState().drawing;
    wallDrawingActions.classList.toggle("hidden", !(State.getState().currentTool === "wall" && drawing.active));
  }

  function syncFloorZoneDrawingActions() {
    if (!floorZoneDrawingActions) return;
    const visible = State.getState().currentTool === "floorZone" && floorZoneDraftPoints.length > 0;
    floorZoneDrawingActions.classList.toggle("hidden", !visible);
    if (finishFloorZoneButton) {
      finishFloorZoneButton.disabled = floorZoneDraftPoints.length < 3;
    }
  }

  function finishDrawingSequence() {
    const { drawing } = State.getState();
    if (drawing.active && drawing.start && drawing.current) {
      commitWall(drawing.start, drawing.current);
    }
    stopDrawingSequence();
    renderOverlay();
  }

  function cancelDrawingSequence() {
    stopDrawingSequence();
    renderOverlay();
  }

  function clearFloorZoneDraft(statusMessage = null) {
    floorZoneDraftPoints.splice(0, floorZoneDraftPoints.length);
    floorZoneDraftHoverPoint = null;
    syncFloorZoneDrawingActions();
    renderOverlay();
    if (statusMessage) {
      setStatus(statusMessage);
    }
  }

  function commitFloorZoneDraft() {
    if (floorZoneDraftPoints.length < 3) {
      setStatus("至少点击 3 个点创建地板区");
      syncFloorZoneDrawingActions();
      return;
    }
    const floorZones = State.getState().project.floorplan.floorZones;
    const floorZone = {
      id: uid("floor-zone"),
      roomId: null,
      polygon: floorZoneDraftPoints.map(cloneWorldPoint),
      floorMaterialId: null,
      name: `地板区 ${floorZones.length + 1}`,
      source: "manual",
    };
    floorZoneDraftPoints.splice(0, floorZoneDraftPoints.length);
    floorZoneDraftHoverPoint = null;
    State.dispatch({
      type: "ADD_FLOOR_ZONE",
      floorZone,
      topic: "floorplan:changed",
      recordHistory: true,
    });
    syncFloorZoneDrawingActions();
    setStatus("已创建地板区，可选择并拖动顶点调整");
  }

  function cancelFloorZoneDraft(statusMessage = "地板区绘制已取消") {
    clearFloorZoneDraft(floorZoneDraftPoints.length ? statusMessage : null);
  }

  function isNearFloorZoneStart(point) {
    if (floorZoneDraftPoints.length < 3) return false;
    const start = worldToScreen(floorZoneDraftPoints[0]);
    const candidate = worldToScreen(point);
    return Math.hypot(candidate.x - start.x, candidate.y - start.y) <= FLOOR_ZONE_CLOSE_THRESHOLD;
  }

  function addFloorZonePoint(point) {
    const nextPoint = cloneWorldPoint(point);
    if (isNearFloorZoneStart(nextPoint)) {
      commitFloorZoneDraft();
      return;
    }
    const previousPoint = floorZoneDraftPoints[floorZoneDraftPoints.length - 1];
    if (previousPoint && distance(previousPoint, nextPoint) < 0.03) return;
    floorZoneDraftPoints.push(nextPoint);
    floorZoneDraftHoverPoint = nextPoint;
    setSelection(null);
    renderOverlay();
    setStatus(floorZoneDraftPoints.length < 3
      ? "继续点击添加地板区顶点，至少需要 3 个点"
      : "点击起点附近或下方完成按钮创建地板区");
  }

  function commitWall(start, end) {
    if (distance(start, end) < 0.2) return;
    State.dispatch({
      type: "ADD_WALL",
      wall: {
        id: uid("wall"),
        start,
        end,
        thickness: 0.24,
        height: 2.8,
      },
      topic: "floorplan:changed",
      recordHistory: true,
    });
  }

  function resolveSnappedWorldPoint(candidateWorldPoint) {
    const snappedAxisPoint = State.getState().drawing.start
      ? snapToAxis(State.getState().drawing.start, candidateWorldPoint)
      : candidateWorldPoint;
    const snappedLength = State.getState().drawing.start
      ? (() => {
          const dx = snappedAxisPoint.x - State.getState().drawing.start.x;
          const dy = snappedAxisPoint.y - State.getState().drawing.start.y;
          const length = roundMetersToFiveCm(Math.hypot(dx, dy));
          const angle = Math.atan2(dy, dx);
          return {
            x: State.getState().drawing.start.x + Math.cos(angle) * length,
            y: State.getState().drawing.start.y + Math.sin(angle) * length,
          };
        })()
      : snappedAxisPoint;
    const wallPoints = collectWallPoints(State.getState().project.floorplan.walls);
    const screenPoints = wallPoints.map((point) => ({ source: point, ...worldToScreen(point) }));
    const maybeSnap = nearestPoint(screenPoints, worldToScreen(snappedLength), 10);
    State.runtimePatch((state) => {
      state.hoveredSnapPoint = maybeSnap ? maybeSnap.source : null;
    }, "hover:snap");
    return maybeSnap ? maybeSnap.source : snappedLength;
  }

  function findWallAtWorld(worldPoint, thresholdPx = 26) {
    const walls = State.getState().project.floorplan.walls;
    let best = null;
    const worldScreen = worldToScreen(worldPoint);
    for (const wall of walls) {
      const projection = projectPointToSegment(worldPoint, wall.start, wall.end);
      const projectedScreen = worldToScreen(projection.point);
      const screenDistance = Math.hypot(projectedScreen.x - worldScreen.x, projectedScreen.y - worldScreen.y);
      if (screenDistance <= thresholdPx && (!best || screenDistance < best.screenDistance)) {
        best = { wall, projection, screenDistance };
      }
    }
    return best;
  }

  function findBeamAtWorld(worldPoint, thresholdPx = 26) {
    const { beams = [] } = State.getState().project.floorplan;
    const zoom = State.getState().project.view2d.zoom;
    const worldScreen = worldToScreen(worldPoint);
    let best = null;
    for (const beam of beams) {
      const projection = projectPointToSegment(worldPoint, beam.start, beam.end);
      const projectedScreen = worldToScreen(projection.point);
      const screenDistance = Math.hypot(projectedScreen.x - worldScreen.x, projectedScreen.y - worldScreen.y);
      const widthMeters = beam.width ?? beam.thickness ?? 0.3;
      const widthPx = Math.max(widthMeters * toPixels(1) * zoom, 1);
      const hitThreshold = Math.max(thresholdPx, (widthPx / 2) + 10);
      if (screenDistance <= hitThreshold && (!best || screenDistance < best.screenDistance)) {
        best = { beam, projection, screenDistance };
      }
    }
    return best;
  }

  function canShowHoverDimension() {
    const { currentTool, drawing } = State.getState();
    return currentTool === "select"
      && !drawing.active
      && !draggingHandle
      && !draggingWall
      && !draggingBeam
      && !draggingOpening
      && !draggingFloorZoneVertex
      && !draggingFurnitureId
      && !interactionState.mousePan.active;
  }

  function updateHoveredDimension(pointer) {
    if (!canShowHoverDimension()) {
      clearHoveredDimension();
      return;
    }
    const worldPoint = screenToWorld(pointer);
    const beamHit = findBeamAtWorld(worldPoint);
    if (beamHit) {
      setHoveredDimensionTarget({ kind: "beam", id: beamHit.beam.id });
      return;
    }
    const openingHit = findOpeningAtWorld(worldPoint);
    if (openingHit) {
      setHoveredDimensionTarget({ kind: "opening", id: openingHit.opening.id });
      return;
    }
    const wallHit = findWallAtWorld(worldPoint);
    setHoveredDimensionTarget(wallHit ? { kind: "wall", id: wallHit.wall.id } : null);
  }

  function findOpeningAtWorld(worldPoint, thresholdPx = 22) {
    const openings = State.getState().project.floorplan.openings;
    const wallsById = new Map(State.getState().project.floorplan.walls.map((wall) => [wall.id, wall]));
    const worldScreen = worldToScreen(worldPoint);
    let best = null;
    for (const opening of openings) {
      const wall = wallsById.get(opening.wallId);
      if (!wall) continue;
      const [a, b] = getOpeningEndpoints(wall, opening);
      const projection = projectPointToSegment(worldPoint, a, b);
      const projectedScreen = worldToScreen(projection.point);
      const screenDistance = Math.hypot(projectedScreen.x - worldScreen.x, projectedScreen.y - worldScreen.y);
      if (screenDistance <= thresholdPx && (!best || screenDistance < best.screenDistance)) {
        best = { opening, wall, projection, screenDistance };
      }
    }
    return best;
  }

  function addOpeningAt(worldPoint) {
    const hit = findWallAtWorld(worldPoint);
    if (!hit) {
      setStatus("请点击墙体添加开口");
      return;
    }
    State.dispatch({
      type: "ADD_OPENING",
      opening: {
        id: uid("opening"),
        wallId: hit.wall.id,
        position: clamp(hit.projection.t, 0.12, 0.88),
        width: 1.2,
        height: 2.1,
        baseHeight: 0,
      },
      topic: "openings:changed",
      recordHistory: true,
    });
    setStatus("开口已放置，可在右侧调参数");
  }

  function getDeleteEntityFromNode(node) {
    let current = node;
    while (current && current !== stage) {
      const kind = typeof current.getAttr === "function" ? current.getAttr("deleteKind") : null;
      const id = typeof current.getAttr === "function" ? current.getAttr("deleteId") : null;
      if (kind && id) {
        return { kind, id };
      }
      current = typeof current.getParent === "function" ? current.getParent() : null;
    }
    return null;
  }

  function findDeleteNode(target) {
    const layers = [wallLayer, openingLayer, furnitureLayer, roomLayer];
    for (const layer of layers) {
      const node = layer.children.find((entry) => (
        typeof entry.getAttr === "function"
        && entry.getAttr("deleteKind") === target.kind
        && entry.getAttr("deleteId") === target.id
      ));
      if (node) return node;
    }
    return null;
  }

  function getDeleteHighlightRect(target) {
    const node = findDeleteNode(target);
    if (!node) return null;
    const bounds = node.getClientRect();
    return {
      x: bounds.x - 6,
      y: bounds.y - 6,
      width: bounds.width + 12,
      height: bounds.height + 12,
    };
  }

  function drawDeleteHighlightRect(rect) {
    overlayLayer.add(new Konva.Rect({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      stroke: DELETE_HIGHLIGHT_STROKE,
      strokeWidth: 2,
      fill: DELETE_HIGHLIGHT_FILL,
      cornerRadius: 6,
      listening: false,
    }));
  }

  function getDeleteMarqueeTargets(rect) {
    const targets = [];
    const seen = new Set();
    [wallLayer, openingLayer, furnitureLayer].forEach((layer) => {
      layer.children.forEach((node) => {
        if (typeof node.getAttr !== "function") return;
        const kind = node.getAttr("deleteKind");
        const id = node.getAttr("deleteId");
        if (!kind || !id) return;
        const key = `${kind}:${id}`;
        if (seen.has(key)) return;
        if (rectsIntersect(rect, node.getClientRect())) {
          seen.add(key);
          targets.push({ kind, id });
        }
      });
    });
    return targets;
  }

  function resolveDeleteTarget(eventTarget) {
    const target = getDeleteEntityFromNode(eventTarget);
    if (!target) return null;
    if (target.kind === "room") return target;
    if (!deleteEntityExists(target)) return null;
    return target;
  }

  function dispatchDeleteTarget(target) {
    if (!target) return false;
    if (target.kind === "room") {
      setStatus("房间为派生对象，不能直接删除，请删除边界墙或地板区");
      return true;
    }
    if (!deleteEntityExists(target)) return false;
    if (target.kind === "wall") {
      State.dispatch({ type: "DELETE_WALL", id: target.id, topic: "floorplan:changed", recordHistory: true });
      return true;
    } else if (target.kind === "beam") {
      State.dispatch({ type: "DELETE_BEAM", id: target.id, topic: "floorplan:changed", recordHistory: true });
      return true;
    } else if (target.kind === "opening") {
      State.dispatch({ type: "DELETE_OPENING", id: target.id, topic: ["openings:changed", "selection:changed"], recordHistory: true });
      return true;
    } else if (target.kind === "furniture") {
      State.dispatch({ type: "DELETE_FURNITURE", id: target.id, topic: "furniture:changed", recordHistory: true });
      return true;
    } else if (target.kind === "light") {
      State.dispatch({ type: "DELETE_LIGHT", id: target.id, topic: "lights:changed", recordHistory: true });
      return true;
    } else if (target.kind === "floorZone") {
      State.dispatch({ type: "DELETE_FLOOR_ZONE", id: target.id, topic: "floorplan:changed", recordHistory: true });
      return true;
    }
    return false;
  }

  function confirmDeleteTarget(target) {
    clearDeleteState();
    renderOverlay();
    if (target?.kind === "room") {
      setStatus("房间为派生对象，不能直接删除，请删除边界墙或地板区");
      return;
    }
    if (!dispatchDeleteTarget(target)) return;
    setStatus(`已删除${getDeleteLabel(target.kind)}`);
  }

  function confirmDeleteBatch(targets) {
    const wallIds = new Set(targets.filter((target) => target.kind === "wall").map((target) => target.id));
    const beamIds = targets
      .filter((target) => target.kind === "beam")
      .map((target) => target.id);
    const openingIds = [];
    targets
      .filter((target) => target.kind === "opening")
      .forEach((target) => {
        const opening = State.getState().project.floorplan.openings.find((entry) => entry.id === target.id);
        if (opening && !wallIds.has(opening.wallId)) {
          openingIds.push(target.id);
        }
      });
    const furnitureIds = targets
      .filter((target) => target.kind === "furniture")
      .map((target) => target.id);
    const total = wallIds.size + beamIds.length + openingIds.length + furnitureIds.length;
    clearDeleteState();
    renderOverlay();
    if (!total) {
      setStatus("框选内没有可删除对象");
      return;
    }
    if (total === 1) {
      const singleTarget = wallIds.size
        ? { kind: "wall", id: [...wallIds][0] }
        : beamIds.length
          ? { kind: "beam", id: beamIds[0] }
          : openingIds.length
            ? { kind: "opening", id: openingIds[0] }
            : { kind: "furniture", id: furnitureIds[0] };
      confirmDeleteTarget(singleTarget);
      return;
    }
    const topics = [];
    if (wallIds.size || beamIds.length) topics.push("floorplan:changed");
    if (!wallIds.size && openingIds.length) topics.push("openings:changed");
    if (furnitureIds.length) topics.push("furniture:changed");
    State.dispatch({
      type: "DELETE_BATCH",
      wallIds: [...wallIds],
      beamIds,
      openingIds,
      furnitureIds,
      topic: topics,
      recordHistory: true,
    });
    setStatus(`已删除 ${total} 个对象`);
  }

  function armDeleteTarget(target) {
    clearDeleteState();
    deleteState.armedTarget = target;
    renderOverlay();
    if (target.kind === "room") {
      setStatus("房间为派生对象，不能直接删除，请删除边界墙或地板区");
      return;
    }
    setStatus(`已准备删除${getDeleteLabel(target.kind)}，再次点击确认，按 Esc 取消`);
  }

  function armDeleteBatch(rect, targets) {
    clearDeleteState();
    deleteState.armedBatch = {
      rect,
      targets,
    };
    renderOverlay();
    setStatus(`已框选 ${targets.length} 个对象，再次点击框内确认，按 Esc 取消`);
  }

  function renderOverlay() {
    overlayLayer.destroyChildren();
    syncDeleteStateWithProject();
    const { currentTool, drawing, hoveredSnapPoint } = State.getState();
    syncWallDrawingActions();
    syncFloorZoneDrawingActions();

    if (hoveredSnapPoint) {
      const snapPoint = worldToScreen(hoveredSnapPoint);
      hoverSnapCircle = new Konva.Circle({
        x: snapPoint.x,
        y: snapPoint.y,
        radius: 8,
        fill: "rgba(200,169,110,0.15)",
        stroke: "#c8a96e",
        strokeWidth: 2,
        listening: false,
      });
      overlayLayer.add(hoverSnapCircle);
    }

    if (drawing.active && drawing.start && drawing.current) {
      const start = worldToScreen(drawing.start);
      const current = worldToScreen(drawing.current);
      const isBeamPreview = currentTool === "beam";
      overlayLayer.add(new Konva.Line({
        points: [start.x, start.y, current.x, current.y],
        stroke: isBeamPreview ? "rgba(212,84,84,0.95)" : "rgba(126,184,200,0.95)",
        strokeWidth: isBeamPreview ? 5 : 8,
        dash: isBeamPreview ? [10, 7] : undefined,
        lineCap: "round",
      }));
      overlayLayer.add(new Konva.Circle({ x: start.x, y: start.y, radius: 6, fill: isBeamPreview ? BEAM_COLOR : "#7eb8c8" }));
      overlayLayer.add(new Konva.Text({
        x: (start.x + current.x) / 2 - 36,
        y: (start.y + current.y) / 2 - 28,
        text: formatMeters(distance(drawing.start, drawing.current)),
        fontFamily: "SF Mono, Menlo, monospace",
        fontSize: 12,
        fill: "#e8e4dc",
      }));
    }

    if (currentTool === "floorZone" && floorZoneDraftPoints.length) {
      const points = floorZoneDraftPoints.flatMap((point) => {
        const screen = worldToScreen(point);
        return [screen.x, screen.y];
      });
      overlayLayer.add(new Konva.Line({
        points,
        closed: floorZoneDraftPoints.length >= 3,
        fill: floorZoneDraftPoints.length >= 3 ? "rgba(231,181,96,0.16)" : undefined,
        stroke: "rgba(231,181,96,0.95)",
        strokeWidth: 3,
        dash: [8, 6],
        lineJoin: "round",
        listening: false,
      }));
      if (floorZoneDraftHoverPoint) {
        const start = worldToScreen(floorZoneDraftPoints[floorZoneDraftPoints.length - 1]);
        const current = worldToScreen(floorZoneDraftHoverPoint);
        overlayLayer.add(new Konva.Line({
          points: [start.x, start.y, current.x, current.y],
          stroke: "rgba(243,223,157,0.9)",
          strokeWidth: 2,
          dash: [5, 5],
          listening: false,
        }));
      }
      floorZoneDraftPoints.forEach((point, index) => {
        const screen = worldToScreen(point);
        overlayLayer.add(new Konva.Circle({
          x: screen.x,
          y: screen.y,
          radius: index === 0 && floorZoneDraftPoints.length >= 3 ? 8 : 6,
          fill: index === 0 && floorZoneDraftPoints.length >= 3 ? "#f3df9d" : "#0e0e10",
          stroke: FLOOR_ZONE_STROKE,
          strokeWidth: 2,
          listening: false,
        }));
      });
    }

    if (currentTool === "delete") {
      if (deleteState.armedTarget) {
        const rect = getDeleteHighlightRect(deleteState.armedTarget);
        if (rect) drawDeleteHighlightRect(rect);
      }
      if (deleteState.armedBatch) {
        deleteState.armedBatch.targets.forEach((target) => {
          const rect = getDeleteHighlightRect(target);
          if (rect) drawDeleteHighlightRect(rect);
        });
        overlayLayer.add(new Konva.Rect({
          x: deleteState.armedBatch.rect.x,
          y: deleteState.armedBatch.rect.y,
          width: deleteState.armedBatch.rect.width,
          height: deleteState.armedBatch.rect.height,
          stroke: DELETE_HIGHLIGHT_STROKE,
          strokeWidth: 2,
          dash: [10, 6],
          listening: false,
        }));
      } else if (deleteState.gesture?.active) {
        const marqueeRect = normalizeDeleteRect(deleteState.gesture.start, deleteState.gesture.current);
        overlayLayer.add(new Konva.Rect({
          x: marqueeRect.x,
          y: marqueeRect.y,
          width: marqueeRect.width,
          height: marqueeRect.height,
          stroke: DELETE_HIGHLIGHT_STROKE,
          strokeWidth: 2,
          dash: [10, 6],
          fill: "rgba(216,111,82,0.06)",
          listening: false,
        }));
      }
    }

    const selection = State.getPrimarySelection();
    if (currentTool === "select" && selection?.kind === "wall") {
      const selectedWall = State.getState().project.floorplan.walls.find((wall) => wall.id === selection.id);
      if (selectedWall) {
        ["start", "end"].forEach((handleKey) => {
          const handlePoint = worldToScreen(selectedWall[handleKey]);
          const circle = new Konva.Circle({
            x: handlePoint.x,
            y: handlePoint.y,
            radius: 8,
            fill: "#0e0e10",
            stroke: "#c8a96e",
            strokeWidth: 2,
            name: WALL_HANDLE_NAME,
          });
          circle.on("pointerdown", (event) => {
            event.cancelBubble = true;
            draggingHandle = {
              wallId: selectedWall.id,
              key: handleKey,
              anchor: selectedWall[handleKey],
              historyRecorded: false,
            };
          });
          overlayLayer.add(circle);
        });
      }
    }

    if (currentTool === "select" && selection?.kind === "beam") {
      const selectedBeam = State.getState().project.floorplan.beams.find((beam) => beam.id === selection.id);
      if (selectedBeam) {
        ["start", "end"].forEach((handleKey) => {
          const handlePoint = worldToScreen(selectedBeam[handleKey]);
          const circle = new Konva.Circle({
            x: handlePoint.x,
            y: handlePoint.y,
            radius: 8,
            fill: "#0e0e10",
            stroke: BEAM_COLOR,
            strokeWidth: 2,
            name: BEAM_HANDLE_NAME,
            entityKind: "beam-handle",
            entityId: selectedBeam.id,
            handleKey,
          });
          circle.on("pointerdown", (event) => {
            event.cancelBubble = true;
            draggingBeam = {
              id: selectedBeam.id,
              mode: "endpoint",
              key: handleKey,
              historyRecorded: false,
            };
            updateEditorCursor();
          });
          overlayLayer.add(circle);
        });
      }
    }

    if (currentTool === "select" && selection?.kind === "floorZone") {
      const selectedZone = State.getState().project.floorplan.floorZones.find((zone) => zone.id === selection.id);
      if (selectedZone?.polygon?.length >= 3) {
        selectedZone.polygon.forEach((point, index) => {
          const handlePoint = worldToScreen(point);
          const circle = new Konva.Circle({
            x: handlePoint.x,
            y: handlePoint.y,
            radius: 8,
            fill: "#0e0e10",
            stroke: FLOOR_ZONE_SELECTED_STROKE,
            strokeWidth: 2,
            name: FLOOR_ZONE_HANDLE_NAME,
          });
          circle.on("pointerdown", (event) => {
            event.cancelBubble = true;
            draggingFloorZoneVertex = {
              zoneId: selectedZone.id,
              index,
              historyRecorded: false,
            };
          });
          overlayLayer.add(circle);
        });
      }
    }

    overlayLayer.draw();
  }

  function renderMeasurements() {
    measureLayer.destroyChildren();

    measurements.forEach((annotation) => {
      const [startWorld, endWorld, angleWorld] = annotation.points;
      const start = worldToScreen(startWorld);
      const end = worldToScreen(endWorld);
      const group = new Konva.Group();
      const hitLine = new Konva.Line({
        points: [start.x, start.y, end.x, end.y],
        stroke: "rgba(0,0,0,0)",
        strokeWidth: 18,
      });
      const baseLine = new Konva.Line({
        points: [start.x, start.y, end.x, end.y],
        stroke: "#7a7870",
        strokeWidth: 2,
      });
      group.add(hitLine);
      group.add(baseLine);
      [start, end].forEach((point) => {
        group.add(new Konva.Circle({
          x: point.x,
          y: point.y,
          radius: 4,
          fill: "#1a1a1f",
          stroke: "#7a7870",
          strokeWidth: 1.5,
          listening: false,
        }));
      });
      group.add(new Konva.Text({
        x: (start.x + end.x) / 2 - 28,
        y: (start.y + end.y) / 2 - 26,
        text: describeMeasurement(annotation).distanceLabel,
        fontFamily: "SF Mono, Menlo, monospace",
        fontSize: 12,
        fill: "#e8e4dc",
        listening: false,
      }));

      if (angleWorld) {
        const anglePoint = worldToScreen(angleWorld);
        const hitLeg = new Konva.Line({
          points: [end.x, end.y, anglePoint.x, anglePoint.y],
          stroke: "rgba(0,0,0,0)",
          strokeWidth: 18,
        });
        group.add(hitLeg);
        group.add(new Konva.Line({
          points: [end.x, end.y, anglePoint.x, anglePoint.y],
          stroke: "#7a7870",
          strokeWidth: 2,
          dash: [8, 6],
        }));
        group.add(new Konva.Circle({
          x: anglePoint.x,
          y: anglePoint.y,
          radius: 4,
          fill: "#1a1a1f",
          stroke: "#7a7870",
          strokeWidth: 1.5,
          listening: false,
        }));
        const angleDegrees = getMeasurementAngleDegrees(annotation);
        const directionA = Math.atan2(start.y - end.y, start.x - end.x);
        const directionB = Math.atan2(anglePoint.y - end.y, anglePoint.x - end.x);
        const labelAngle = directionA + ((directionB - directionA + Math.PI * 3) % (Math.PI * 2) - Math.PI) / 2;
        group.add(new Konva.Text({
          x: end.x + Math.cos(labelAngle) * 26 - 14,
          y: end.y + Math.sin(labelAngle) * 26 - 8,
          text: `${angleDegrees}°`,
          fontFamily: "SF Mono, Menlo, monospace",
          fontSize: 12,
          fill: "#e8e4dc",
          listening: false,
        }));
      }

      group.on("pointerdown", (event) => {
        const { currentTool } = State.getState();
        if (currentTool !== "measure" && currentTool !== "select") return;
        event.cancelBubble = true;
        const index = measurements.findIndex((entry) => entry.id === annotation.id);
        if (index >= 0) {
          measurements.splice(index, 1);
          if (pendingAngleMeasurementId === annotation.id) {
            pendingAngleMeasurementId = null;
          }
          measureHoverPoint = null;
          renderMeasurements();
          setStatus("已删除测量标注");
        }
      });

      measureLayer.add(group);
    });

    if (State.getState().currentTool === "measure" && measureDraftPoints.length === 1) {
      const start = worldToScreen(measureDraftPoints[0]);
      const current = worldToScreen(measureHoverPoint || measureDraftPoints[0]);
      measureLayer.add(new Konva.Circle({
        x: start.x,
        y: start.y,
        radius: 5,
        fill: "#7a7870",
        opacity: 0.85,
        listening: false,
      }));
      if (measureHoverPoint) {
        measureLayer.add(new Konva.Line({
          points: [start.x, start.y, current.x, current.y],
          stroke: "rgba(122,120,112,0.85)",
          strokeWidth: 2,
          dash: [6, 6],
          listening: false,
        }));
        measureLayer.add(new Konva.Text({
          x: (start.x + current.x) / 2 - 28,
          y: (start.y + current.y) / 2 - 26,
          text: formatMeters(distance(measureDraftPoints[0], measureHoverPoint)),
          fontFamily: "SF Mono, Menlo, monospace",
          fontSize: 12,
          fill: "#e8e4dc",
          listening: false,
        }));
      }
    }

    if (State.getState().currentTool === "measure" && pendingAngleMeasurementId && measureHoverPoint) {
      const annotation = getMeasurementById(pendingAngleMeasurementId);
      if (annotation && annotation.points.length === 2) {
        const [, pivotWorld] = annotation.points;
        const pivot = worldToScreen(pivotWorld);
        const current = worldToScreen(measureHoverPoint);
        measureLayer.add(new Konva.Line({
          points: [pivot.x, pivot.y, current.x, current.y],
          stroke: "rgba(122,120,112,0.85)",
          strokeWidth: 2,
          dash: [6, 6],
          listening: false,
        }));
      }
    }

    measureLayer.draw();
  }

  function createLinearDimensionLabel(worldStart, worldEnd, start, end, kind, labelAttrs) {
    const labelText = formatMeters(distance(worldStart, worldEnd));
    const labelCenterX = (start.x + end.x) / 2;
    const labelCenterY = (start.y + end.y) / 2;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const screenLength = Math.hypot(dx, dy) || 1;
    const normalX = -dy / screenLength;
    const normalY = dx / screenLength;
    const selected = kind === "selected";
    const labelPaddingX = 8;
    const labelPaddingY = 4;
    const labelOffset = selected ? 18 : 16;
    const labelTextNode = new Konva.Text({
      x: 0,
      y: 0,
      text: labelText,
      fontFamily: "SF Mono, Menlo, monospace",
      fontSize: 11,
      fill: selected ? "#f3eee4" : "#d9d5cc",
    });
    const labelWidth = labelTextNode.width() + (labelPaddingX * 2);
    const labelHeight = labelTextNode.height() + (labelPaddingY * 2);
    const groupAttrs = {
      x: labelCenterX + (normalX * labelOffset),
      y: labelCenterY + (normalY * labelOffset),
      offsetX: labelWidth / 2,
      offsetY: labelHeight / 2,
      listening: false,
      ...labelAttrs,
    };
    const label = new Konva.Group(groupAttrs);
    label.add(new Konva.Rect({
      x: 0,
      y: 0,
      width: labelWidth,
      height: labelHeight,
      cornerRadius: 4,
      fill: selected ? "rgba(14,14,16,0.88)" : "rgba(14,14,16,0.68)",
      stroke: selected ? "rgba(200,169,110,0.45)" : "rgba(216,213,204,0.24)",
      strokeWidth: 1,
    }));
    label.add(new Konva.Text({
      x: labelPaddingX,
      y: labelPaddingY,
      text: labelText,
      fontFamily: "SF Mono, Menlo, monospace",
      fontSize: 11,
      fill: selected ? "#f3eee4" : "#d9d5cc",
      listening: false,
    }));
    return label;
  }

  function createWallDimensionLabel(wall, start, end, kind) {
    return createLinearDimensionLabel(wall.start, wall.end, start, end, kind, {
      name: "wall-dimension-label",
      wallDimensionKind: kind,
      wallId: wall.id,
    });
  }

  function commitBeam(start, end) {
    if (distance(start, end) < 0.2) return;
    State.dispatch(ProjectActions.addBeam({
      id: uid("beam"),
      start,
      end,
      width: 0.3,
      height: 0.3,
    }, {
      topic: "floorplan:changed",
      recordHistory: true,
    }));
  }

  function projectPointTOnWall(wall, point, fallback = 0.5) {
    const projection = projectPointToSegment(point, wall.start, wall.end);
    const wallLength = distance(wall.start, wall.end);
    if (!(wallLength > 0)) return fallback;
    const wallDx = wall.end.x - wall.start.x;
    const wallDy = wall.end.y - wall.start.y;
    const projectedDx = projection.point.x - wall.start.x;
    const projectedDy = projection.point.y - wall.start.y;
    return ((projectedDx * wallDx) + (projectedDy * wallDy)) / (wallLength * wallLength);
  }

  function clampOpeningPositionOnWall(opening, wall, position) {
    const wallLength = distance(wall.start, wall.end);
    if (!(wallLength > 0)) return opening.position;
    return clamp(position, OPENING_DRAG_POSITION_MIN, OPENING_DRAG_POSITION_MAX);
  }

  function projectOpeningPositionOnWall(opening, wall, point) {
    const t = projectPointTOnWall(wall, point, opening.position);
    return clampOpeningPositionOnWall(opening, wall, t);
  }

  function createBeamDimensionLabel(beam, start, end, kind) {
    return createLinearDimensionLabel(beam.start, beam.end, start, end, kind, {
      name: "beam-dimension-label",
      beamDimensionKind: kind,
      beamId: beam.id,
    });
  }

  function createOpeningDimensionLabel(worldStart, worldEnd, start, end, opening) {
    return createLinearDimensionLabel(worldStart, worldEnd, start, end, "hover", {
      name: "opening-dimension-label",
      openingDimensionKind: "hover",
      openingId: opening.id,
    });
  }

  function renderWalls() {
    wallLayer.destroyChildren();
    const { walls, beams = [] } = State.getState().project.floorplan;
    const selection = State.getPrimarySelection();
    walls.forEach((wall) => {
      const start = worldToScreen(wall.start);
      const end = worldToScreen(wall.end);
      const sourceColor = normalizeSourceColorHex(wall.sourceColorHex);
      const line = new Konva.Line({
        points: [start.x, start.y, end.x, end.y],
        stroke: selection?.kind === "wall" && selection.id === wall.id ? "#c8a96e" : sourceColor || "#43474f",
        strokeWidth: clamp(wall.thickness * 24, 8, 18),
        lineCap: "round",
        deleteKind: "wall",
        deleteId: wall.id,
      });
      line.on("pointerdown", (event) => {
        if (State.getState().currentTool === "select") {
          event.cancelBubble = true;
          const pointer = stage.getPointerPosition();
          draggingWall = {
            id: wall.id,
            dragStartWorld: pointer ? screenToWorld(pointer) : null,
            startAnchor: cloneWorldPoint(wall.start),
            endAnchor: cloneWorldPoint(wall.end),
            historyRecorded: false,
          };
          updateEditorCursor();
          setSelection({ kind: "wall", id: wall.id });
        }
      });
      wallLayer.add(line);
      const wallSelected = selection?.kind === "wall" && selection.id === wall.id;
      if (wallSelected) {
        wallLayer.add(createWallDimensionLabel(wall, start, end, "selected"));
      } else if (hoveredDimensionTarget?.kind === "wall" && hoveredDimensionTarget.id === wall.id) {
        wallLayer.add(createWallDimensionLabel(wall, start, end, "hover"));
      }
      [start, end].forEach((point) => {
        wallLayer.add(new Konva.Circle({
          x: point.x,
          y: point.y,
          radius: 4,
          fill: "#0e0e10",
          stroke: "#8a8a90",
          strokeWidth: 1,
          listening: false,
        }));
      });
    });
    beams.forEach((beam) => {
      const start = worldToScreen(beam.start);
      const end = worldToScreen(beam.end);
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const screenLength = Math.hypot(dx, dy);
      if (!screenLength) return;
      const widthMeters = beam.width ?? beam.thickness ?? 0.3;
      const width = Math.max(widthMeters * toPixels(1) * State.getState().project.view2d.zoom, 1);
      const offsetX = (-dy / screenLength) * width / 2;
      const offsetY = (dx / screenLength) * width / 2;
      const sourceColor = normalizeSourceColorHex(beam.sourceColorHex) || BEAM_COLOR;
      const selected = selection?.kind === "beam" && selection.id === beam.id;
      const line = new Konva.Line({
        name: "beam-node",
        points: [
          start.x + offsetX,
          start.y + offsetY,
          end.x + offsetX,
          end.y + offsetY,
          end.x - offsetX,
          end.y - offsetY,
          start.x - offsetX,
          start.y - offsetY,
        ],
        closed: true,
        fill: selected ? "rgba(200,169,110,0.32)" : hexToRgba(sourceColor, 0.34),
        stroke: selected ? "#c8a96e" : sourceColor,
        strokeWidth: selected ? 2.5 : 1.5,
        listening: true,
        deleteKind: "beam",
        deleteId: beam.id,
        entityKind: "beam",
        entityId: beam.id,
      });
      line.on("pointerdown", (event) => {
        if (State.getState().currentTool === "select") {
          event.cancelBubble = true;
          const pointer = stage.getPointerPosition();
          draggingBeam = {
            id: beam.id,
            mode: "body",
            previousWorld: pointer ? screenToWorld(pointer) : null,
            historyRecorded: false,
          };
          updateEditorCursor();
          setSelection({ kind: "beam", id: beam.id });
        }
      });
      wallLayer.add(line);
      if (!selected && hoveredDimensionTarget?.kind === "beam" && hoveredDimensionTarget.id === beam.id) {
        wallLayer.add(createBeamDimensionLabel(beam, start, end, "hover"));
      }
    });
    wallLayer.draw();
  }

  function renderOpenings() {
    openingLayer.destroyChildren();
    const selection = State.getPrimarySelection();
    const openings = State.getState().project.floorplan.openings;
    const wallsById = new Map(State.getState().project.floorplan.walls.map((wall) => [wall.id, wall]));
    openings.forEach((opening) => {
      const wall = wallsById.get(opening.wallId);
      if (!wall) return;
      const [a, b] = getOpeningEndpoints(wall, opening);
      const sa = worldToScreen(a);
      const sb = worldToScreen(b);
      const worldCenter = getOpeningWorldCenter(wall, opening);
      const center = worldToScreen(worldCenter);
      const sourceColor = normalizeSourceColorHex(opening.sourceColorHex);
      const color = selection?.kind === "opening" && selection.id === opening.id
        ? "#c8a96e"
        : sourceColor || "#7eb8c8";
      const angleDegrees = Math.atan2(sb.y - sa.y, sb.x - sa.x) * (180 / Math.PI);
      const screenLength = Math.hypot(sb.x - sa.x, sb.y - sa.y);
      const group = new Konva.Group();
      group.setAttr("deleteKind", "opening");
      group.setAttr("deleteId", opening.id);
      group.add(new Konva.Rect({
        x: sa.x,
        y: sa.y,
        width: screenLength,
        height: 10,
        offsetY: 5,
        rotation: angleDegrees,
        fill: hexToRgba(color, 0.18),
        stroke: hexToRgba(color, 0.55),
        strokeWidth: 1,
        listening: false,
      }));
      group.add(new Konva.Line({
        points: [sa.x, sa.y, sb.x, sb.y],
        stroke: color,
        strokeWidth: 4,
      }));
      group.add(new Konva.Circle({
        x: center.x,
        y: center.y,
        radius: 3,
        fill: color,
        listening: false,
      }));
      group.on("pointerdown", (event) => {
        if (State.getState().currentTool === "select") {
          event.cancelBubble = true;
          const pointer = stage.getPointerPosition();
          const grabPoint = pointer ? screenToWorld(pointer) : worldCenter;
          const grabT = projectPointTOnWall(wall, grabPoint, opening.position);
          draggingOpening = {
            id: opening.id,
            wallId: opening.wallId,
            initialPosition: opening.position,
            grabT,
            grabOffset: grabT - opening.position,
            historyRecorded: false,
          };
          updateEditorCursor();
          setSelection({ kind: "opening", id: opening.id });
        }
      });
      openingLayer.add(group);
      if (hoveredDimensionTarget?.kind === "opening" && hoveredDimensionTarget.id === opening.id) {
        openingLayer.add(createOpeningDimensionLabel(a, b, sa, sb, opening));
      }
    });
    openingLayer.draw();
  }

  function renderFurniture() {
    furnitureLayer.destroyChildren();
    const selection = State.getPrimarySelection();
    State.getState().project.furniture.forEach((item) => {
      const center = worldToScreen({ x: item.position.x, y: item.position.y });
      const width = item.dimensions.width * toPixels(1) * State.getState().project.view2d.zoom;
      const depth = item.dimensions.depth * toPixels(1) * State.getState().project.view2d.zoom;
      const selected = selection?.kind === "furniture" && selection.id === item.id;
      const appearance = getFurniturePlanAppearance(item, selected);
      const rect = new Konva.Rect({
        x: center.x,
        y: center.y,
        width,
        height: depth,
        rotation: (item.rotation || 0) * 180 / Math.PI,
        offsetX: width / 2,
        offsetY: depth / 2,
        fill: appearance.fill,
        stroke: appearance.stroke,
        strokeWidth: 1,
        deleteKind: "furniture",
        deleteId: item.id,
      });
      rect.on("pointerdown", (event) => {
        if (State.getState().currentTool === "select") {
          event.cancelBubble = true;
          draggingFurnitureId = item.id;
          draggingFurnitureHistoryRecorded = false;
          setSelection({ kind: "furniture", id: item.id });
        }
      });
      furnitureLayer.add(rect);
    });
    furnitureLayer.draw();
  }

  function renderFloorZones(selection) {
    State.getState().project.floorplan.floorZones.forEach((zone) => {
      if (!Array.isArray(zone.polygon) || zone.polygon.length < 3) return;
      const selected = selection?.kind === "floorZone" && selection.id === zone.id;
      const points = zone.polygon.flatMap((point) => {
        const screen = worldToScreen(point);
        return [screen.x, screen.y];
      });
      const polygon = new Konva.Line({
        points,
        closed: true,
        fill: selected ? "rgba(231,181,96,0.32)" : "rgba(231,181,96,0.18)",
        stroke: selected ? FLOOR_ZONE_SELECTED_STROKE : FLOOR_ZONE_STROKE,
        strokeWidth: selected ? 2.5 : 1.5,
        lineJoin: "round",
        deleteKind: "floorZone",
        deleteId: zone.id,
      });
      polygon.on("pointerdown", (event) => {
        if (State.getState().currentTool !== "select") return;
        event.cancelBubble = true;
        setSelection({ kind: "floorZone", id: zone.id });
      });
      roomLayer.add(polygon);
    });
  }

  function renderRooms() {
    roomLayer.destroyChildren();
    const selection = State.getPrimarySelection();
    State.getState().project.floorplan.rooms.forEach((room) => {
      const selected = selection?.kind === "room" && selection.id === room.id;
      const points = room.polygon.flatMap((point) => {
        const screen = worldToScreen(point);
        return [screen.x, screen.y];
      });
      const polygon = new Konva.Line({
        points,
        closed: true,
        fill: selected ? "rgba(200,169,110,0.2)" : "rgba(126,184,200,0.12)",
        stroke: selected ? "rgba(200,169,110,0.72)" : "rgba(126,184,200,0.24)",
        strokeWidth: 1,
        deleteKind: "room",
        deleteId: room.id,
      });
      polygon.on("pointerdown", (event) => {
        if (State.getState().currentTool !== "select") return;
        event.cancelBubble = true;
        setSelection({ kind: "room", id: room.id });
      });
      roomLayer.add(polygon);
      const center = worldToScreen(polygonCentroid(room.polygon));
      const text = new Konva.Text({
        x: center.x - 48,
        y: center.y - 18,
        width: 96,
        align: "center",
        text: `${room.name}\n${formatArea(room.area)}`,
        fontSize: 13,
        fill: selected ? "#f2ebdc" : "#e8e4dc",
        deleteKind: "room",
        deleteId: room.id,
      });
      text.on("pointerdown", (event) => {
        if (State.getState().currentTool !== "select") return;
        event.cancelBubble = true;
        setSelection({ kind: "room", id: room.id });
      });
      text.on("dblclick", () => {
        const nextName = window.prompt("房间名称", room.name);
        if (!nextName) return;
        State.dispatch(ProjectActions.renameRoom(room.id, nextName, {
          topic: "floorplan:changed",
          recordHistory: true,
        }));
      });
      roomLayer.add(text);
    });
    renderFloorZones(selection);
    // Draw synchronously so room hit targets are ready for the first click.
    roomLayer.draw();
  }

  function render() {
    drawGrid();
    renderRooms();
    renderFurniture();
    renderWalls();
    renderOpenings();
    renderOverlay();
    renderMeasurements();
  }

  function commitMeasurementPoint(worldPoint) {
    const point = cloneWorldPoint(worldPoint);
    if (pendingAngleMeasurementId) {
      const annotation = getMeasurementById(pendingAngleMeasurementId);
      if (!annotation || annotation.points.length !== 2) {
        pendingAngleMeasurementId = null;
        renderMeasurements();
        return;
      }
      if (distance(annotation.points[1], point) < 0.05) return;
      annotation.points.push(point);
      pendingAngleMeasurementId = null;
      measureHoverPoint = null;
      renderMeasurements();
      setStatus(`角度 ${describeMeasurement(annotation).angleLabel}，点击标注可删除`);
      return;
    }

    if (!measureDraftPoints.length) {
      measureDraftPoints = [point];
      measureHoverPoint = point;
      renderMeasurements();
      setStatus("点击第二个点创建距离标注");
      return;
    }

    if (distance(measureDraftPoints[0], point) < 0.05) return;
    const annotation = {
      id: uid("measure"),
      points: [measureDraftPoints[0], point],
    };
    measurements.push(annotation);
    measureDraftPoints = [];
    pendingAngleMeasurementId = annotation.id;
    measureHoverPoint = null;
    renderMeasurements();
    setStatus(`距离 ${describeMeasurement(annotation).distanceLabel}，可点击第三个点添加角度，或按 Esc 结束`);
  }

  function startDrawing(point) {
    State.runtimePatch((state) => {
      state.drawing.active = true;
      state.drawing.start = point;
      state.drawing.current = point;
      state.drawing.sequenceStart = state.drawing.sequenceStart || point;
    }, "drawing:changed");
  }

  function finishSegment(point) {
    const { drawing } = State.getState();
    commitWall(drawing.start, point);
    State.runtimePatch((state) => {
      state.drawing.active = true;
      state.drawing.start = point;
      state.drawing.current = point;
      state.drawing.sequenceStart = state.drawing.sequenceStart || point;
    }, "drawing:changed");
  }

  function stopDrawingSequence(statusMessage = "点击画布开始画第一面墙") {
    State.runtimePatch((state) => {
      state.drawing.active = false;
      state.drawing.start = null;
      state.drawing.current = null;
      state.drawing.sequenceStart = null;
      state.hoveredSnapPoint = null;
    }, "drawing:changed");
    clearInteractionState();
    if (statusMessage) {
      setStatus(statusMessage);
    }
  }

  function fitToContent() {
    const walls = State.getState().project.floorplan.walls;
    if (!walls.length) return;
    const points = collectWallPoints(walls);
    const xRange = numberRange(points.map((point) => point.x));
    const yRange = numberRange(points.map((point) => point.y));
    if (!xRange || !yRange) return;
    const width = xRange.max - xRange.min;
    const height = yRange.max - yRange.min;
    const zoom = clamp(Math.min(stage.width() / ((width + 2) * toPixels(1)), stage.height() / ((height + 2) * toPixels(1))), 0.1, 5);
    const centerX = (xRange.max + xRange.min) / 2;
    const centerY = (yRange.max + yRange.min) / 2;
    State.dispatch(ProjectActions.setView2D({
      zoom,
      pan: {
        x: -centerX * toPixels(1) * zoom,
        y: centerY * toPixels(1) * zoom,
      },
    }, { topic: "view2d:changed" }));
  }

  function zoomAtScreenPoint(pointer, scaleFactor) {
    const oldScale = State.getState().project.view2d.zoom;
    const nextScale = clamp(oldScale * scaleFactor, 0.1, 5);
    const worldBefore = screenToWorld(pointer);
    State.dispatch(ProjectActions.setView2D({
      zoom: nextScale,
      pan: {
        x: pointer.x - stage.width() / 2 - worldBefore.x * toPixels(1) * nextScale,
        y: pointer.y - stage.height() / 2 + worldBefore.y * toPixels(1) * nextScale,
      },
    }, { topic: "view2d:changed" }));
  }

  function handleWallTap(worldPoint, eventTarget) {
    if (draggingHandle) return;
    if (isWallHandleTarget(eventTarget)) return;
    const { drawing } = State.getState();
    const snapped = drawing.start ? resolveSnappedWorldPoint(worldPoint) : worldPoint;
    if (!drawing.active) {
      startDrawing(snapped);
      setStatus("点击第二个点继续画墙，完成或取消可用下方按钮");
    } else {
      finishSegment(snapped);
      setStatus("继续点击可延伸墙体，完成或取消可用下方按钮");
    }
    setSelection(null);
  }

  function handleBeamTap(worldPoint) {
    const { drawing } = State.getState();
    const snapped = resolveSnappedWorldPoint(worldPoint);
    if (!drawing.active) {
      startDrawing(snapped);
      setStatus("点击第二个点完成梁，按 Esc 取消");
      setSelection(null);
      return;
    }
    commitBeam(drawing.start, snapped);
    stopDrawingSequence("已创建梁，可切到选择工具拖拽调整");
  }

  function getTouchGesture(type = null) {
    const { gesture } = interactionState.touch;
    if (!gesture) return null;
    if (type && gesture.type !== type) return null;
    return gesture;
  }

  function getTouchPoints() {
    return [...interactionState.touch.pointers.entries()].map(([pointerId, point]) => ({ pointerId, point }));
  }

  function updateTouchPinch() {
    const pinch = getTouchGesture("pinch");
    if (!pinch) return false;
    const pointers = pinch.pointerIds
      .map((pointerId) => ({ pointerId, point: interactionState.touch.pointers.get(pointerId) }))
      .filter((entry) => entry.point);
    if (pointers.length < 2) {
      clearTouchGesture();
      return false;
    }
    const [first, second] = pointers;
    const center = {
      x: (first.point.x + second.point.x) / 2,
      y: (first.point.y + second.point.y) / 2,
    };
    const distanceNow = Math.max(Math.hypot(second.point.x - first.point.x, second.point.y - first.point.y), 1);
    const scaleFactor = distanceNow / pinch.initialDistance;
    const nextZoom = clamp(pinch.initialZoom * scaleFactor, 0.1, 5);
    const worldBefore = screenToWorld(pinch.initialCenter);
    State.dispatch(ProjectActions.setView2D({
      zoom: nextZoom,
      pan: {
        x: center.x - stage.width() / 2 - worldBefore.x * toPixels(1) * nextZoom,
        y: center.y - stage.height() / 2 + worldBefore.y * toPixels(1) * nextZoom,
      },
    }, { topic: "view2d:changed" }));
    return true;
  }

  function startTouchPinch() {
    const pointers = getTouchPoints();
    if (pointers.length < 2) return;
    const [first, second] = pointers;
    clearTouchDragTargets();
    interactionState.touch.gesture = {
      type: "pinch",
      pointerIds: [first.pointerId, second.pointerId],
      initialDistance: Math.max(Math.hypot(second.point.x - first.point.x, second.point.y - first.point.y), 1),
      initialCenter: {
        x: (first.point.x + second.point.x) / 2,
        y: (first.point.y + second.point.y) / 2,
      },
      initialZoom: State.getState().project.view2d.zoom,
    };
  }

  function startTouchPan(pointerId, point) {
    clearTouchDragTargets();
    interactionState.touch.gesture = {
      type: "pan",
      pointerId,
      start: point,
      previous: point,
      active: false,
    };
  }

  function updateTouchPan(pointerId, point) {
    const pan = getTouchGesture("pan");
    if (!pan || pan.pointerId !== pointerId) return false;
    const travel = Math.hypot(point.x - pan.start.x, point.y - pan.start.y);
    if (!pan.active) {
      if (travel < TOUCH_NAVIGATION_THRESHOLD) return false;
      pan.active = true;
    }
    const dx = point.x - pan.previous.x;
    const dy = point.y - pan.previous.y;
    pan.previous = point;
    if (dx || dy) {
      State.dispatch(ProjectActions.panView2D({ x: dx, y: dy }, { topic: "view2d:changed" }));
    }
    return true;
  }

  function updateTouchWallTap(pointerId, point) {
    const tap = getTouchGesture("wallTap");
    if (!tap || tap.pointerId !== pointerId) return false;
    if (Math.hypot(point.x - tap.start.x, point.y - tap.start.y) < TOUCH_NAVIGATION_THRESHOLD) {
      return false;
    }
    tap.moved = true;
    startTouchPan(pointerId, tap.start);
    return updateTouchPan(pointerId, point);
  }

  function commitTouchWallTap(pointerId, point) {
    const tap = getTouchGesture("wallTap");
    if (!tap || tap.pointerId !== pointerId) return false;
    clearTouchGesture();
    if (tap.moved) return false;
    handleWallTap(screenToWorld(point), tap.target);
    return true;
  }

  function getTouchHitTarget(point) {
    return stage.getIntersection(point) || stage;
  }

  function handleTouchPointerDown(event) {
    const point = getScreenPointFromEvent(event);
    interactionState.touch.pointers.set(event.pointerId, point);
    const hitTarget = getTouchHitTarget(point);
    const { currentTool } = State.getState();

    if (interactionState.touch.pointers.size >= 2) {
      if (currentTool === "select") {
        setSelection(null);
      }
      startTouchPinch();
      return;
    }

    if (currentTool === "wall") {
      interactionState.touch.gesture = {
        type: "wallTap",
        pointerId: event.pointerId,
        start: point,
        target: hitTarget,
        moved: false,
      };
      return;
    }

    if (currentTool === "pan") {
      startTouchPan(event.pointerId, point);
      return;
    }

    if (currentTool === "select") {
      if (!hitTarget || hitTarget === stage) {
        setSelection(null);
      }
      startTouchPan(event.pointerId, point);
      return;
    }

    clearTouchGesture();
  }

  function handleTouchPointerMove(event) {
    const point = getScreenPointFromEvent(event);
    interactionState.touch.pointers.set(event.pointerId, point);
    if (getTouchGesture("pinch")) {
      updateTouchPinch();
      return true;
    }
    if (updateTouchWallTap(event.pointerId, point)) {
      return true;
    }
    if (updateTouchPan(event.pointerId, point)) {
      return true;
    }
    return false;
  }

  function handleTouchPointerUp(event) {
    const point = getScreenPointFromEvent(event);
    interactionState.touch.pointers.set(event.pointerId, point);
    const handledWallTap = commitTouchWallTap(event.pointerId, point);
    const gesture = getTouchGesture();
    interactionState.touch.pointers.delete(event.pointerId);
    if (gesture?.pointerId === event.pointerId) {
      clearTouchGesture();
    }
    if (gesture?.type === "pinch" && gesture.pointerIds.includes(event.pointerId)) {
      clearTouchGesture();
    }
    if (!interactionState.touch.pointers.size) {
      clearTouchDragTargets();
    }
    return handledWallTap;
  }

  function handleTouchPointerCancel(event) {
    const gesture = getTouchGesture();
    interactionState.touch.pointers.delete(event.pointerId);
    if (gesture?.pointerId === event.pointerId) {
      clearTouchGesture();
    }
    if (gesture?.type === "pinch" && gesture.pointerIds.includes(event.pointerId)) {
      clearTouchGesture();
    }
    if (!interactionState.touch.pointers.size) {
      clearTouchDragTargets();
    }
  }

  function captureTouchPointer(event) {
    if (typeof event.currentTarget.setPointerCapture !== "function") return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic test events are not active browser pointers.
    }
  }

  function releaseTouchPointer(event) {
    if (
      typeof event.currentTarget.releasePointerCapture !== "function"
      || typeof event.currentTarget.hasPointerCapture !== "function"
    ) {
      return;
    }
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore synthetic pointer IDs that the browser is not tracking.
    }
  }

  stage.container().addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch") return;
    event.preventDefault();
    captureTouchPointer(event);
    handleTouchPointerDown(event);
  }, { passive: false });

  stage.container().addEventListener("pointermove", (event) => {
    if (event.pointerType !== "touch") return;
    event.preventDefault();
    handleTouchPointerMove(event);
  }, { passive: false });

  stage.container().addEventListener("pointerup", (event) => {
    if (event.pointerType !== "touch") return;
    event.preventDefault();
    handleTouchPointerUp(event);
    releaseTouchPointer(event);
  }, { passive: false });

  stage.container().addEventListener("pointercancel", (event) => {
    if (event.pointerType !== "touch") return;
    handleTouchPointerCancel(event);
    releaseTouchPointer(event);
  });

  stage.on("pointermove", (event) => {
    if (event.evt.pointerType === "touch") return;
    const pointer = stage.getPointerPosition();
    if (!pointer) return;
    if (draggingHandle) {
      clearHoveredDimension();
      const world = screenToWorld(pointer);
      const snapped = resolveSnappedWorldPoint(world);
      State.dispatch(ProjectActions.moveConnectedWallEndpoint(
        draggingHandle.wallId,
        draggingHandle.anchor,
        snapped,
        {
          topic: "floorplan:changed",
          recordHistory: !draggingHandle.historyRecorded,
        },
      ));
      draggingHandle.anchor = snapped;
      draggingHandle.historyRecorded = true;
      return;
    }
    if (draggingWall) {
      clearHoveredDimension();
      const wall = State.getState().project.floorplan.walls.find((entry) => entry.id === draggingWall.id);
      if (!wall) {
        draggingWall = null;
        updateEditorCursor();
        return;
      }
      const world = screenToWorld(pointer);
      if (!draggingWall.dragStartWorld) {
        draggingWall.dragStartWorld = world;
        return;
      }
      const dx = world.x - draggingWall.dragStartWorld.x;
      const dy = world.y - draggingWall.dragStartWorld.y;
      const nextStart = cloneWorldPoint({
        x: draggingWall.startAnchor.x + dx,
        y: draggingWall.startAnchor.y + dy,
      });
      const nextEnd = cloneWorldPoint({
        x: draggingWall.endAnchor.x + dx,
        y: draggingWall.endAnchor.y + dy,
      });
      if (worldPointsEqual(nextStart, wall.start) && worldPointsEqual(nextEnd, wall.end)) return;
      State.dispatch({
        type: "UPDATE_WALL",
        id: draggingWall.id,
        changes: {
          start: nextStart,
          end: nextEnd,
        },
        topic: "floorplan:changed",
        recordHistory: !draggingWall.historyRecorded,
      });
      draggingWall.historyRecorded = true;
      setStatus("正在拖动墙体");
      return;
    }
    if (draggingBeam) {
      clearHoveredDimension();
      const beam = State.getState().project.floorplan.beams.find((entry) => entry.id === draggingBeam.id);
      if (!beam) {
        draggingBeam = null;
        updateEditorCursor();
        return;
      }
      const world = screenToWorld(pointer);
      if (draggingBeam.mode === "endpoint") {
        const snapped = resolveSnappedWorldPoint(world);
        if (worldPointsEqual(snapped, beam[draggingBeam.key])) return;
        State.dispatch({
          type: "UPDATE_BEAM",
          id: draggingBeam.id,
          changes: { [draggingBeam.key]: cloneWorldPoint(snapped) },
          topic: "floorplan:changed",
          recordHistory: !draggingBeam.historyRecorded,
        });
      } else if (draggingBeam.previousWorld) {
        const dx = world.x - draggingBeam.previousWorld.x;
        const dy = world.y - draggingBeam.previousWorld.y;
        draggingBeam.previousWorld = world;
        if (Math.hypot(dx, dy) < 0.0001) return;
        State.dispatch({
          type: "UPDATE_BEAM",
          id: draggingBeam.id,
          changes: {
            start: cloneWorldPoint({ x: beam.start.x + dx, y: beam.start.y + dy }),
            end: cloneWorldPoint({ x: beam.end.x + dx, y: beam.end.y + dy }),
          },
          topic: "floorplan:changed",
          recordHistory: !draggingBeam.historyRecorded,
        });
      } else {
        draggingBeam.previousWorld = world;
      }
      draggingBeam.historyRecorded = true;
      setStatus(draggingBeam.mode === "endpoint" ? "正在拖动梁端点" : "正在拖动梁");
      return;
    }
    if (draggingOpening) {
      clearHoveredDimension();
      const state = State.getState();
      const opening = state.project.floorplan.openings.find((entry) => entry.id === draggingOpening.id);
      const wall = state.project.floorplan.walls.find((entry) => entry.id === draggingOpening.wallId);
      if (!opening || !wall) {
        draggingOpening = null;
        updateEditorCursor();
        return;
      }
      const world = screenToWorld(pointer);
      const pointerT = projectPointTOnWall(wall, world, opening.position);
      const position = clampOpeningPositionOnWall(
        opening,
        wall,
        pointerT - (draggingOpening.grabOffset || 0),
      );
      if (Math.abs(position - opening.position) < 0.000001) return;
      State.dispatch({
        type: "UPDATE_OPENING",
        id: draggingOpening.id,
        changes: { position },
        positionClamp: "drag",
        topic: "openings:changed",
        recordHistory: !draggingOpening.historyRecorded,
      });
      draggingOpening.historyRecorded = true;
      setStatus("正在沿墙拖动开口");
      return;
    }
    if (draggingFloorZoneVertex) {
      clearHoveredDimension();
      const zone = State.getState().project.floorplan.floorZones.find((entry) => entry.id === draggingFloorZoneVertex.zoneId);
      if (!zone || zone.polygon.length < 3) {
        draggingFloorZoneVertex = null;
        return;
      }
      const polygon = zone.polygon.map(cloneWorldPoint);
      polygon[draggingFloorZoneVertex.index] = cloneWorldPoint(screenToWorld(pointer));
      State.dispatch({
        type: "UPDATE_FLOOR_ZONE",
        id: draggingFloorZoneVertex.zoneId,
        changes: { polygon },
        topic: "floorplan:changed",
        recordHistory: !draggingFloorZoneVertex.historyRecorded,
      });
      draggingFloorZoneVertex.historyRecorded = true;
      return;
    }
    if (draggingFurnitureId) {
      clearHoveredDimension();
      const world = screenToWorld(pointer);
      State.dispatch(ProjectActions.moveFurniture(
        draggingFurnitureId,
        { x: world.x, y: world.y },
        {
          topic: "furniture:changed",
          recordHistory: !draggingFurnitureHistoryRecorded,
        },
      ));
      draggingFurnitureHistoryRecorded = true;
      return;
    }

    const { currentTool, drawing } = State.getState();
    if (currentTool === "delete" && deleteState.gesture) {
      clearHoveredDimension();
      const currentPoint = cloneScreenPoint(pointer);
      const dragDistance = Math.hypot(
        currentPoint.x - deleteState.gesture.start.x,
        currentPoint.y - deleteState.gesture.start.y,
      );
      if (dragDistance >= DELETE_DRAG_THRESHOLD) {
        deleteState.gesture.active = true;
        deleteState.gesture.current = currentPoint;
        deleteState.armedTarget = null;
        deleteState.armedBatch = null;
        renderOverlay();
      }
      return;
    }
    if (currentTool === "measure") {
      clearHoveredDimension();
      if (measureDraftPoints.length || pendingAngleMeasurementId) {
        measureHoverPoint = screenToWorld(pointer);
        renderMeasurements();
      }
      return;
    }
    if (currentTool === "floorZone" && floorZoneDraftPoints.length) {
      clearHoveredDimension();
      floorZoneDraftHoverPoint = screenToWorld(pointer);
      renderOverlay();
      return;
    }
    if ((currentTool === "wall" || currentTool === "beam") && drawing.active) {
      clearHoveredDimension();
      const world = screenToWorld(pointer);
      const snapped = resolveSnappedWorldPoint(world);
      State.runtimePatch((state) => {
        state.drawing.current = snapped;
      }, "drawing:changed");
      setStatus(currentTool === "beam"
        ? `梁长 ${formatMeters(distance(drawing.start, snapped))}，点击完成或按 Esc 取消`
        : `墙长 ${formatMeters(distance(drawing.start, snapped))}，完成或取消可用下方按钮`);
      return;
    }
    updateHoveredDimension(pointer);
  });

  stage.on("pointerup", (event) => {
    if (event.evt.pointerType === "touch") return;
    const pointer = stage.getPointerPosition();
    if (State.getState().currentTool === "delete" && deleteState.gesture && pointer) {
      const endPoint = cloneScreenPoint(pointer);
      const armedGesture = deleteState.gesture;
      deleteState.gesture = null;
      if (armedGesture.active) {
        const marqueeRect = normalizeDeleteRect(armedGesture.start, endPoint);
        const targets = getDeleteMarqueeTargets(marqueeRect);
        if (targets.length) {
          armDeleteBatch(marqueeRect, targets);
        } else {
          clearDeleteState();
          renderOverlay();
          setStatus("框选内没有可删除对象");
        }
      } else {
        const clickPoint = cloneScreenPoint(pointer);
        const clickedTarget = armedGesture.target || resolveDeleteTarget(event.target);
        if (deleteState.armedBatch) {
          const armedBatch = deleteState.armedBatch;
          clearDeleteState();
          if (pointInDeleteRect(clickPoint, armedBatch.rect)) {
            confirmDeleteBatch(armedBatch.targets);
            clearDragTargets();
            return;
          }
        }
        if (!clickedTarget) {
          clearDeleteState();
          renderOverlay();
          setStatus("点击墙体、梁、开口或家具准备删除，拖拽可框选批量删除");
        } else if (clickedTarget.kind === "room") {
          armDeleteTarget(clickedTarget);
        } else if (
          deleteState.armedTarget
          && deleteState.armedTarget.kind === clickedTarget.kind
          && deleteState.armedTarget.id === clickedTarget.id
        ) {
          confirmDeleteTarget(clickedTarget);
        } else {
          armDeleteTarget(clickedTarget);
        }
      }
    }
    clearDragTargets();
  });

  stage.on("pointercancel", (event) => {
    if (event.evt.pointerType === "touch") return;
    clearMousePanState();
    clearDragTargets();
    clearHoveredDimension();
  });

  stage.on("pointerdown", (event) => {
    if (event.evt.pointerType === "touch") return;
    const pointer = stage.getPointerPosition();
    if (!pointer) return;
    const world = screenToWorld(pointer);
    const { currentTool } = State.getState();
    const isMousePanGesture = event.evt.button === 1 || interactionState.keyboard.spacePressed;

    if (isMousePanGesture) {
      clearHoveredDimension();
      return;
    }

    if (currentTool === "delete") {
      clearHoveredDimension();
      if (event.evt.shiftKey || interactionState.keyboard.spacePressed) return;
      deleteState.gesture = {
        start: cloneScreenPoint(pointer),
        current: cloneScreenPoint(pointer),
        active: false,
        target: resolveDeleteTarget(event.target),
      };
      return;
    }

    if (currentTool === "select") {
      clearHoveredDimension();
      if (event.target === stage) {
        setSelection(null);
      }
      return;
    }

    if (currentTool === "opening") {
      clearHoveredDimension();
      addOpeningAt(world);
      return;
    }

    if (currentTool === "measure") {
      clearHoveredDimension();
      commitMeasurementPoint(world);
      return;
    }

    if (currentTool === "floorZone") {
      clearHoveredDimension();
      addFloorZonePoint(world);
      return;
    }

    if (currentTool === "beam") {
      clearHoveredDimension();
      handleBeamTap(world);
      return;
    }

    if (currentTool === "wall") {
      clearHoveredDimension();
      if (draggingHandle) return;
      if (isWallHandleTarget(event.target)) return;
      handleWallTap(world, event.target);
    }
  });

  stage.on("dblclick", () => {
    if (State.getState().currentTool === "wall" || State.getState().currentTool === "beam") {
      stopDrawingSequence();
    }
  });

  stage.on("wheel", (event) => {
    event.evt.preventDefault();
    const pointer = stage.getPointerPosition();
    if (!pointer) return;
    zoomAtScreenPoint(pointer, event.evt.deltaY > 0 ? 0.92 : 1.08);
  });

  stage.on("pointerdown", (event) => {
    if (event.evt.pointerType === "touch") return;
    const isExplicitPanGesture = State.getState().currentTool === "pan" && event.evt.button === 0;
    const isShortcutPanGesture = event.evt.button === 1 || interactionState.keyboard.spacePressed;
    if (isExplicitPanGesture || isShortcutPanGesture) {
      startMousePan(stage.getPointerPosition());
      event.evt.preventDefault();
    }
  });
  stage.on("pointermove", () => {
    if (!interactionState.mousePan.active) return;
    const current = stage.getPointerPosition();
    if (!current || !interactionState.mousePan.previousPointer) return;
    const dx = current.x - interactionState.mousePan.previousPointer.x;
    const dy = current.y - interactionState.mousePan.previousPointer.y;
    interactionState.mousePan.previousPointer = current;
    State.dispatch(ProjectActions.panView2D({ x: dx, y: dy }, { topic: "view2d:changed" }));
  });
  stage.on("pointerup", () => {
    clearMousePanState();
  });
  window.addEventListener("pointerup", clearMousePanState);

  stage.container().addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    const rect = stage.container().getBoundingClientRect();
    zoomAtScreenPoint(
      {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      },
      event.deltaY > 0 ? 0.92 : 1.08,
    );
  }, { passive: false });

  stage.container().addEventListener("pointerleave", (event) => {
    if (event.pointerType === "touch") return;
    clearHoveredDimension();
  });

  document.addEventListener("keydown", (event) => {
    if (event.code === "Space") {
      const target = event.target;
      if (
        !(target instanceof HTMLInputElement)
        && !(target instanceof HTMLTextAreaElement)
        && !(target instanceof HTMLSelectElement)
        && !target?.isContentEditable
      ) {
        interactionState.keyboard.spacePressed = true;
        event.preventDefault();
      }
    }
    if (event.key === "Escape") {
      clearDragTargets();
      if (State.getState().currentTool === "delete") {
        clearDeleteState();
        renderOverlay();
        setStatus("点击墙体、梁、开口或家具准备删除，拖拽可框选批量删除");
      } else if (State.getState().currentTool === "measure") {
        clearMeasurementDraft();
        setStatus("点击两个点创建测量标注");
      } else if (State.getState().currentTool === "floorZone") {
        cancelFloorZoneDraft();
      } else if (State.getState().currentTool === "beam") {
        stopDrawingSequence("梁绘制已取消");
      } else {
        stopDrawingSequence();
      }
      setSelection(null);
    }
    const selection = State.getPrimarySelection();
    if (
      (event.key === "Delete" || event.key === "Backspace")
      && selection
      && !event.metaKey
      && !event.ctrlKey
      && !event.altKey
      && !isEditableTarget(event.target)
    ) {
      if (dispatchDeleteTarget(selection)) {
        event.preventDefault();
        if (selection.kind !== "room") {
          setStatus(`已删除${getDeleteLabel(selection.kind)}`);
        }
      }
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      State.undo();
    }
    if ((event.metaKey || event.ctrlKey) && (event.key === "=" || event.key === "+")) {
      zoomAtScreenPoint({ x: stage.width() / 2, y: stage.height() / 2 }, 1.12);
      event.preventDefault();
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "-") {
      zoomAtScreenPoint({ x: stage.width() / 2, y: stage.height() / 2 }, 0.88);
      event.preventDefault();
    }
    if (event.key.toLowerCase() === "f") {
      fitToContent();
    }
  });

  document.addEventListener("keyup", (event) => {
    if (event.code === "Space") {
      interactionState.keyboard.spacePressed = false;
    }
  });

  State.subscribe("project:replaced", () => {
    hoveredDimensionTarget = null;
    measurements.splice(0, measurements.length);
    clearMeasurementDraft();
    clearDeleteState();
    clearInteractionState();
    clearDragTargets();
    clearFloorZoneDraft();
    if (State.getState().drawing.active) {
      stopDrawingSequence(State.getState().currentTool === "wall" ? "点击画布开始画第一面墙" : null);
    }
    fitToContent();
    render();
  });
  State.subscribe("floorplan:changed", render);
  State.subscribe("openings:changed", render);
  State.subscribe("furniture:changed", render);
  State.subscribe("drawing:changed", renderOverlay);
  State.subscribe("selection:changed", render);
  State.subscribe("tool:changed", render);
  State.subscribe("view2d:changed", render);

  window.addEventListener("resize", resize);
  document.getElementById("fit-view-btn").addEventListener("click", fitToContent);
  if (finishWallButton) {
    finishWallButton.addEventListener("click", finishDrawingSequence);
  }
  if (cancelWallButton) {
    cancelWallButton.addEventListener("click", cancelDrawingSequence);
  }
  if (finishFloorZoneButton) {
    finishFloorZoneButton.addEventListener("click", commitFloorZoneDraft);
  }
  if (cancelFloorZoneButton) {
    cancelFloorZoneButton.addEventListener("click", cancelFloorZoneDraft);
  }

  resize();

  return {
    fitToContent,
    setTool(tool) {
      const previousTool = State.getState().currentTool;
      clearHoveredDimension();
      clearDeleteState();
      clearInteractionState();
      clearDragTargets();
      if (State.getState().drawing.active && tool !== previousTool) {
        stopDrawingSequence(null);
      }
      if (tool !== "floorZone") {
        clearFloorZoneDraft();
      }
      if (tool !== "measure") {
        clearMeasurementDraft();
      }
      State.runtimePatch((state) => {
        state.currentTool = tool;
      }, "tool:changed");
      updateEditorCursor();
      if (tool === "wall") setStatus("点击画布开始画第一面墙");
      if (tool === "beam") setStatus("点击第一个点开始画梁");
      if (tool === "select") setStatus("点击房间、梁、墙、开口或家具进行编辑");
      if (tool === "pan") setStatus("拖动画布平移 2D 视图");
      if (tool === "delete") setStatus("点击墙体、梁、开口或家具准备删除，拖拽可框选批量删除");
      if (tool === "opening") setStatus("点击任意墙体放置开口");
      if (tool === "measure") setStatus("点击两个点创建测量标注");
      if (tool === "floorZone") setStatus("点击画布添加地板区顶点");
    },
    getMeasureAnnotations() {
      return measurements.map(describeMeasurement);
    },
  };
}
