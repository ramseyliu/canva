import {
  hasCadDxfExtension,
  listCadModelSpaceEntities,
  listCadModelSpaceExtractableEntities,
  parseCadDxfFile,
  parseCadDxfText,
} from "./dxfParser.js";
import { validateCadImportHardFailures } from "./importValidation.js";
import { buildCadImportDraftArtifacts, createCadImportCalibrationFromSource, getCadScaleToMetersFromInsunits } from "./importDraft.js";
import { buildCadImportReport } from "./importReport.js";
import { postprocessCadDraft } from "./postprocess.js";
import { createCadImportCommitInput } from "./types.js";
import { createCadImportCommitReadySession, createCadImportDraftSession } from "./importSession.js";
import { extractCadDraftGeometryFromEntities } from "./entityExtraction.js";
import { recognizeCadSemanticRoles } from "./semanticRecognition.js";
import { applyCadImportProfileToDraft } from "./importProfile.js";

const BROWSER_DXF_PARSER_SOURCE = "local";
let browserDxfParserPromise = null;

function normalizeString(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function normalizeFiniteNumber(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function isBrowserRuntime() {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

function createParseError(code, message, details = {}) {
  return {
    code,
    message: typeof message === "string" && message ? message : "DXF parse failed.",
    ...details,
  };
}

async function loadBrowserDxfParser() {
  if (!browserDxfParserPromise) {
    browserDxfParserPromise = import("../../node_modules/dxf-parser/dist/dxf-parser.js")
      .then((moduleNamespace) => {
        const ParserConstructor = moduleNamespace?.default
          ?? moduleNamespace?.DxfParser
          ?? window.DxfParser;
        if (typeof ParserConstructor !== "function") {
          throw new Error("DXF parser dependency did not expose a constructor.");
        }
        return {
          source: BROWSER_DXF_PARSER_SOURCE,
          createParser: () => new ParserConstructor(),
        };
      })
      .catch((error) => {
        browserDxfParserPromise = null;
        throw error;
      });
  }
  return browserDxfParserPromise;
}

function buildBaseBrowserParseResult(filename) {
  return {
    filename,
    isDxfExtension: hasCadDxfExtension(filename),
    parserSource: null,
    document: null,
    acadVersion: null,
    insunits: null,
    modelSpaceEntities: [],
    extractableEntities: [],
    parseError: null,
  };
}

async function parseCadDxfTextForWorkflow({ filename = "", text = "" } = {}) {
  if (!isBrowserRuntime()) {
    return parseCadDxfText({ filename, text });
  }

  const result = buildBaseBrowserParseResult(filename);
  if (!result.isDxfExtension) {
    return result;
  }

  let parserAdapter;
  try {
    parserAdapter = await loadBrowserDxfParser();
  } catch (error) {
    return {
      ...result,
      parserSource: BROWSER_DXF_PARSER_SOURCE,
      parseError: createParseError("cad_parser_unavailable", error?.message, {
        parserSource: BROWSER_DXF_PARSER_SOURCE,
      }),
    };
  }

  try {
    const document = parserAdapter.createParser().parseSync(normalizeString(text));
    return {
      ...result,
      parserSource: parserAdapter.source,
      document,
      acadVersion: typeof document?.header?.$ACADVER === "string" ? document.header.$ACADVER : null,
      insunits: Number.isFinite(document?.header?.$INSUNITS) ? document.header.$INSUNITS : null,
      modelSpaceEntities: listCadModelSpaceEntities(document),
      extractableEntities: listCadModelSpaceExtractableEntities(document),
    };
  } catch (error) {
    return {
      ...result,
      parserSource: parserAdapter.source,
      parseError: createParseError("cad_dxf_parse_failed", error?.message, {
        parserSource: parserAdapter.source,
      }),
    };
  }
}

async function parseCadDxfFileForWorkflow({ file } = {}) {
  if (!isBrowserRuntime()) {
    return parseCadDxfFile({ file });
  }

  const filename = normalizeString(file?.name);
  const fileSize = Number.isFinite(file?.size) ? file.size : 0;
  const baseResult = buildBaseBrowserParseResult(filename);
  if (!baseResult.isDxfExtension) {
    return {
      ...baseResult,
      fileSize,
      textLength: 0,
    };
  }

  try {
    const text = typeof file?.text === "function" ? await file.text() : "";
    return {
      fileSize,
      textLength: text.length,
      ...(await parseCadDxfTextForWorkflow({ filename, text })),
    };
  } catch (error) {
    return {
      ...baseResult,
      fileSize,
      textLength: 0,
      parseError: createParseError("cad_file_read_failed", error?.message),
    };
  }
}

function createCalibrationForParsedDraft(source, rawModelSpaceEntities, calibration = {}, parseResult = {}) {
  const scaleToMeters = getCadScaleToMetersFromInsunits(source.insunits);
  if (!Number.isFinite(scaleToMeters) || scaleToMeters <= 0) {
    return {
      calibration: createCadImportCalibrationFromSource({ source, calibration }),
      entities: [],
      warnings: [],
    };
  }

  const normalized = extractCadDraftGeometryFromEntities(rawModelSpaceEntities, scaleToMeters, {
    blocks: parseResult?.document?.blocks,
  });
  const sourceCalibration = createCadImportCalibrationFromSource({
    source,
    calibration: {
      ...calibration,
      bounds: calibration.bounds ?? (normalized.bounds
        ? {
          minX: 0,
          minY: 0,
          maxX: normalized.bounds.maxX - normalized.bounds.minX,
          maxY: normalized.bounds.maxY - normalized.bounds.minY,
        }
        : null),
      originOffset: calibration.originOffset ?? (normalized.bounds
        ? { x: normalized.bounds.minX, y: normalized.bounds.minY }
        : { x: 0, y: 0 }),
    },
  });

  return {
    calibration: sourceCalibration,
    entities: normalized.entities,
    warnings: normalized.warnings,
  };
}

function createDraftResultEnvelope({ source, validation, draft, report, parserSource, normalizedCommitInput = null }) {
  const session = normalizedCommitInput == null
    ? createCadImportDraftSession({ source, draft })
    : createCadImportCommitReadySession({ source, draft, normalizedCommitInput });

  return {
    source: draft.source,
    validation: draft.validation,
    draft,
    report,
    parserSource: typeof parserSource === "string" ? parserSource : null,
    session,
    normalizedCommitInput,
  };
}

function createSourceFromParseResult(parseResult, { filename = "", fileSize = 0 } = {}) {
  return {
    filename: normalizeString(filename, parseResult?.filename || ""),
    fileSize: normalizeFiniteNumber(fileSize, 0),
    acadVersion: typeof parseResult?.acadVersion === "string" ? parseResult.acadVersion : null,
    insunits: Number.isFinite(parseResult?.insunits) ? parseResult.insunits : null,
  };
}

function buildDraftArtifactsForParseResult(parseResult, { filename = "", fileSize = 0, calibration = {} } = {}) {
  const source = createSourceFromParseResult(parseResult, { filename, fileSize });
  const validation = validateCadImportHardFailures({ filename: source.filename, ...parseResult });

  if (!validation.passed) {
    const { draft, report } = buildCadImportDraftArtifacts({
      source,
      validation,
      calibration,
      entities: [],
    });
    return { source, validation, draft, report };
  }

  const normalized = createCalibrationForParsedDraft(source, parseResult.modelSpaceEntities, calibration, parseResult);
  const draftValidation = {
    ...validation,
    warnings: [
      ...(Array.isArray(validation.warnings) ? validation.warnings : []),
      ...(Array.isArray(normalized.warnings) ? normalized.warnings : []),
    ],
  };
  const { draft, report } = buildCadImportDraftArtifacts({
    source,
    validation: draftValidation,
    calibration: normalized.calibration,
    entities: normalized.entities,
  });
  return { source, validation: draftValidation, draft: applyCadImportProfileToDraft(recognizeCadSemanticRoles(draft)), report };
}

export async function createCadImportSessionFromText({ filename = "", text = "", fileSize, calibration = {} } = {}) {
  const parseResult = await parseCadDxfTextForWorkflow({ filename, text });
  const artifacts = buildDraftArtifactsForParseResult(parseResult, {
    filename,
    fileSize: Number.isFinite(fileSize) ? fileSize : normalizeString(text).length,
    calibration,
  });
  return createDraftResultEnvelope({
    ...artifacts,
    parserSource: parseResult.parserSource,
  });
}

export async function createCadImportSessionFromFile({ file, calibration = {} } = {}) {
  const parseResult = await parseCadDxfFileForWorkflow({ file });
  const artifacts = buildDraftArtifactsForParseResult(parseResult, {
    filename: file?.name || "",
    fileSize: parseResult.fileSize,
    calibration,
  });
  return createDraftResultEnvelope({
    ...artifacts,
    parserSource: parseResult.parserSource,
  });
}

export function finalizeCadImportDraft(draft, { defaults = {} } = {}) {
  const profileDefaults = draft?.importProfile?.defaults && typeof draft.importProfile.defaults === "object"
    ? draft.importProfile.defaults
    : {};
  const normalizedCommitInput = postprocessCadDraft({
    groups: draft?.groups,
    calibration: draft?.calibration,
    defaults: {
      ...profileDefaults,
      ...defaults,
    },
  });

  return createCadImportCommitInput({
    ...normalizedCommitInput,
    report: buildCadImportReport({
      errors: normalizedCommitInput?.report?.errors,
      warnings: normalizedCommitInput?.report?.warnings,
      validation: draft?.validation,
    }),
  });
}

export function finalizeCadImportSession(draft, { defaults = {} } = {}) {
  const normalizedCommitInput = finalizeCadImportDraft(draft, { defaults });
  return createDraftResultEnvelope({
    source: draft?.source || {},
    validation: draft?.validation || {},
    draft,
    report: normalizedCommitInput.report,
    parserSource: null,
    normalizedCommitInput,
  });
}
