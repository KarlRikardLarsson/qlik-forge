import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { VerifyConfigError } from "../errors";
import { asRecord } from "../parsers/json";

export const VERIFY_CONFIG_FILE = "hypersmith.verify.json";
export const LEGACY_VERIFY_CONFIG_FILE = "qlik-forge.verify.json";

/** A repository from before the rename keeps the file name it has. */
export function verifyConfigFile(workspaceRoot: string): string {
  const has = (file: string): boolean => existsSync(join(workspaceRoot, file));
  return !has(VERIFY_CONFIG_FILE) && has(LEGACY_VERIFY_CONFIG_FILE) ? LEGACY_VERIFY_CONFIG_FILE : VERIFY_CONFIG_FILE;
}
export const DEFAULT_RELOAD_TIMEOUT_SEC = 300;
export const DEFAULT_DIMENSION_CAP = 50;
/** Fail the command before the 45-minute GitHub job timeout. */
export const DEFAULT_VERIFY_TIMEOUT_SEC = 40 * 60;

export interface ModelHealthConfig {
  forbidSyntheticKeys: boolean;
  forbidCircularLoops: boolean;
  requireNonEmptyTables: boolean;
  expectedTables: string[];
}

export interface MeasureAssertionConfig {
  name: string;
  expression: string;
  tolerancePct?: number;
  toleranceAbs?: number;
  min?: number;
  max?: number;
  /** Evaluate the measure once per value of this field and compare row by row. */
  dimension?: string;
  /** Field selections applied in the evaluation session before this measure runs. */
  selections?: Record<string, string[]>;
  /** Maximum dimension values to compare (default 50). */
  dimensionCap?: number;
}

export type AnchorKind = "rowCount" | "sum";

export interface AnchorAssertionConfig {
  name: string;
  kind: AnchorKind;
  table?: string;
  field?: string;
  expression?: string;
  tolerancePct?: number;
  toleranceAbs?: number;
}

export interface AppVerifyConfig {
  app?: string;
  sandboxSpaceId?: string;
  baselineAppId?: string;
  reloadTimeoutSec: number;
  partial: boolean;
  debugLimit?: number;
  failOnNotChecked: boolean;
  /** Bookmark id or title applied to both apps before KPI evaluation. */
  defaultBookmark?: string;
  /** Field selections applied to both apps when no default bookmark exists. */
  defaultSelections?: Record<string, string[]>;
  /** When a grand-total measure is blank, compare it once per value of this field. */
  rowContextDimension?: string;
  modelHealth: ModelHealthConfig;
  measures: MeasureAssertionConfig[];
  anchors: AnchorAssertionConfig[];
}

export interface LoadedVerifyConfig {
  configPath: string;
  apps: AppVerifyConfig[];
}

export const DEFAULT_MODEL_HEALTH: ModelHealthConfig = {
  forbidSyntheticKeys: true,
  forbidCircularLoops: true,
  requireNonEmptyTables: true,
  expectedTables: [],
};

export async function loadVerifyConfig(
  workspaceRoot: string,
  configPath?: string,
): Promise<LoadedVerifyConfig> {
  const target = configPath ?? verifyConfigFile(workspaceRoot);
  const absolutePath = isAbsolute(target) ? target : join(workspaceRoot, target);
  let raw: string;
  try {
    raw = await readFile(absolutePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new VerifyConfigError(
        target,
        `File not found. Run Set Up Data Checks in the editor, or hypersmith verify-data init, to create ${VERIFY_CONFIG_FILE}.`,
      );
    }
    throw new VerifyConfigError(target, error instanceof Error ? error.message : String(error));
  }
  return parseVerifyConfig(raw, target);
}

