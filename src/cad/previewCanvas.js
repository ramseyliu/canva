const CAD_SOURCE_COLOR_FALLBACK = "#6a6860";

const MIN_PREVIEW_ZOOM = 0.25;
const MAX_PREVIEW_ZOOM = 8;
const PREVIEW_DEBUG_KEY = "__CAD_IMPORT_PREVIEW_DEBUG__";

function normalizePoint(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y)
    ? { x: point.x, y: point.y }
    : null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeSourceColorHex(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}

function resolveEntitySourceColor(group, entity) {
  return normalizeSourceColorHex(group?.colorHex)
    || normalizeSourceColorHex(entity?.colorHex)
    || CAD_SOURCE_COLOR_FALLBACK;
}

function getRolePreviewStyle(role, isActive) {
  const base = {
    alpha: role === "ignore" ? 0.45 : 0.82,
    lineWidth: role === "ignore" ? 1.4 : 2.4,
    dash: role === "ignore" ? [5, 5] : [],
  };
  if (role === "beam") {
    base.lineWidth = 3;
  }
  if (role === "opening") {
    base.lineWidth = 2.8;
    base.dash = [8, 4];
  }
  if (!isActive) return base;
  return {
    ...base,
    alpha: 1,
    lineWidth: base.lineWidth * 1.8,
  };
}

function normalizePreviewTransform(transform = {}) {
  const zoom = Number.isFinite(transform.zoom)
    ? clamp(transform.zoom, MIN_PREVIEW_ZOOM, MAX_PREVIEW_ZOOM)
    : 1;
  const pan = transform.pan && typeof transform.pan === "object" ? transform.pan : {};
  return {
    zoom,
    pan: {
      x: Number.isFinite(pan.x) ? pan.x : 0,
      y: Number.isFinite(pan.y) ? pan.y : 0,
    },
  };
}

export function createDefaultCadPreviewTransform() {
  return normalizePreviewTransform();
}

function getCanvasPoint(canvas, event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  };
}

function updatePreviewDebug(debug) {
  if (typeof window === "undefined") return;
  window[PREVIEW_DEBUG_KEY] = debug;
}

function listEntityPoints(entity = {}) {
  switch (entity.kind) {
    case "LINE":
      return [entity.start, entity.end].map(normalizePoint).filter(Boolean);
    case "LWPOLYLINE":
    case "POLYLINE":
      return (Array.isArray(entity.points) ? entity.points : []).map(normalizePoint).filter(Boolean);
    case "ARC": {
      const center = normalizePoint(entity.center);
      if (!center || !Number.isFinite(entity.radius)) return [];
      return [
        { x: center.x - entity.radius, y: center.y - entity.radius },
        { x: center.x + entity.radius, y: center.y + entity.radius },
      ];
    }
    default:
      return [];
  }
}

function computeBounds(groups = []) {
  let bounds = null;
  for (const group of groups) {
    for (const entity of Array.isArray(group?.entities) ? group.entities : []) {
      for (const point of listEntityPoints(entity)) {
        if (!bounds) {
          bounds = { minX: point.x, minY: point.y, maxX: point.x, maxY: point.y };
          continue;
        }
        bounds.minX = Math.min(bounds.minX, point.x);
        bounds.minY = Math.min(bounds.minY, point.y);
        bounds.maxX = Math.max(bounds.maxX, point.x);
        bounds.maxY = Math.max(bounds.maxY, point.y);
      }
    }
  }
  return bounds;
}

