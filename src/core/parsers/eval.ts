import { asRecord, extractJsonPayload } from "./json";

export interface EvalValue {
  numeric: number | null;
  text?: string;
  error?: string;
  /** Set when qlik-cli or the Engine crashed instead of returning a value. */
  evaluationError?: string;
}

/**
 * Parses numeric output from `qlik app eval "<expression>" --app <appId> --json`.
 * Handles JSON arrays of row objects, Qlik Engine hypercube matrices, direct cells,
 * scalar values, and plain-text table fallbacks.
 */
export function parseEvalOutput(output: string, expression?: string): EvalValue {
  const trimmed = output.trim();
  if (!trimmed) {
    return { numeric: null, error: "Empty output from qlik app eval." };
  }

  const payload = extractJsonPayload(trimmed);
  if (payload !== undefined) {
    return extractFromJson(payload, expression);
  }

  return parsePlainTextTable(trimmed);
}

function extractFromJson(payload: unknown, expression?: string): EvalValue {
  if (typeof payload === "number") {
    return Number.isFinite(payload)
      ? { numeric: payload, text: String(payload) }
      : { numeric: null, text: String(payload), error: `Non-finite number: ${payload}` };
  }
  if (typeof payload === "string") {
    return parseNumericText(payload);
  }
  if (payload === null || typeof payload === "boolean") {
    return { numeric: null, text: String(payload), error: `Non-numeric result: ${String(payload)}` };
  }

  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return { numeric: null, error: "qlik app eval returned no rows." };
    }
    const first = payload[0];
    if (Array.isArray(first)) {
      if (first.length === 0) {
        return { numeric: null, error: "qlik app eval returned an empty row." };
      }
      return extractFromJson(first[0], expression);
    }
    return extractFromJson(first, expression);
  }

  const record = asRecord(payload);
  if (!record) {
    return { numeric: null, error: "Unexpected output shape from qlik app eval." };
  }

  const layout = asRecord(record.qLayout);
  if (layout) {
    return extractFromJson(layout, expression);
  }

  const hyperCubeCell = extractHyperCubeCell(record);
  if (hyperCubeCell !== undefined) {
    return extractCell(hyperCubeCell);
  }

  if ("qNum" in record || "qText" in record) {
    return extractCell(record);
  }

  for (const wrapperKey of ["data", "rows", "items"]) {
    if (Array.isArray(record[wrapperKey])) {
      return extractFromJson(record[wrapperKey], expression);
    }
  }

  for (const valueKey of ["value", "result"]) {
    if (valueKey in record) {
      return extractFromJson(record[valueKey], expression);
    }
  }

  if (expression && expression in record) {
    return extractFromJson(record[expression], expression);
  }

  const values = Object.values(record);
  if (values.length > 0) {
    return extractFromJson(values[0], expression);
  }

  return { numeric: null, error: "qlik app eval returned an empty object." };
}

function extractHyperCubeCell(record: Record<string, unknown>): Record<string, unknown> | undefined {
  const hyperCube = asRecord(record.qHyperCube) ?? record;
  const grandTotal = Array.isArray(hyperCube.qGrandTotalRow) ? hyperCube.qGrandTotalRow : undefined;
  if (grandTotal && grandTotal.length > 0) {
    return asRecord(grandTotal[0]);
  }
  const pages = Array.isArray(hyperCube.qDataPages) ? hyperCube.qDataPages : undefined;
  const firstPage = pages && pages.length > 0 ? asRecord(pages[0]) : undefined;
  const matrix = Array.isArray(firstPage?.qMatrix)
    ? firstPage.qMatrix
    : Array.isArray(hyperCube.qMatrix)
      ? hyperCube.qMatrix
      : undefined;
  if (!matrix || matrix.length === 0 || !Array.isArray(matrix[0]) || matrix[0].length === 0) {
    return undefined;
  }
  return asRecord(matrix[0][0]);
}

function extractCell(cell: Record<string, unknown>): EvalValue {
  const text = typeof cell.qText === "string" ? cell.qText.trim() : undefined;
  const qNum = cell.qNum;
  if (typeof qNum === "number" && Number.isFinite(qNum)) {
    return { numeric: qNum, text: text ?? String(qNum) };
  }
  if (typeof qNum === "string") {
    const parsedNum = parseNumericText(qNum);
    if (parsedNum.numeric !== null) {
      return { numeric: parsedNum.numeric, text: text ?? parsedNum.text };
    }
  }
  if (text !== undefined) {
    return parseNumericText(text);
  }
  return { numeric: null, error: "Cell returned by qlik app eval has no numeric value." };
}

function parsePlainTextTable(text: string): EvalValue {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^[-+=|:\s]+$/.test(line));
  if (lines.length === 0) {
    return { numeric: null, error: "Empty output from qlik app eval." };
  }
  const candidate = lines[lines.length - 1]!;
  return parseNumericText(candidate);
}

export function parseNumericText(raw: string): EvalValue {
  const text = raw.trim();
  if (!text || text === "-" || /^nan$/i.test(text) || /^null$/i.test(text)) {
    return { numeric: null, text, error: `Expression evaluated to non-numeric value "${text || "(empty)"}".` };
  }
  // Strip ASCII thousands grouping commas (e.g. "1,234,567.89") while rejecting arbitrary strings.
  const normalized = text.replace(/,/g, "");
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) {
    return { numeric: null, text, error: `Expression evaluated to non-numeric value "${text}".` };
  }
  const value = Number(normalized);
  if (!Number.isFinite(value)) {
    return { numeric: null, text, error: `Expression evaluated to non-finite value "${text}".` };
  }
  return { numeric: value, text };
}
