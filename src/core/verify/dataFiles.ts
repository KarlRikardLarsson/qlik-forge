import { parseApp, parseAppSpaceMetadata } from "../parsers/apps";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import { combinedOutput } from "../cli/runner";
import {
  appGetArgs,
  dataFileConnectionListArgs,
  dataFileCreateCopyArgs,
  dataFileListArgs,
} from "../cli/commands";
import { CliCommandError } from "../errors";
import type { CliExecutor } from "../types";

const DATA_FILES_LIB = /lib:\/\/DataFiles\/([^\]'"\r\n;]+)/gi;
const QUOTED_OR_COMMENT = /'[^'\n]*'|"[^"\n]*"|\[[^\]\n]*\]|\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*/g;
const SET_LET_LINE = /^\s*(?:SET|LET)\s+[A-Za-z_][\w]*\s*=/i;
const SUB_START = /^\s*SUB\s+([A-Za-z_][\w]*)\s*(?:\(([^)]*)\))?/i;
const END_SUB = /^\s*END\s+SUB\b/i;
const CALL_SITE = /\bCALL\s+([A-Za-z_][\w]*)\s*(?:\(([^)]*)\))?/gi;
const DOLLAR_CALL = /\$\(([A-Za-z_][\w]*)\s*\(([^)]*)\)\)/g;
const DOLLAR_VAR = /\$\(([A-Za-z_][\w]*)\)/g;
const DYNAMIC_TOKEN = /\$\([^)]*\)|\$[1-9](?!\d)|\$[A-Za-z_][\w]*/g;

export interface CopiedDataFile {
  name: string;
  sourceId: string;
  destConnectionId?: string;
  alreadyPresent: boolean;
}

export interface SkippedDataFile {
  name: string;
  reason: string;
}

export interface DataFileGlob {
  original: string;
  pattern: string;
}

export interface ResolvedDataFileReferences {
  files: string[];
  globs: DataFileGlob[];
  unresolved: string[];
}

export interface CopyScriptDataFilesResult {
  copied: CopiedDataFile[];
  skipped: SkippedDataFile[];
  warnings: string[];
}

interface Subroutine {
  name: string;
  params: string[];
  body: string;
}

/** File paths under lib://DataFiles/ that a load script reads, after static expansion. */
export function parseDataFilesFromScript(script: string): string[] {
  return resolveDataFileReferences(script).files;
}

/** Resolve DataFiles references, including SUB parameters and static $(variable) expansion. */
export function resolveDataFileReferences(script: string): ResolvedDataFileReferences {
  const expanded = expandScriptForDataFiles(script);
  const files: string[] = [];
  const globs: DataFileGlob[] = [];
  const unresolved: string[] = [];

  for (const match of expanded.matchAll(DATA_FILES_LIB)) {
    const name = (match[1] ?? "").trim().replace(/\\/g, "/");
    if (!name) {
      continue;
    }
    if (!isDynamicPath(name)) {
      pushUnique(files, name);
      continue;
    }
    const pattern = globPatternFor(name);
    if (pattern && isSensibleGlob(pattern)) {
      if (!globs.some((entry) => entry.pattern === pattern && entry.original === name)) {
        globs.push({ original: name, pattern });
      }
      continue;
    }
    pushUnique(unresolved, name);
  }

  return { files, globs, unresolved };
}