export function createCadPreviewProjector(bounds, width, height) {
  const padding = 26;
  const spanX = Math.max(bounds.maxX - bounds.minX, 0.001);
  const spanY = Math.max(bounds.maxY - bounds.minY, 0.001);
  const availableWidth = Math.max(1, width - padding * 2);
  const availableHeight = Math.max(1, height - padding * 2);
  const scale = Math.min(availableWidth / spanX, availableHeight / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;
  return (point) => ({
    x: offsetX + (point.x - bounds.minX) * scale,
    y: offsetY + (bounds.maxY - point.y) * scale,
  });
}

function drawPolyline(ctx, points, project, closed = false) {
  if (points.length < 2) return;
  const first = project(points[0]);
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  for (let index = 1; index < points.length; index += 1) {
    const next = project(points[index]);
    ctx.lineTo(next.x, next.y);
  }
  if (closed) ctx.closePath();
  ctx.stroke();
}

function normalizeArcAngles(entity = {}) {
  const startAngle = Number.isFinite(entity.startAngle) ? entity.startAngle : 0;
  if (Number.isFinite(entity.angleLength)) {
    return { startAngle, endAngle: startAngle + Math.abs(entity.angleLength) };
  }
  let endAngle = Number.isFinite(entity.endAngle) ? entity.endAngle : startAngle;
  while (endAngle < startAngle) endAngle += Math.PI * 2;
  return { startAngle, endAngle };
}

function drawArc(ctx, entity, project) {
  const center = normalizePoint(entity.center);
  if (!center || !Number.isFinite(entity.radius) || entity.radius <= 0) return;
  const { startAngle, endAngle } = normalizeArcAngles(entity);
  const steps = Math.max(8, Math.ceil((endAngle - startAngle) / (Math.PI / 24)));
  const points = [];
  for (let index = 0; index <= steps; index += 1) {
    const angle = startAngle + ((endAngle - startAngle) * index) / steps;
    points.push({
      x: center.x + Math.cos(angle) * entity.radius,
      y: center.y + Math.sin(angle) * entity.radius,
    });
  }
  drawPolyline(ctx, points, project);
}

function drawEntity(ctx, entity, project) {
  if (entity.kind === "LINE") {
    const points = [entity.start, entity.end].map(normalizePoint).filter(Boolean);
    drawPolyline(ctx, points, project);
    return;
  }
  if (entity.kind === "LWPOLYLINE" || entity.kind === "POLYLINE") {
    const points = (Array.isArray(entity.points) ? entity.points : []).map(normalizePoint).filter(Boolean);
    drawPolyline(ctx, points, project, entity.closed === true);
    return;
  }
  if (entity.kind === "ARC") {
    drawArc(ctx, entity, project);
  }
}

function accumulatePointBounds(bounds, point) {
  if (!point) {
    return bounds;
  }
  if (!bounds) {
    return { minX: point.x, minY: point.y, maxX: point.x, maxY: point.y };
  }
  return {
    minX: Math.min(bounds.minX, point.x),
    minY: Math.min(bounds.minY, point.y),
    maxX: Math.max(bounds.maxX, point.x),
    maxY: Math.max(bounds.maxY, point.y),
  };
}

function createDebugEntityBounds(groups, project) {
  return (Array.isArray(groups) ? groups : []).flatMap((group) => (
    (Array.isArray(group?.entities) ? group.entities : []).map((entity, entityIndex) => {
      const points = listEntityPoints(entity);
      return {
        groupId: typeof group?.id === "string" ? group.id : null,
        sourceEntityId: typeof entity?.sourceEntityId === "string" ? entity.sourceEntityId : null,
        entityIndex,
        kind: typeof entity?.kind === "string" ? entity.kind : null,
        worldBounds: points.reduce(accumulatePointBounds, null),
        screenBounds: points.map(project).reduce(accumulatePointBounds, null),
      };
    })
  ));
}

function bindPreviewInteractions(canvas, groups, options, transform) {
  const onTransformChange = typeof options.onTransformChange === "function"
    ? options.onTransformChange
    : null;

  canvas.onwheel = (event) => {
    if (!onTransformChange) return;
    event.preventDefault();
    event.stopPropagation();
    const point = getCanvasPoint(canvas, event);
    const zoomFactor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
    const nextZoom = clamp(transform.zoom * zoomFactor, MIN_PREVIEW_ZOOM, MAX_PREVIEW_ZOOM);
    const ratio = nextZoom / transform.zoom;
    const nextTransform = {
      zoom: nextZoom,
      pan: {
        x: point.x - (point.x - transform.pan.x) * ratio,
        y: point.y - (point.y - transform.pan.y) * ratio,
      },
    };
    onTransformChange(nextTransform);
    drawCadPreview(canvas, groups, { ...options, transform: nextTransform });
  };

  canvas.onpointerdown = (event) => {
    if (!onTransformChange) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.setPointerCapture?.(event.pointerId);
    canvas.classList.add("is-dragging");
    canvas.__cadPreviewDrag = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      transform,
    };
  };

  canvas.onpointermove = (event) => {
    const drag = canvas.__cadPreviewDrag;
    if (!drag || drag.pointerId !== event.pointerId || !onTransformChange) return;
    event.preventDefault();
    event.stopPropagation();
    const nextTransform = {
      zoom: drag.transform.zoom,
      pan: {
        x: drag.transform.pan.x + event.clientX - drag.clientX,
        y: drag.transform.pan.y + event.clientY - drag.clientY,
      },
    };
    onTransformChange(nextTransform);
    drawCadPreview(canvas, groups, { ...options, transform: nextTransform });
  };

  const endDrag = (event) => {
    const drag = canvas.__cadPreviewDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.releasePointerCapture?.(event.pointerId);
    canvas.classList.remove("is-dragging");
    canvas.__cadPreviewDrag = null;
  };
  canvas.onpointerup = endDrag;
  canvas.onpointercancel = endDrag;
}