export function parseVerifyConfig(raw: string, configPath = VERIFY_CONFIG_FILE): LoadedVerifyConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new VerifyConfigError(
      configPath,
      `Not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const root = asRecord(parsed);
  if (!root) {
    throw new VerifyConfigError(configPath, "Root value must be a JSON object.");
  }

  const defaults = parseAppEntry(root, configPath, undefined);
  if ("apps" in root && root.apps !== undefined) {
    if (!Array.isArray(root.apps) || root.apps.length === 0) {
      throw new VerifyConfigError(configPath, '"apps" must be a non-empty array of app verification configs.');
    }
    const apps = root.apps.map((entry, index) => {
      const record = asRecord(entry);
      if (!record) {
        throw new VerifyConfigError(configPath, `apps[${index}] must be a JSON object.`);
      }
      return parseAppEntry(record, configPath, defaults, `apps[${index}]`);
    });
    return { configPath, apps };
  }

  return { configPath, apps: [defaults] };
}

function parseAppEntry(
  record: Record<string, unknown>,
  configPath: string,
  defaults?: AppVerifyConfig,
  prefix = "",
): AppVerifyConfig {
  const path = (field: string): string => (prefix ? `${prefix}.${field}` : field);

  const app = readOptionalString(record, "app", configPath, path("app")) ?? defaults?.app;
  const sandboxSpaceId =
    readOptionalString(record, "sandboxSpaceId", configPath, path("sandboxSpaceId")) ??
    defaults?.sandboxSpaceId;
  const baselineAppId =
    readOptionalString(record, "baselineAppId", configPath, path("baselineAppId")) ??
    defaults?.baselineAppId;

  const reloadTimeoutSec =
    readPositiveNumber(record, "reloadTimeoutSec", configPath, path("reloadTimeoutSec")) ??
    defaults?.reloadTimeoutSec ??
    DEFAULT_RELOAD_TIMEOUT_SEC;

  const partial =
    readOptionalBoolean(record, "partial", configPath, path("partial")) ??
    defaults?.partial ??
    false;

  const debugLimit =
    readPositiveInteger(record, "debugLimit", configPath, path("debugLimit")) ??
    defaults?.debugLimit;

  const failOnNotChecked =
    readOptionalBoolean(record, "failOnNotChecked", configPath, path("failOnNotChecked")) ??
    defaults?.failOnNotChecked ??
    false;

  const defaultBookmark =
    readOptionalString(record, "defaultBookmark", configPath, path("defaultBookmark")) ??
    defaults?.defaultBookmark;
  const defaultSelections =
    parseSelections(record.defaultSelections, configPath, path("defaultSelections")) ??
    defaults?.defaultSelections;
  const rowContextDimension =
    readOptionalString(record, "rowContextDimension", configPath, path("rowContextDimension")) ??
    defaults?.rowContextDimension;

  const modelHealth = parseModelHealth(
    record.modelHealth,
    configPath,
    path("modelHealth"),
    defaults?.modelHealth ?? DEFAULT_MODEL_HEALTH,
  );

  const measures =
    record.measures !== undefined
      ? parseMeasures(record.measures, configPath, path("measures"))
      : (defaults?.measures ?? []);

  const anchors =
    record.anchors !== undefined
      ? parseAnchors(record.anchors, configPath, path("anchors"))
      : (defaults?.anchors ?? []);

  return {
    app,
    sandboxSpaceId,
    baselineAppId,
    reloadTimeoutSec,
    partial,
    debugLimit,
    failOnNotChecked,
    ...(defaultBookmark ? { defaultBookmark } : {}),
    ...(defaultSelections ? { defaultSelections } : {}),
    ...(rowContextDimension ? { rowContextDimension } : {}),
    modelHealth,
    measures,
    anchors,
  };
}

function parseModelHealth(
  value: unknown,
  configPath: string,
  fieldPath: string,
  fallback: ModelHealthConfig,
): ModelHealthConfig {
  if (value === undefined) {
    return { ...fallback, expectedTables: [...fallback.expectedTables] };
  }
  const record = asRecord(value);
  if (!record) {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be a JSON object.`);
  }
  const forbidSyntheticKeys =
    readOptionalBoolean(record, "forbidSyntheticKeys", configPath, `${fieldPath}.forbidSyntheticKeys`) ??
    fallback.forbidSyntheticKeys;
  const forbidCircularLoops =
    readOptionalBoolean(record, "forbidCircularLoops", configPath, `${fieldPath}.forbidCircularLoops`) ??
    fallback.forbidCircularLoops;
  const requireNonEmptyTables =
    readOptionalBoolean(record, "requireNonEmptyTables", configPath, `${fieldPath}.requireNonEmptyTables`) ??
    fallback.requireNonEmptyTables;

  let expectedTables = [...fallback.expectedTables];
  if (record.expectedTables !== undefined) {
    if (!Array.isArray(record.expectedTables)) {
      throw new VerifyConfigError(configPath, `"${fieldPath}.expectedTables" must be an array of table names.`);
    }
    expectedTables = record.expectedTables.map((item, index) => {
      if (typeof item !== "string" || !item.trim()) {
        throw new VerifyConfigError(
          configPath,
          `"${fieldPath}.expectedTables[${index}]" must be a non-empty string.`,
        );
      }
      return item.trim();
    });
  }

  return {
    forbidSyntheticKeys,
    forbidCircularLoops,
    requireNonEmptyTables,
    expectedTables,
  };
}