export async function copyScriptDataFiles(
  cli: CliExecutor,
  options: {
    script: string;
    baselineAppId?: string;
    sandboxSpaceId?: string;
    onProgress?: (message: string) => void;
  },
): Promise<CopyScriptDataFilesResult> {
  const resolved = resolveDataFileReferences(options.script);
  const copied: CopiedDataFile[] = [];
  const skipped: SkippedDataFile[] = [];
  const warnings: string[] = [];

  const warn = (message: string) => {
    warnings.push(message);
    options.onProgress?.(message);
  };

  for (const name of resolved.unresolved) {
    const reason = `unresolved DataFiles reference lib://DataFiles/${name}`;
    skipped.push({ name, reason });
    warn(`Warning: ${reason}; copied nothing for it.`);
  }

  if (resolved.files.length === 0 && resolved.globs.length === 0) {
    return { copied, skipped, warnings };
  }

  const sourceSpaceId = options.baselineAppId
    ? await readAppSpaceId(cli, options.baselineAppId)
    : undefined;
  const destSpaceId = normalizeSpaceId(options.sandboxSpaceId);
  const sourceConnectionId = await findDataFilesConnectionId(cli, sourceSpaceId);
  const destConnectionId = await findDataFilesConnectionId(cli, destSpaceId);

  const names = [...resolved.files];
  for (const glob of resolved.globs) {
    const matches = await listMatchingDataFiles(
      cli,
      glob.pattern,
      sourceConnectionId,
      sourceSpaceId,
    );
    if (matches.length === 0) {
      const reason = `no baseline DataFiles matched ${glob.pattern} for lib://DataFiles/${glob.original}`;
      skipped.push({ name: glob.original, reason });
      warn(`Warning: ${reason}; copied nothing for it.`);
      continue;
    }
    options.onProgress?.(
      `Matched ${matches.length} DataFiles for lib://DataFiles/${glob.original} using ${glob.pattern}`,
    );
    for (const match of matches) {
      pushUnique(names, match.name);
    }
  }

  for (const name of names) {
    const destExisting = await findDataFile(cli, name, destConnectionId, destSpaceId);
    if (destExisting) {
      copied.push({
        name,
        sourceId: destExisting.id,
        ...(destConnectionId ? { destConnectionId } : {}),
        alreadyPresent: true,
      });
      continue;
    }

    const source =
      (await findDataFile(cli, name, sourceConnectionId, sourceSpaceId)) ??
      (await findDataFileAnywhere(cli, name));
    if (!source) {
      const reason = `Data file "${name}" referenced as lib://DataFiles/${name} was not found in the baseline space DataFiles connection.`;
      skipped.push({ name, reason });
      warn(`Warning: ${reason} Reload will fail if the file is required.`);
      continue;
    }

    options.onProgress?.(`Copying DataFiles/${name} into the sandbox space`);
    const created = await cli.run(dataFileCreateCopyArgs(name, source.id, destConnectionId), {
      timeoutMs: 120_000,
    });
    if (created.exitCode !== 0) {
      throw new CliCommandError(
        "qlik data-file create",
        combinedOutput(created) || `exit ${created.exitCode}`,
      );
    }
    copied.push({
      name,
      sourceId: source.id,
      ...(destConnectionId ? { destConnectionId } : {}),
      alreadyPresent: false,
    });
  }
  return { copied, skipped, warnings };
}

function expandScriptForDataFiles(script: string): string {
  const code = stripComments(script.replace(/\r\n/g, "\n"));
  const variables = parseStaticVariables(code);
  let expanded = expandDollarSigns(code, variables);
  const subroutines = parseSubroutines(expanded);
  expanded = `${expanded}\n${expandCallSites(expanded, subroutines, variables)}`;
  return stripDefinitions(expanded);
}

