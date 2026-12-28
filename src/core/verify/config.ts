import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { VerifyConfigError } from "../errors";
import { asRecord } from "../parsers/json";

export const VERIFY_CONFIG_FILE = "qlik-forge.verify.json";
export const DEFAULT_RELOAD_TIMEOUT_SEC = 300;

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
}

export interface AppVerifyConfig {
  app?: string;
  sandboxSpaceId?: string;
  baselineAppId?: string;
  reloadTimeoutSec: number;
  partial: boolean;
  debugLimit?: number;
  modelHealth: ModelHealthConfig;
  measures: MeasureAssertionConfig[];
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
  const target = configPath ?? VERIFY_CONFIG_FILE;
  const absolutePath = isAbsolute(target) ? target : join(workspaceRoot, target);
  let raw: string;
  try {
    raw = await readFile(absolutePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new VerifyConfigError(
        target,
        `File not found. Create ${VERIFY_CONFIG_FILE} at the repository root or pass --config <path>.`,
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

  return {
    app,
    sandboxSpaceId,
    baselineAppId,
    reloadTimeoutSec,
    partial,
    debugLimit,
    modelHealth,
    measures,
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
    return {
      name,
      expression,
      ...(tolerancePct !== undefined ? { tolerancePct } : {}),
      ...(toleranceAbs !== undefined ? { toleranceAbs } : {}),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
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
