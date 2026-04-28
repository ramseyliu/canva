const CAD_OCS_AXIS_EPSILON = 1 / 64;
const CAD_VECTOR_EPSILON = 1e-12;

const CAD_WORLD_Y_AXIS = Object.freeze({ x: 0, y: 1, z: 0 });
const CAD_WORLD_Z_AXIS = Object.freeze({ x: 0, y: 0, z: 1 });
const CAD_DEFAULT_EXTRUSION = Object.freeze({ x: 0, y: 0, z: 1 });

function normalizeFiniteNumber(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function vectorLength(vector) {
  return Math.hypot(vector.x, vector.y, vector.z);
}

function normalizeVector(vector, fallback = CAD_DEFAULT_EXTRUSION) {
  const candidate = {
    x: normalizeFiniteNumber(vector?.x, fallback.x),
    y: normalizeFiniteNumber(vector?.y, fallback.y),
    z: normalizeFiniteNumber(vector?.z, fallback.z),
  };
  const length = vectorLength(candidate);
  if (length <= CAD_VECTOR_EPSILON) {
    return { ...fallback };
  }
  return {
    x: candidate.x / length,
    y: candidate.y / length,
    z: candidate.z / length,
  };
}

function crossProduct(left, right) {
  return {
    x: left.y * right.z - left.z * right.y,
    y: left.z * right.x - left.x * right.z,
    z: left.x * right.y - left.y * right.x,
  };
}

function getRawExtrusionVector(source = {}) {
  if (source?.extrusionDirection && typeof source.extrusionDirection === "object") {
    return source.extrusionDirection;
  }
  return {
    x: source?.extrusionDirectionX,
    y: source?.extrusionDirectionY,
    z: source?.extrusionDirectionZ,
  };
}

export function normalizeCadExtrusion(source = {}) {
  return normalizeVector(getRawExtrusionVector(source), CAD_DEFAULT_EXTRUSION);
}

export function isDefaultCadExtrusion(source = {}) {
  const extrusion = normalizeCadExtrusion(source);
  return (
    Math.abs(extrusion.x - CAD_DEFAULT_EXTRUSION.x) <= CAD_VECTOR_EPSILON
    && Math.abs(extrusion.y - CAD_DEFAULT_EXTRUSION.y) <= CAD_VECTOR_EPSILON
    && Math.abs(extrusion.z - CAD_DEFAULT_EXTRUSION.z) <= CAD_VECTOR_EPSILON
  );
}

export function getCadOcsAxes(source = {}) {
  const zAxis = normalizeCadExtrusion(source);
  const arbitraryAxis = Math.abs(zAxis.x) < CAD_OCS_AXIS_EPSILON && Math.abs(zAxis.y) < CAD_OCS_AXIS_EPSILON
    ? CAD_WORLD_Y_AXIS
    : CAD_WORLD_Z_AXIS;
  const xAxis = normalizeVector(crossProduct(arbitraryAxis, zAxis), { x: 1, y: 0, z: 0 });
  const yAxis = normalizeVector(crossProduct(zAxis, xAxis), { x: 0, y: 1, z: 0 });
  return { xAxis, yAxis, zAxis };
}

export function transformCadOcsPointToWcs(point = {}, source = {}) {
  const x = normalizeFiniteNumber(point.x);
  const y = normalizeFiniteNumber(point.y);
  const z = normalizeFiniteNumber(point.z);
  const { xAxis, yAxis, zAxis } = getCadOcsAxes(source);
  return {
    x: (xAxis.x * x) + (yAxis.x * y) + (zAxis.x * z),
    y: (xAxis.y * x) + (yAxis.y * y) + (zAxis.y * z),
    z: (xAxis.z * x) + (yAxis.z * y) + (zAxis.z * z),
  };
}