function parseMeasures(
  value: unknown,
  configPath: string,
  fieldPath: string,
): MeasureAssertionConfig[] {
  if (!Array.isArray(value)) {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be an array.`);
  }
  return value.map((item, index) => {
    const itemPath = `${fieldPath}[${index}]`;
    const record = asRecord(item);
    if (!record) {
      throw new VerifyConfigError(configPath, `"${itemPath}" must be a JSON object.`);
    }
    const name = readRequiredString(record, "name", configPath, `${itemPath}.name`);
    const expression = readRequiredString(record, "expression", configPath, `${itemPath}.expression`);
    const tolerancePct = readNonNegativeNumber(record, "tolerancePct", configPath, `${itemPath}.tolerancePct`);
    const toleranceAbs = readNonNegativeNumber(record, "toleranceAbs", configPath, `${itemPath}.toleranceAbs`);
    const min = readFiniteNumber(record, "min", configPath, `${itemPath}.min`);
    const max = readFiniteNumber(record, "max", configPath, `${itemPath}.max`);
    if (min !== undefined && max !== undefined && min > max) {
      throw new VerifyConfigError(configPath, `"${itemPath}" has min (${min}) greater than max (${max}).`);
    }
    const dimension = readOptionalString(record, "dimension", configPath, `${itemPath}.dimension`);
    const selections = parseSelections(record.selections, configPath, `${itemPath}.selections`);
    const dimensionCap = readPositiveInteger(record, "dimensionCap", configPath, `${itemPath}.dimensionCap`);
    return {
      name,
      expression,
      ...(tolerancePct !== undefined ? { tolerancePct } : {}),
      ...(toleranceAbs !== undefined ? { toleranceAbs } : {}),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(dimension ? { dimension } : {}),
      ...(selections ? { selections } : {}),
      ...(dimensionCap !== undefined ? { dimensionCap } : {}),
    };
  });
}

function parseSelections(
  value: unknown,
  configPath: string,
  fieldPath: string,
): Record<string, string[]> | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = asRecord(value);
  if (!record) {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be an object of field names to value arrays.`);
  }
  const selections: Record<string, string[]> = {};
  for (const [field, raw] of Object.entries(record)) {
    if (!field.trim()) {
      throw new VerifyConfigError(configPath, `"${fieldPath}" field names must be non-empty.`);
    }
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new VerifyConfigError(configPath, `"${fieldPath}.${field}" must be a non-empty array of values.`);
    }
    selections[field] = raw.map((item, index) => {
      if (typeof item !== "string" && typeof item !== "number") {
        throw new VerifyConfigError(
          configPath,
          `"${fieldPath}.${field}[${index}]" must be a string or number.`,
        );
      }
      const text = String(item).trim();
      if (!text) {
        throw new VerifyConfigError(configPath, `"${fieldPath}.${field}[${index}]" must be a non-empty value.`);
      }
      return text;
    });
  }
  return selections;
}

