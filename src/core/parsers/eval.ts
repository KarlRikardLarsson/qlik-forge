import { asRecord, extractJsonPayload } from "./json";

export interface EvalValue {
  numeric: number | null;
  text?: string;
  error?: string;
  /** Set when qlik-cli or the Engine crashed, or returned an object id instead of a cell value. */
  evaluationError?: string;
}

export interface EvalRow {
  dimension?: string;
  value: EvalValue;
}

const GUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

/** Parses every hypercube row, optionally treating the first column as a dimension value. */
export function parseEvalRows(output: string, options: { dimension?: boolean } = {}): EvalRow[] {
  const trimmed = output.trim();
  if (!trimmed) {
    return [{ value: { numeric: null, error: "Empty output from qlik app eval." } }];
  }
  const payload = extractJsonPayload(trimmed);
  if (payload === undefined) {
    return [{ value: parsePlainTextTable(trimmed) }];
  }
  const matrix = extractHyperCubeMatrix(payload);
  if (!matrix) {
    return [{ value: extractFromJson(payload) }];
  }
  if (matrix.length === 0) {
    return [{ value: missingHyperCubeValue(payload) }];
  }
  return matrix.map((row) => {
    if (!Array.isArray(row) || row.length === 0) {
      return { value: { numeric: null, evaluationError: "Hypercube row has no cells." } };
    }
    if (options.dimension) {
      const dimCell = asRecord(row[0]);
      const measureCell = asRecord(row[row.length - 1]);
      const dimension =
        (typeof dimCell?.qText === "string" && dimCell.qText) ||
        (dimCell?.qNum !== undefined ? String(dimCell.qNum) : undefined);
      return {
        ...(dimension !== undefined ? { dimension } : {}),
        value: measureCell ? extractCell(measureCell) : { numeric: null, evaluationError: "Hypercube row is missing a measure cell." },
      };
    }
    const cell = asRecord(row[0]);
    return { value: cell ? extractCell(cell) : extractFromJson(row[0]) };
  });
}

