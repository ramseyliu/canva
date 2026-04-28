export const CAD_IMPORT_ROLE_VALUES = Object.freeze(["wall", "beam", "opening", "ignore"]);
export const CAD_IMPORT_SESSION_STATUS_VALUES = Object.freeze(["idle", "draft-ready", "commit-ready"]);
export const CAD_IMPORT_SCENE_UNITS = "m";
export const CAD_IMPORT_COMMIT_PAYLOAD_KIND = "cad-import-commit";

function cloneList(items) {
  return Array.isArray(items) ? structuredClone(items) : [];
}

function cloneRecord(value) {
  return value && typeof value === "object" ? structuredClone(value) : null;
}

function clonePlainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? structuredClone(value) : {};
}

function normalizePoint2(point) {
  return {
    x: Number.isFinite(point?.x) ? point.x : 0,
    y: Number.isFinite(point?.y) ? point.y : 0,
  };
}

export function createCadImportIssue(issue = {}) {
  return {
    code: typeof issue.code === "string" ? issue.code : "",
    message: typeof issue.message === "string" ? issue.message : "",
    severity: issue.severity === "error" ? "error" : "warning",
    groupId: typeof issue.groupId === "string" ? issue.groupId : null,
  };
}

export function createCadImportSource(source = {}) {
  return {
    filename: typeof source.filename === "string" ? source.filename : "",
    fileSize: Number.isFinite(source.fileSize) ? source.fileSize : 0,
    acadVersion: typeof source.acadVersion === "string" ? source.acadVersion : null,
    insunits: Number.isFinite(source.insunits) ? source.insunits : null,
  };
}

export function createCadImportValidation(validation = {}) {
  return {
    passed: Boolean(validation.passed),
    errors: cloneList(validation.errors).map(createCadImportIssue),
    warnings: cloneList(validation.warnings).map(createCadImportIssue),
  };
}

export function createCadImportCalibration(calibration = {}) {
  return {
    sourceUnit: typeof calibration.sourceUnit === "string" ? calibration.sourceUnit : null,
    scaleToMeters: Number.isFinite(calibration.scaleToMeters) ? calibration.scaleToMeters : null,
    originOffset: normalizePoint2(calibration.originOffset),
    bounds: cloneRecord(calibration.bounds),
  };
}

export function createCadImportGroup(group = {}) {
  const role = CAD_IMPORT_ROLE_VALUES.includes(group.userRole) ? group.userRole : "ignore";
  return {
    id: typeof group.id === "string" ? group.id : "",
    layerName: typeof group.layerName === "string" ? group.layerName : "",
    aciColor: Number.isFinite(group.aciColor) ? group.aciColor : null,
    colorHex: typeof group.colorHex === "string" ? group.colorHex : "",
    entityCount: Number.isFinite(group.entityCount) ? group.entityCount : 0,
    totalLengthMeters: Number.isFinite(group.totalLengthMeters) ? group.totalLengthMeters : 0,
    suggestedRole: CAD_IMPORT_ROLE_VALUES.includes(group.suggestedRole) ? group.suggestedRole : "ignore",
    userRole: role,
    entities: cloneList(group.entities),
  };
}

export function createCadImportProfile(profile = {}) {
  if (!profile || typeof profile !== "object" || typeof profile.id !== "string" || !profile.id) {
    return null;
  }
  return {
    id: profile.id,
    label: typeof profile.label === "string" ? profile.label : profile.id,
    defaults: clonePlainObject(profile.defaults),
    roleHints: cloneList(profile.roleHints),
  };
}

export function createCadImportDraft(draft = {}) {
  return {
    source: createCadImportSource(draft.source),
    validation: createCadImportValidation(draft.validation),
    calibration: createCadImportCalibration(draft.calibration),
    importProfile: createCadImportProfile(draft.importProfile),
    groups: cloneList(draft.groups).map(createCadImportGroup),
  };
}

export function createCadImportReport(report = {}) {
  return {
    errors: cloneList(report.errors).map(createCadImportIssue),
    warnings: cloneList(report.warnings).map(createCadImportIssue),
  };
}

export function createCadImportCommitInput(input = {}) {
  return {
    units: input.units || CAD_IMPORT_SCENE_UNITS,
    walls: cloneList(input.walls),
    beams: cloneList(input.beams),
    openings: cloneList(input.openings),
    originOffset: normalizePoint2(input.originOffset),
    report: createCadImportReport(input.report),
  };
}