export function drawCadPreview(canvas, groups = [], options = {}) {
  if (!(canvas instanceof HTMLCanvasElement)) return;
  const transform = normalizePreviewTransform(options.transform);
  const activeGroupId = typeof options.activeGroupId === "string" ? options.activeGroupId : null;
  bindPreviewInteractions(canvas, groups, options, transform);

  const rect = canvas.getBoundingClientRect();
  const pixelRatio = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(rect.width * pixelRatio));
  const height = Math.max(1, Math.round(rect.height * pixelRatio));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.scale(pixelRatio, pixelRatio);
  ctx.clearRect(0, 0, rect.width, rect.height);
  ctx.fillStyle = "#111116";
  ctx.fillRect(0, 0, rect.width, rect.height);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
  ctx.lineWidth = 1;
  for (let x = 0; x < rect.width; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, rect.height);
    ctx.stroke();
  }
  for (let y = 0; y < rect.height; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(rect.width, y);
    ctx.stroke();
  }

  const bounds = computeBounds(groups);
  const visibleGroups = groups.map((group) => ({
    id: typeof group?.id === "string" ? group.id : null,
    role: group?.userRole || "ignore",
    colorHex: normalizeSourceColorHex(group?.colorHex),
    aciColor: Number.isFinite(group?.aciColor) ? group.aciColor : null,
    entityColors: (Array.isArray(group?.entities) ? group.entities : [])
      .map((entity) => normalizeSourceColorHex(entity?.colorHex))
      .filter(Boolean),
  })).filter((group) => group.id);
  const debugBase = {
    transform,
    activeGroupId,
    visibleGroupIds: visibleGroups.map((group) => group.id),
    visibleGroups,
    bounds,
    canvas: { width: rect.width, height: rect.height },
    zoomLimits: { min: MIN_PREVIEW_ZOOM, max: MAX_PREVIEW_ZOOM },
    coordinateOrientation: "app-world-y-up",
  };
  if (!bounds) {
    ctx.fillStyle = "#a8a496";
    ctx.font = "13px sans-serif";
    ctx.fillText("当前筛选下没有可预览的 CAD 几何", 24, 36);
    ctx.restore();
    canvas.__cadPreviewDebug = debugBase;
    updatePreviewDebug(debugBase);
    return;
  }

  const baseProject = createCadPreviewProjector(bounds, rect.width, rect.height);
  const project = (point) => {
    const projected = baseProject(point);
    return {
      x: projected.x * transform.zoom + transform.pan.x,
      y: projected.y * transform.zoom + transform.pan.y,
    };
  };
  debugBase.entityBounds = createDebugEntityBounds(groups, project);
  const drawGroups = activeGroupId
    ? [
      ...groups.filter((group) => group?.id !== activeGroupId),
      ...groups.filter((group) => group?.id === activeGroupId),
    ]
    : groups;
  for (const group of drawGroups) {
    const role = group?.userRole || "ignore";
    const isActive = activeGroupId && group?.id === activeGroupId;
    const style = getRolePreviewStyle(role, isActive);
    ctx.lineWidth = style.lineWidth;
    ctx.globalAlpha = style.alpha;
    ctx.setLineDash(style.dash);
    ctx.shadowColor = isActive ? "rgba(255, 232, 161, 0.45)" : "transparent";
    ctx.shadowBlur = isActive ? 9 : 0;
    for (const entity of Array.isArray(group?.entities) ? group.entities : []) {
      ctx.strokeStyle = resolveEntitySourceColor(group, entity);
      drawEntity(ctx, entity, project);
    }
    ctx.shadowBlur = 0;
    ctx.setLineDash([]);
  }

  ctx.restore();
  canvas.__cadPreviewDebug = debugBase;
  updatePreviewDebug(debugBase);
}