function stripComments(script: string): string {
  return script.replace(QUOTED_OR_COMMENT, (match) => (/^\/[/*]/.test(match) ? " " : match));
}

function parseStaticVariables(script: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of script.split("\n")) {
    const line = rawLine.trim();
    const match = line.match(/^(?:SET|LET)\s+([A-Za-z_][\w]*)\s*=\s*(.*?)\s*;?\s*$/i);
    if (!match) {
      continue;
    }
    const name = match[1]!;
    const value = staticAssignmentValue(match[2] ?? "");
    if (value !== undefined) {
      values[name] = value;
    }
  }
  return values;
}

function staticAssignmentValue(raw: string): string | undefined {
  const value = raw.trim().replace(/;$/, "").trim();
  if (!value || value.startsWith("=")) {
    return undefined;
  }
  if (
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2) ||
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2)
  ) {
    return value.slice(1, -1);
  }
  if (/[()&]/.test(value) || /\$\(/.test(value)) {
    return undefined;
  }
  return value;
}

function expandDollarSigns(script: string, variables: Record<string, string>): string {
  let current = script;
  for (let pass = 0; pass < 8; pass += 1) {
    const withCalls = current.replace(DOLLAR_CALL, (whole, name: string, rawArgs: string) => {
      const template = variables[name];
      if (template === undefined) {
        return whole;
      }
      const args = splitArgs(rawArgs).map((arg) => expandDollarSigns(arg, variables));
      if (args.some((arg) => isDynamicPath(arg))) {
        return whole;
      }
      return substituteParameters(template, args, []);
    });
    const next = withCalls.replace(DOLLAR_VAR, (whole, name: string) =>
      variables[name] !== undefined ? variables[name]! : whole,
    );
    if (next === current) {
      return next;
    }
    current = next;
  }
  return current;
}

function parseSubroutines(script: string): Subroutine[] {
  const lines = script.split("\n");
  const subroutines: Subroutine[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const start = lines[index]?.match(SUB_START);
    if (!start) {
      continue;
    }
    const body: string[] = [];
    index += 1;
    while (index < lines.length && !END_SUB.test(lines[index] ?? "")) {
      body.push(lines[index] ?? "");
      index += 1;
    }
    subroutines.push({
      name: start[1]!,
      params: splitArgs(start[2] ?? ""),
      body: body.join("\n"),
    });
  }
  return subroutines;
}

function expandCallSites(
  script: string,
  subroutines: Subroutine[],
  variables: Record<string, string>,
): string {
  const bodies: string[] = [];
  for (const match of script.matchAll(CALL_SITE)) {
    const subroutine = subroutines.find(
      (entry) => entry.name.toLowerCase() === (match[1] ?? "").toLowerCase(),
    );
    if (!subroutine) {
      continue;
    }
    const args = splitArgs(match[2] ?? "").map((arg) => expandDollarSigns(unquote(arg), variables));
    bodies.push(substituteParameters(subroutine.body, args, subroutine.params));
  }
  return bodies.join("\n");
}

function substituteParameters(template: string, args: string[], paramNames: string[]): string {
  let result = template.replace(/\$([1-9])(?!\d)/g, (whole, index: string) => {
    const value = args[Number(index) - 1];
    return value !== undefined ? value : whole;
  });
  for (const [index, param] of paramNames.entries()) {
    const value = args[index];
    if (!param || value === undefined) {
      continue;
    }
    result = result.replace(new RegExp(`\\$\\(${escapeRegExp(param)}\\)`, "gi"), value);
  }
  return result;
}

function stripDefinitions(script: string): string {
  const lines = script.split("\n");
  const kept: string[] = [];
  let inSub = false;
  for (const line of lines) {
    if (SUB_START.test(line)) {
      inSub = true;
      continue;
    }
    if (inSub) {
      if (END_SUB.test(line)) {
        inSub = false;
      }
      continue;
    }
    if (SET_LET_LINE.test(line)) {
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

function isDynamicPath(name: string): boolean {
  DYNAMIC_TOKEN.lastIndex = 0;
  return DYNAMIC_TOKEN.test(name);
}

function globPatternFor(name: string): string | undefined {
  const pattern = name.replace(DYNAMIC_TOKEN, "*");
  return pattern.includes("*") ? pattern : undefined;
}

function isSensibleGlob(pattern: string): boolean {
  const staticPart = pattern.replace(/\*/g, "");
  if (!staticPart || staticPart === "." || /^\.[A-Za-z0-9]+$/.test(staticPart)) {
    return false;
  }
  return /[A-Za-z0-9]/.test(staticPart);
}

async function listMatchingDataFiles(
  cli: CliExecutor,
  pattern: string,
  connectionId: string | undefined,
  spaceId: string | undefined,
): Promise<Array<{ id: string; name: string }>> {
  const listed = await listDataFiles(cli, connectionId);
  const matcher = globToRegExp(pattern);
  return listed.filter((file) => {
    if (spaceId && file.spaceId && file.spaceId !== spaceId) {
      return false;
    }
    return matcher.test(file.name) || matcher.test(baseName(file.name));
  });
}

async function listDataFiles(
  cli: CliExecutor,
  connectionId: string | undefined,
): Promise<Array<{ id: string; name: string; spaceId?: string }>> {
  const result = await cli.run(dataFileListArgs({ connectionId }), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    return [];
  }
  const files: Array<{ id: string; name: string; spaceId?: string }> = [];
  for (const item of asArray(extractJsonPayload(result.stdout || result.stderr))) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readString(record, ["id"]);
    const name = readString(record, ["name", "baseName"]);
    if (!id || !name) {
      continue;
    }
    const spaceId = readString(record, ["spaceId"]) ?? readString(asRecord(record.space), ["id"]);
    files.push({ id, name, ...(spaceId ? { spaceId } : {}) });
  }
  return files;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

function splitArgs(raw: string): string[] {
  if (!raw.trim()) {
    return [];
  }
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  for (const char of raw) {
    if (quote) {
      current += char;
      if (char === quote) {
        quote = undefined;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    if (char === ",") {
      args.push(unquote(current.trim()));
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) {
    args.push(unquote(current.trim()));
  }
  return args;
}

function unquote(value: string): string {
  return /^(?:\[[^\]]*\]|"[^"]*"|'[^']*')$/.test(value) ? value.slice(1, -1).trim() : value.trim();
}

function pushUnique(values: string[], value: string): void {
  if (!values.includes(value)) {
    values.push(value);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeSpaceId(spaceId: string | undefined): string | undefined {
  const trimmed = spaceId?.trim();
  if (!trimmed || trimmed.toLowerCase() === "personal") {
    return undefined;
  }
  return trimmed;
}

async function readAppSpaceId(cli: CliExecutor, appId: string): Promise<string | undefined> {
  const result = await cli.run(appGetArgs(appId), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app get", combinedOutput(result) || `exit ${result.exitCode}`);
  }
  const output = result.stdout || result.stderr;
  return parseAppSpaceMetadata(output).spaceId ?? parseApp(output)?.spaceId;
}

async function findDataFilesConnectionId(
  cli: CliExecutor,
  spaceId: string | undefined,
): Promise<string | undefined> {
  const result = await cli.run(dataFileConnectionListArgs(spaceId), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError(
      "qlik data-file connection ls",
      combinedOutput(result) || `exit ${result.exitCode}`,
    );
  }
  const items = asArray(extractJsonPayload(result.stdout || result.stderr));
  for (const item of items) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readString(record, ["id", "connectionId", "qID"]);
    const name = (readString(record, ["qName", "name"]) ?? "").toLowerCase();
    const connSpace =
      readString(record, ["spaceId", "space"]) ?? readString(asRecord(record.space), ["id"]);
    if (!id) {
      continue;
    }
    if (spaceId && connSpace && connSpace !== spaceId) {
      continue;
    }
    if (!spaceId && connSpace) {
      continue;
    }
    if (!name || name === "datafiles") {
      return id;
    }
  }
  const first = asRecord(items[0]);
  return first ? readString(first, ["id", "connectionId", "qID"]) : undefined;
}

async function findDataFile(
  cli: CliExecutor,
  name: string,
  connectionId: string | undefined,
  spaceId: string | undefined,
): Promise<{ id: string; name: string } | undefined> {
  const result = await cli.run(dataFileListArgs({ name: baseName(name), connectionId }), {
    timeoutMs: 30_000,
  });
  if (result.exitCode !== 0) {
    return undefined;
  }
  return matchDataFile(result.stdout || result.stderr, name, spaceId);
}

async function findDataFileAnywhere(
  cli: CliExecutor,
  name: string,
): Promise<{ id: string; name: string } | undefined> {
  const result = await cli.run(dataFileListArgs({ name: baseName(name), includeAllSpaces: true }), {
    timeoutMs: 30_000,
  });
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik data-file ls", combinedOutput(result) || `exit ${result.exitCode}`);
  }
  return matchDataFile(result.stdout || result.stderr, name);
}

function matchDataFile(
  output: string,
  name: string,
  spaceId?: string,
): { id: string; name: string } | undefined {
  const items = asArray(extractJsonPayload(output));
  const wanted = name.replace(/\\/g, "/");
  for (const item of items) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readString(record, ["id"]);
    const fileName = readString(record, ["name", "baseName"]) ?? "";
    const fileSpace = readString(record, ["spaceId"]) ?? readString(asRecord(record.space), ["id"]);
    if (!id) {
      continue;
    }
    if (spaceId && fileSpace && fileSpace !== spaceId) {
      continue;
    }
    if (fileName === wanted || fileName === baseName(wanted) || fileName.endsWith(`/${baseName(wanted)}`)) {
      return { id, name: fileName };
    }
  }
  return undefined;
}

function baseName(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] ?? path;
}
