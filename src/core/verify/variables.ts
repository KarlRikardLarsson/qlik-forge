import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appVariableLayoutArgs,
  appVariableListArgs,
  appVariablePropertiesArgs,
  appVariableSetArgs,
} from "../cli/commands";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import type { CliExecutor } from "../types";

const PLAIN_DOLLAR = /\$\(([A-Za-z_][\w]*)\)/g;
const NESTED_DOLLAR = /\$\(\$\(([A-Za-z_][\w]*)\)\)/g;
const LOCAL_VARIABLE_FILES = ["variables.json", "variable.json"] as const;
const variableValueCache = new WeakMap<CliExecutor, Map<string, Promise<Record<string, string>>>>();

/** True when an expression needs evaluated app variable values, not $(=...) dollar expansions. */
export function expressionNeedsVariableValues(expression: string): boolean {
  PLAIN_DOLLAR.lastIndex = 0;
  NESTED_DOLLAR.lastIndex = 0;
  return PLAIN_DOLLAR.test(expression) || NESTED_DOLLAR.test(expression);
}

export function namedVariableRefs(expression: string): string[] {
  return [...expression.matchAll(/\$\(([A-Za-z_][\w]*)(?:\([^)]*\))?\)/g)].map((match) => match[1]!);
}

export interface AppVariableDefinition {
  name: string;
  definition: string;
  comment?: string;
}

export interface CopiedVariable {
  name: string;
  source: "src" | "baseline";
}

/** Expand $(name) and nested $($(name)) using evaluated variable values. */
export function expandDollarSignExpressions(
  expression: string,
  values: Record<string, string>,
): string {
  let current = expression;
  for (let pass = 0; pass < 8; pass += 1) {
    const nested = current.replace(NESTED_DOLLAR, (whole, name: string) => {
      const value = values[name];
      if (value === undefined) {
        return whole;
      }
      const resolved = values[value] ?? value;
      return resolved;
    });
    const next = nested.replace(PLAIN_DOLLAR, (whole, name: string) =>
      values[name] !== undefined ? values[name]! : whole,
    );
    if (next === current) {
      return next;
    }
    current = next;
  }
  return current;
}

export async function loadAppVariableValues(
  cli: CliExecutor,
  appId: string,
): Promise<Record<string, string>> {
  let byApp = variableValueCache.get(cli);
  if (!byApp) {
    byApp = new Map();
    variableValueCache.set(cli, byApp);
  }
  const cached = byApp.get(appId);
  if (cached) {
    return cached;
  }
  const pending = readAppVariableValues(cli, appId);
  byApp.set(appId, pending);
  return pending;
}

async function readAppVariableValues(
  cli: CliExecutor,
  appId: string,
): Promise<Record<string, string>> {
  const listed = await cli.run(appVariableListArgs(appId), { timeoutMs: 60_000 });
  if (listed.exitCode !== 0) {
    return {};
  }
  const values: Record<string, string> = {};
  const items = asArray(extractJsonPayload(listed.stdout || listed.stderr));
  for (const item of items) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const name =
      readString(record, ["qName", "name", "title"]) ??
      readString(asRecord(record.qInfo), ["qId"]);
    if (!name) {
      continue;
    }
    const layout = await cli.run(appVariableLayoutArgs(name, appId), { timeoutMs: 30_000 });
    const text = readVariableLayoutText(layout.stdout || layout.stderr) ??
      readString(record, ["qText", "text"]);
    if (text !== undefined) {
      values[name] = text;
    }
  }
  return values;
}

export async function readLocalSrcVariables(srcDirectory: string): Promise<AppVariableDefinition[]> {
  for (const fileName of LOCAL_VARIABLE_FILES) {
    try {
      const raw = await readFile(join(srcDirectory, fileName), "utf8");
      const parsed = parseVariableDefinitions(raw);
      if (parsed.length > 0) {
        return parsed;
      }
    } catch {
      // Missing or unreadable local variables are ignored; baseline copy is the fallback.
    }
  }
  return [];
}