export function isObjectIdText(value: string | undefined): boolean {
  return Boolean(value && GUID_PATTERN.test(value.trim()));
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

  if (record.qHyperCube !== undefined || record.qDataPages !== undefined || record.qMatrix !== undefined) {
    const hyperCubeCell = extractHyperCubeCell(record);
    if (hyperCubeCell !== undefined) {
      return extractCell(hyperCubeCell);
    }
    return missingHyperCubeValue(record);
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

  if (looksLikeEngineObject(record)) {
    return missingHyperCubeValue(record);
  }

  const values = Object.values(record);
  if (values.length > 0) {
    return extractFromJson(values[0], expression);
  }

  return { numeric: null, error: "qlik app eval returned an empty object." };
}

function looksLikeEngineObject(record: Record<string, unknown>): boolean {
  const info = asRecord(record.qInfo);
  return Boolean(
    info ||
      record.qHyperCube ||
      record.qLayout ||
      (typeof record.qId === "string" && isObjectIdText(record.qId)),
  );
}

function missingHyperCubeValue(payload: unknown): EvalValue {
  const record = asRecord(payload);
  const layout = asRecord(record?.qLayout) ?? record;
  const info = asRecord(layout?.qInfo) ?? asRecord(record?.qInfo);
  const objectId =
    (typeof info?.qId === "string" && info.qId) ||
    (typeof layout?.qId === "string" && layout.qId) ||
    undefined;
  return {
    numeric: null,
    evaluationError: objectId
      ? `Engine layout returned object id "${objectId}" instead of a hypercube cell value.`
      : "Engine layout has no hypercube cell value.",
  };
}

function extractHyperCubeMatrix(payload: unknown): unknown[] | undefined {
  const record = asRecord(payload);
  if (!record) {
    if (Array.isArray(payload) && payload.length > 0 && Array.isArray(payload[0])) {
      return payload;
    }
    return undefined;
  }
  const layout = asRecord(record.qLayout) ?? record;
  const hyperCube = asRecord(layout.qHyperCube) ?? layout;
  const pages = Array.isArray(hyperCube.qDataPages)
    ? hyperCube.qDataPages
    : Array.isArray(record.qDataPages)
      ? record.qDataPages
      : Array.isArray(payload)
        ? payload
        : undefined;
  const firstPage = pages && pages.length > 0 ? asRecord(pages[0]) ?? (Array.isArray(pages[0]) ? { qMatrix: pages } : undefined) : undefined;
  if (Array.isArray(firstPage?.qMatrix)) {
    return firstPage.qMatrix;
  }
  if (Array.isArray(hyperCube.qMatrix)) {
    return hyperCube.qMatrix;
  }
  if (Array.isArray(pages) && pages.length > 0 && Array.isArray(pages[0]) && Array.isArray((pages[0] as unknown[])[0])) {
    return pages as unknown[];
  }
  return undefined;
}

function extractHyperCubeCell(record: Record<string, unknown>): Record<string, unknown> | undefined {
  const hyperCube = asRecord(record.qHyperCube) ?? record;
  const grandTotal = Array.isArray(hyperCube.qGrandTotalRow) ? hyperCube.qGrandTotalRow : undefined;
  if (grandTotal && grandTotal.length > 0) {
    const measureCell = asRecord(grandTotal[grandTotal.length - 1]) ?? asRecord(grandTotal[0]);
    if (isEvalCell(measureCell)) {
      return measureCell;
    }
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
  const row = matrix[0];
  const cell = asRecord(row[row.length - 1]) ?? asRecord(row[0]);
  if (isEvalCell(cell)) {
    return cell;
  }
  return undefined;
}

function isEvalCell(cell: Record<string, unknown> | undefined): cell is Record<string, unknown> {
  return Boolean(cell && ("qNum" in cell || "qText" in cell || cell.qIsNull === true));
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
  if (text !== undefined && text !== "" && text !== "-" && !/^nan$/i.test(text) && !/^null$/i.test(text) && !/^n\/a$/i.test(text)) {
    return parseNumericText(text);
  }
  if (isBlankEngineCell(cell, text, qNum)) {
    return { numeric: null, text: text || "-" };
  }
  if (text !== undefined) {
    return parseNumericText(text);
  }
  return { numeric: null, evaluationError: "Cell returned by qlik app eval has no numeric or text value." };
}

function isBlankEngineCell(cell: Record<string, unknown>, text: string | undefined, qNum: unknown): boolean {
  if (cell.qIsNull === true) {
    return true;
  }
  const numericBlank =
    qNum === null ||
    qNum === undefined ||
    qNum === "NaN" ||
    (typeof qNum === "number" && !Number.isFinite(qNum));
  const textBlank =
    cell.qText === null ||
    cell.qText === undefined ||
    text === "" ||
    text === "-" ||
    (text !== undefined && (/^nan$/i.test(text) || /^null$/i.test(text) || /^n\/a$/i.test(text)));
  return numericBlank && textBlank && ("qNum" in cell || "qText" in cell || "qIsNull" in cell);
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
  if (!text || text === "-" || /^nan$/i.test(text) || /^null$/i.test(text) || /^n\/a$/i.test(text)) {
    return { numeric: null, text, error: `Expression evaluated to non-numeric value "${text || "(empty)"}".` };
  }
  if (isObjectIdText(text)) {
    return {
      numeric: null,
      evaluationError: `Engine returned object id "${text}" instead of a cell value.`,
    };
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

export function isEmptyEval(value: EvalValue): boolean {
  if (value.evaluationError) {
    return false;
  }
  if (value.numeric !== null) {
    return false;
  }
  const text = (value.text ?? "").trim();
  return !text || text === "-" || /^n\/a$/i.test(text) || /^null$/i.test(text) || /^nan$/i.test(text);
}
