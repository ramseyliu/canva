const CAD_IMPORT_ID_PREFIX = "cad-import";

function cloneSerializable(value) {
  return value == null ? value : structuredClone(value);
}

function normalizeImportId(importId) {
  const raw = typeof importId === "string" && importId.trim()
    ? importId.trim()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return raw.replace(/[^a-zA-Z0-9_-]+/g, "-");
}

function normalizeSourceId(value, fallback) {
  if (typeof value === "string" && value.trim()) {
    return value.trim().replace(/[^a-zA-Z0-9_-]+/g, "-");
  }
  return fallback;
}

function createImportedId(kind, importId, sourceId, index) {
  const safeKind = normalizeSourceId(kind, "entity");
  const safeSourceId = normalizeSourceId(sourceId, `${safeKind}-${index + 1}`);
  return `${CAD_IMPORT_ID_PREFIX}-${importId}-${safeSourceId}`;
}

function ensureFloorplan(project) {
  project.floorplan ||= {};
  project.floorplan.walls ||= [];
  project.floorplan.beams ||= [];
  project.floorplan.openings ||= [];
}

function withImportMetadata(entity, { kind, importId, index, importMode = null }) {
  const cloned = cloneSerializable(entity) || {};
  const sourceCadId = typeof cloned.id === "string" ? cloned.id : `${kind}-${index + 1}`;
  return {
    ...cloned,
    id: createImportedId(kind, importId, sourceCadId, index),
    importId,
    sourceCadId,
    ...(importMode === "geometry-only" ? { importMode } : {}),
  };
}

function normalizeImportedOpening(opening, wallIdBySourceId) {
  const importedWallId = wallIdBySourceId.get(opening?.wallId);
  if (
    !importedWallId
    || !Number.isFinite(opening?.position)
    || !Number.isFinite(opening?.width)
    || !Number.isFinite(opening?.height)
    || !Number.isFinite(opening?.baseHeight)
  ) {
    return null;
  }

  return {
    id: opening.id,
    wallId: importedWallId,
    position: opening.position,
    width: opening.width,
    height: opening.height,
    baseHeight: opening.baseHeight,
    ...(opening.sourceColorHex ? { sourceColorHex: opening.sourceColorHex } : {}),
    ...(Number.isFinite(opening.sourceAciColor) ? { sourceAciColor: opening.sourceAciColor } : {}),
    ...(opening.importId ? { importId: opening.importId } : {}),
    ...(opening.sourceCadId ? { sourceCadId: opening.sourceCadId } : {}),
    ...(opening.importMode === "geometry-only" ? { importMode: "geometry-only" } : {}),
  };
}

export function createCadImportSceneImportId() {
  return normalizeImportId("");
}

export function writeCadImportToScene(project, commitInput, { importId } = {}) {
  if (!project || typeof project !== "object") {
    throw new Error("CAD import scene writer requires a project.");
  }
  if (commitInput?.units !== "m") {
    throw new Error("CAD import scene writer only accepts meter-based commit input.");
  }

  const normalizedImportId = normalizeImportId(importId);
  const walls = Array.isArray(commitInput?.walls) ? commitInput.walls : [];
  const beams = Array.isArray(commitInput?.beams) ? commitInput.beams : [];
  const openings = Array.isArray(commitInput?.openings) ? commitInput.openings : [];
  const importMode = commitInput?.importMode === "geometry-only" ? "geometry-only" : null;

  ensureFloorplan(project);
  const importedWalls = walls.map((wall, index) => (
    withImportMetadata(wall, { kind: "wall", importId: normalizedImportId, index, importMode })
  ));
  const wallIdBySourceId = new Map(importedWalls.map((wall) => [wall.sourceCadId, wall.id]));

  project.floorplan.walls.push(...importedWalls);
  project.floorplan.beams.push(...beams.map((beam, index) => (
    withImportMetadata(beam, { kind: "beam", importId: normalizedImportId, index, importMode })
  )));
  project.floorplan.openings.push(...openings
    .map((opening, index) => normalizeImportedOpening(
      withImportMetadata(opening, { kind: "opening", importId: normalizedImportId, index, importMode }),
      wallIdBySourceId,
    ))
    .filter(Boolean));

  return {
    importId: normalizedImportId,
    wallCount: walls.length,
    beamCount: beams.length,
    openingCount: openings.length,
    ...(importMode ? { importMode } : {}),
  };
}
