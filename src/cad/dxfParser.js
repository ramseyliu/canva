import { CAD_PARSER_SOURCE_LOCAL, loadCadParser } from "./parserLoader.js";

export const CAD_DXF_EXTENSION = ".dxf";
export const CAD_DXF_SUPPORTED_INSUNITS = Object.freeze([4, 5]);
export const CAD_DXF_EXTRACTABLE_ENTITY_TYPES = Object.freeze(["LINE", "LWPOLYLINE", "POLYLINE", "ARC"]);

function normalizeFilename(filename) {
  return typeof filename === "string" ? filename.trim() : "";
}

function normalizeText(text) {
  return typeof text === "string" ? text : "";
}

function normalizeEntities(entities) {
  return Array.isArray(entities) ? entities : [];
}

function normalizeNumber(value) {
  return Number.isFinite(value) ? value : null;
}

function normalizeBlockName(entity = {}) {
  return typeof entity.name === "string" && entity.name.trim()
    ? entity.name.trim()
    : typeof entity.block === "string" && entity.block.trim()
      ? entity.block.trim()
      : typeof entity.blockName === "string" && entity.blockName.trim()
        ? entity.blockName.trim()
        : "";
}

function getCadBlock(document, blockName) {
  if (!blockName || !document?.blocks) {
    return null;
  }
  return document.blocks[blockName] || null;
}

function createParseError(code, message, details = {}) {
  return {
    code,
    message: typeof message === "string" && message ? message : "DXF parse failed.",
    ...details,
  };
}

function hasFinitePoint(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y);
}

function hasLineVertices(entity) {
  return Array.isArray(entity?.vertices) && entity.vertices.filter(hasFinitePoint).length >= 2;
}

function hasArcGeometry(entity) {
  return hasFinitePoint(entity?.center) && Number.isFinite(entity?.radius) && entity.radius > 0;
}

async function readFileText(file) {
  if (typeof file?.text === "function") {
    return file.text();
  }
  if (typeof file?.arrayBuffer === "function") {
    const buffer = await file.arrayBuffer();
    return new TextDecoder("utf-8").decode(buffer);
  }
  throw new Error("CAD file input must provide text() or arrayBuffer().");
}

export function hasCadDxfExtension(filename) {
  return normalizeFilename(filename).toLowerCase().endsWith(CAD_DXF_EXTENSION);
}

export function listCadModelSpaceEntities(document) {
  return normalizeEntities(document?.entities).filter((entity) => entity?.inPaperSpace !== true);
}

export function isCadExtractableEntity(entity) {
  switch (entity?.type) {
    case "LINE":
    case "LWPOLYLINE":
    case "POLYLINE":
      return hasLineVertices(entity);
    case "ARC":
      return hasArcGeometry(entity);
    default:
      return false;
  }
}

function isCadResolvableInsertEntity(entity, document, seenBlockNames = new Set()) {
  if (entity?.type !== "INSERT") {
    return false;
  }
  const blockName = normalizeBlockName(entity);
  if (!blockName || seenBlockNames.has(blockName)) {
    return false;
  }
  const block = getCadBlock(document, blockName);
  if (!Array.isArray(block?.entities)) {
    return false;
  }
  const nextSeenBlockNames = new Set(seenBlockNames);
  nextSeenBlockNames.add(blockName);
  return block.entities.some((blockEntity) => (
    isCadExtractableEntity(blockEntity)
    || isCadResolvableInsertEntity(blockEntity, document, nextSeenBlockNames)
  ));
}

export function listCadModelSpaceExtractableEntities(document) {
  return listCadModelSpaceEntities(document).filter((entity) => (
    isCadExtractableEntity(entity)
    || isCadResolvableInsertEntity(entity, document)
  ));
}

function buildBaseParseResult(filename) {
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

export async function parseCadDxfText({ filename, text } = {}) {
  const normalizedFilename = normalizeFilename(filename);
  const result = buildBaseParseResult(normalizedFilename);

  if (!result.isDxfExtension) {
    return result;
  }

  let parserAdapter;
  try {
    parserAdapter = await loadCadParser();
  } catch (error) {
    return {
      ...result,
      parserSource: CAD_PARSER_SOURCE_LOCAL,
      parseError: createParseError("cad_parser_unavailable", error?.message, {
        parserSource: CAD_PARSER_SOURCE_LOCAL,
      }),
    };
  }

  try {
    const document = parserAdapter.createParser().parseSync(normalizeText(text));
    return {
      ...result,
      parserSource: parserAdapter.source,
      document,
      acadVersion: typeof document?.header?.$ACADVER === "string" ? document.header.$ACADVER : null,
      insunits: normalizeNumber(document?.header?.$INSUNITS),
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

export async function parseCadDxfFile({ file } = {}) {
  const filename = normalizeFilename(file?.name);
  const fileSize = Number.isFinite(file?.size) ? file.size : 0;
  const baseResult = buildBaseParseResult(filename);

  if (!baseResult.isDxfExtension) {
    return {
      ...baseResult,
      fileSize,
      textLength: 0,
    };
  }

  try {
    const text = await readFileText(file);
    return {
      fileSize,
      textLength: text.length,
      ...(await parseCadDxfText({ filename, text })),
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