export async function loadAppVariableDefinitions(
  cli: CliExecutor,
  appId: string,
): Promise<AppVariableDefinition[]> {
  const listed = await cli.run(appVariableListArgs(appId), { timeoutMs: 60_000 });
  if (listed.exitCode !== 0) {
    return [];
  }
  const items = asArray(extractJsonPayload(listed.stdout || listed.stderr));
  const definitions: AppVariableDefinition[] = [];
  for (const item of items) {
    const fromList = parseVariableRecord(item);
    if (!fromList) {
      continue;
    }
    if (fromList.definition) {
      definitions.push(fromList);
      continue;
    }
    const properties = await cli.run(appVariablePropertiesArgs(fromList.name, appId), { timeoutMs: 30_000 });
    const fromProperties = parseVariableRecord(extractJsonPayload(properties.stdout || properties.stderr));
    if (fromProperties?.definition) {
      definitions.push(fromProperties);
      continue;
    }
    const layout = await cli.run(appVariableLayoutArgs(fromList.name, appId), { timeoutMs: 30_000 });
    const layoutRecord = asRecord(extractJsonPayload(layout.stdout || layout.stderr));
    const text =
      readString(layoutRecord, ["qText", "text", "qDefinition"]) ??
      readString(asRecord(layoutRecord?.qLayout), ["qText"]);
    if (text !== undefined) {
      definitions.push({ name: fromList.name, definition: text });
    }
  }
  return definitions.filter((entry) => !isReservedVariable(entry.name));
}

export async function copyVariablesToSandbox(
  cli: CliExecutor,
  sandboxAppId: string,
  variables: AppVariableDefinition[],
): Promise<string[]> {
  if (variables.length === 0) {
    return [];
  }
  const directory = await mkdtemp(join(tmpdir(), "hypersmith-variables-"));
  const filePath = join(directory, "variables.json");
  try {
    const payload = variables.map((variable) => ({
      qInfo: { qId: variable.name, qType: "variable" },
      qName: variable.name,
      qDefinition: variable.definition,
      ...(variable.comment ? { qComment: variable.comment } : {}),
    }));
    await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    const result = await cli.run(appVariableSetArgs(filePath, sandboxAppId), { timeoutMs: 60_000 });
    if (result.exitCode !== 0) {
      throw new Error(result.stderr || result.stdout || `qlik app variable set exited ${result.exitCode}`);
    }
    return variables.map((variable) => variable.name);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function scriptDependsOnVariables(script: string, variables: AppVariableDefinition[]): boolean {
  if (!script.trim() || variables.length === 0) {
    return false;
  }
  return variables.some((variable) => script.includes(`$(${variable.name}`) || script.includes(`$(${variable.name})`));
}

function parseVariableDefinitions(raw: string): AppVariableDefinition[] {
  const payload = extractJsonPayload(raw);
  const items = Array.isArray(payload) ? payload : payload !== undefined ? [payload] : [];
  return items
    .map((item) => parseVariableRecord(item))
    .filter((item): item is AppVariableDefinition => Boolean(item?.name && item.definition !== undefined))
    .filter((item) => !isReservedVariable(item.name));
}

function parseVariableRecord(entry: unknown): AppVariableDefinition | undefined {
  const record = asRecord(entry);
  if (!record) {
    return undefined;
  }
  const nested = asRecord(record.qProperty) ?? record;
  const name =
    readString(nested, ["qName", "name", "title"]) ??
    readString(asRecord(nested.qInfo) ?? asRecord(record.qInfo), ["qId"]);
  if (!name) {
    return undefined;
  }
  const definition =
    readString(nested, ["qDefinition", "definition", "qText"]) ??
    readString(record, ["qDefinition", "definition"]);
  const comment = readString(nested, ["qComment", "comment"]);
  return {
    name,
    definition: definition ?? "",
    ...(comment ? { comment } : {}),
  };
}

function isReservedVariable(name: string): boolean {
  return name.startsWith("$") || name.trim().length === 0;
}

export function readVariableLayoutText(output: string): string | undefined {
  const payload = extractJsonPayload(output);
  const record = asRecord(payload);
  if (!record) {
    return undefined;
  }
  const layout = asRecord(record.qLayout) ?? record;
  const text = readString(layout, ["qText", "text"]);
  if (text !== undefined) {
    return text;
  }
  const num = layout.qNum;
  if (typeof num === "number" && Number.isFinite(num)) {
    return String(num);
  }
  if (typeof num === "string" && num.trim() && num !== "NaN" && Number.isFinite(Number(num))) {
    return num;
  }
  return undefined;
}