function parseAnchors(
  value: unknown,
  configPath: string,
  fieldPath: string,
): AnchorAssertionConfig[] {
  if (!Array.isArray(value)) {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be an array.`);
  }
  return value.map((item, index) => {
    const itemPath = `${fieldPath}[${index}]`;
    const record = asRecord(item);
    if (!record) {
      throw new VerifyConfigError(configPath, `"${itemPath}" must be a JSON object.`);
    }
    const name = readRequiredString(record, "name", configPath, `${itemPath}.name`);
    const kindRaw = readRequiredString(record, "kind", configPath, `${itemPath}.kind`);
    if (kindRaw !== "rowCount" && kindRaw !== "sum") {
      throw new VerifyConfigError(configPath, `"${itemPath}.kind" must be "rowCount" or "sum".`);
    }
    const table = readOptionalString(record, "table", configPath, `${itemPath}.table`);
    const field = readOptionalString(record, "field", configPath, `${itemPath}.field`);
    const expression = readOptionalString(record, "expression", configPath, `${itemPath}.expression`);
    if (kindRaw === "rowCount" && !table) {
      throw new VerifyConfigError(configPath, `"${itemPath}.table" is required when kind is "rowCount".`);
    }
    if (kindRaw === "sum" && !field && !expression) {
      throw new VerifyConfigError(configPath, `"${itemPath}" needs "field" or "expression" when kind is "sum".`);
    }
    const tolerancePct = readNonNegativeNumber(record, "tolerancePct", configPath, `${itemPath}.tolerancePct`);
    const toleranceAbs = readNonNegativeNumber(record, "toleranceAbs", configPath, `${itemPath}.toleranceAbs`);
    return {
      name,
      kind: kindRaw,
      ...(table ? { table } : {}),
      ...(field ? { field } : {}),
      ...(expression ? { expression } : {}),
      ...(tolerancePct !== undefined ? { tolerancePct } : {}),
      ...(toleranceAbs !== undefined ? { toleranceAbs } : {}),
    };
  });
}

function readRequiredString(
  record: Record<string, unknown>,
  key: string,
  configPath: string,
  fieldPath: string,
): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be a non-empty string.`);
  }
  return value.trim();
}

function readOptionalString(
  record: Record<string, unknown>,
  key: string,
  configPath: string,
  fieldPath: string,
): string | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}

function readOptionalBoolean(
  record: Record<string, unknown>,
  key: string,
  configPath: string,
  fieldPath: string,
): boolean | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be a boolean.`);
  }
  return value;
}

function readFiniteNumber(
  record: Record<string, unknown>,
  key: string,
  configPath: string,
  fieldPath: string,
): number | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be a finite number.`);
  }
  return value;
}

function readNonNegativeNumber(
  record: Record<string, unknown>,
  key: string,
  configPath: string,
  fieldPath: string,
): number | undefined {
  const value = readFiniteNumber(record, key, configPath, fieldPath);
  if (value !== undefined && value < 0) {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be >= 0.`);
  }
  return value;
}

function readPositiveNumber(
  record: Record<string, unknown>,
  key: string,
  configPath: string,
  fieldPath: string,
): number | undefined {
  const value = readFiniteNumber(record, key, configPath, fieldPath);
  if (value !== undefined && value <= 0) {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be > 0.`);
  }
  return value;
}

function readPositiveInteger(
  record: Record<string, unknown>,
  key: string,
  configPath: string,
  fieldPath: string,
): number | undefined {
  const value = readPositiveNumber(record, key, configPath, fieldPath);
  if (value !== undefined && !Number.isInteger(value)) {
    throw new VerifyConfigError(configPath, `"${fieldPath}" must be a positive integer.`);
  }
  return value;
}
