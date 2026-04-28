import { createCadImportCalibration, createCadImportDraft } from "./types.js";
import { groupCadEntities } from "./grouping.js";
import { buildCadImportReport } from "./importReport.js";

function normalizePoint(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y)
    ? { x: point.x, y: point.y }
    : { x: 0, y: 0 };
}

function normalizeBounds(bounds) {
  if (!bounds || typeof bounds !== "object") {
    return null;
  }
  const minX = Number.isFinite(bounds.minX) ? bounds.minX : null;
  const minY = Number.isFinite(bounds.minY) ? bounds.minY : null;
  const maxX = Number.isFinite(bounds.maxX) ? bounds.maxX : null;
  const maxY = Number.isFinite(bounds.maxY) ? bounds.maxY : null;
  if (minX === null || minY === null || maxX === null || maxY === null) {
    return null;
  }
  return { minX, minY, maxX, maxY };
}

export function getCadSourceUnitFromInsunits(insunits) {
  if (insunits === 4) {
    return "mm";
  }
  if (insunits === 5) {
    return "cm";
  }
  return null;
}

export function getCadScaleToMetersFromInsunits(insunits) {
  if (insunits === 4) {
    return 0.001;
  }
  if (insunits === 5) {
    return 0.01;
  }
  return null;
}

export function createCadImportCalibrationFromSource({ source = {}, calibration = {} } = {}) {
  return createCadImportCalibration({
    sourceUnit: typeof calibration.sourceUnit === "string"
      ? calibration.sourceUnit
      : getCadSourceUnitFromInsunits(source.insunits),
    scaleToMeters: Number.isFinite(calibration.scaleToMeters)
      ? calibration.scaleToMeters
      : getCadScaleToMetersFromInsunits(source.insunits),
    originOffset: normalizePoint(calibration.originOffset),
    bounds: normalizeBounds(calibration.bounds),
  });
}

export function buildCadImportDraft({ source = {}, validation = {}, calibration = {}, entities = [] } = {}) {
  return createCadImportDraft({
    source,
    validation,
    calibration: createCadImportCalibrationFromSource({ source, calibration }),
    groups: groupCadEntities(entities),
  });
}

export function buildCadImportDraftArtifacts({ source = {}, validation = {}, calibration = {}, entities = [], errors = [], warnings = [] } = {}) {
  const draft = buildCadImportDraft({ source, validation, calibration, entities });
  const report = buildCadImportReport({ errors, warnings, validation });
  return { draft, report };
}
