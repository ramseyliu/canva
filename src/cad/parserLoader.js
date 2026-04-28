export const CAD_PARSER_SOURCE_LOCAL = "local";

let parserAdapterPromise = null;

function createParserFactory(moduleNamespace) {
  const ParserConstructor = moduleNamespace?.default ?? moduleNamespace?.DxfParser;
  if (typeof ParserConstructor !== "function") {
    throw new Error("DXF parser dependency did not expose a constructor.");
  }
  return () => new ParserConstructor();
}

export async function loadCadParser() {
  if (!parserAdapterPromise) {
    parserAdapterPromise = import("dxf-parser")
      .then((moduleNamespace) => ({
        source: CAD_PARSER_SOURCE_LOCAL,
        createParser: createParserFactory(moduleNamespace),
      }))
      .catch((error) => {
        parserAdapterPromise = null;
        throw error;
      });
  }

  return parserAdapterPromise;
}
