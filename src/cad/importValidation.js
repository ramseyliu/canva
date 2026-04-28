import { createCadImportDraft, createCadImportIssue } from "./types.js";
import { CAD_DXF_SUPPORTED_INSUNITS, hasCadDxfExtension } from "./dxfParser.js";

function createError(code, message) {
  return createCadImportIssue({
    code,
    message,
    severity: "error",
  });
}

function normalizeIssues(items) {
  return Array.isArray(items) ? items.map(createCadImportIssue) : [];
}

function normalizeCount(items) {
  return Array.isArray(items) ? items.length : 0;
}

export function validateCadImportHardFailures(input = {}) {
  const filename = typeof input.filename === "string" ? input.filename : "";
  const parserSource = typeof input.parserSource === "string" ? input.parserSource : null;
  const acadVersion = typeof input.acadVersion === "string" ? input.acadVersion : null;
  const insunits = Number.isFinite(input.insunits) ? input.insunits : null;
  const modelSpaceEntityCount = normalizeCount(input.modelSpaceEntities);
  const extractableEntityCount = normalizeCount(input.extractableEntities);
  const errors = [];

  if (!hasCadDxfExtension(filename)) {
    errors.push(
      createError("cad_invalid_extension", "CAD import only accepts .dxf files."),
    );
  } else if (input.parseError) {
    errors.push(
      createError(
        input.parseError.code || "cad_dxf_parse_failed",
        input.parseError.message || "DXF parse failed.",
      ),
    );
  } else if (insunits == null) {
    errors.push(
      createError("cad_missing_insunits", "DXF header must define $INSUNITS as millimeters (4) or centimeters (5)."),
    );
  } else {
    if (!CAD_DXF_SUPPORTED_INSUNITS.includes(insunits)) {
      errors.push(
        createError("cad_unsupported_insunits", "DXF $INSUNITS must be 4 (millimeters) or 5 (centimeters)."),
      );
    }
    if (extractableEntityCount === 0) {
      errors.push(
        createError(
          "cad_empty_modelspace_geometry",
          "ModelSpace must contain at least one extractable LINE, LWPOLYLINE, POLYLINE, or ARC entity.",
        ),
      );
    }
  }

  return {
    parserSource,
    acadVersion,
    insunits,
    passed: errors.length === 0,
    errors,
    warnings: [],
    counts: {
      modelSpaceEntities: modelSpaceEntityCount,
      extractableEntities: extractableEntityCount,
    },
  };
}

export function buildCadImportDraftValidationSkeleton({ source = {}, validation = {} } = {}) {
  const normalizedValidation = {
    passed: Boolean(validation.passed),
    errors: normalizeIssues(validation.errors),
    warnings: normalizeIssues(validation.warnings),
  };

  const draft = createCadImportDraft({
    source: {
      filename: typeof source.filename === "string" ? source.filename : "",
      fileSize: Number.isFinite(source.fileSize) ? source.fileSize : 0,
      acadVersion: typeof validation.acadVersion === "string" ? validation.acadVersion : source.acadVersion,
      insunits: Number.isFinite(validation.insunits) ? validation.insunits : source.insunits,
    },
    validation: normalizedValidation,
    calibration: {},
    groups: [],
  });

  return {
    ...draft,
    parserSource: typeof validation.parserSource === "string" ? validation.parserSource : null,
  };
}
