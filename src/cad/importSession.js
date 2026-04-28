import {
  CAD_IMPORT_COMMIT_PAYLOAD_KIND,
  CAD_IMPORT_SCENE_UNITS,
  createCadImportCommitInput,
  createCadImportDraft,
  createCadImportSource,
} from "./types.js";

function cloneSerializable(value) {
  return value == null ? value : structuredClone(value);
}

function buildCadImportSession(status, { source = {}, draft = {}, normalizedCommitInput = null } = {}) {
  const normalizedSource = createCadImportSource(source);
  return {
    status,
    source: normalizedSource,
    draft: createCadImportDraft({ ...draft, source: normalizedSource }),
    normalizedCommitInput: normalizedCommitInput == null ? null : createCadImportCommitInput(normalizedCommitInput),
  };
}

export function createEmptyCadImportSession(source = {}) {
  return buildCadImportSession("idle", { source });
}

export function createCadImportDraftSession({ source = {}, draft = {} } = {}) {
  return buildCadImportSession("draft-ready", { source, draft });
}

export function createCadImportCommitReadySession({ source = {}, draft = {}, normalizedCommitInput = {} } = {}) {
  return buildCadImportSession("commit-ready", { source, draft, normalizedCommitInput });
}

export function cloneCadImportSession(session) {
  return cloneSerializable(session);
}

export function buildCadImportCommitPayload(input = {}) {
  const normalized = createCadImportCommitInput(input);
  if (normalized.units !== CAD_IMPORT_SCENE_UNITS) {
    throw new Error(`CAD import commit payload must use ${CAD_IMPORT_SCENE_UNITS} units.`);
  }
  return {
    kind: CAD_IMPORT_COMMIT_PAYLOAD_KIND,
    units: normalized.units,
    walls: normalized.walls,
    beams: normalized.beams,
    openings: normalized.openings,
    originOffset: normalized.originOffset,
    report: normalized.report,
  };
}
