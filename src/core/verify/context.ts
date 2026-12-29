import { appBookmarkListArgs, appValuesArgs } from "../cli/commands";
import { isSyntheticName, type DataModelMetadata } from "../parsers/dataModel";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import type { CliExecutor } from "../types";
import type { EngineEvalSession } from "./engineEval";

const ISLAND_TABLE = /^select[\s_]/i;
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export interface BookmarkCandidate {
  id: string;
  title: string;
  isDefault: boolean;
}

export interface VerifyEvalContext {
  source: "bookmark" | "config" | "islands" | "none";
  bookmarkId?: string;
  bookmarkTitle?: string;
  selections: Record<string, string[]>;
  description: string;
  unavailableReason?: string;
}

export function isIslandTableName(name: string): boolean {
  return ISLAND_TABLE.test(name.trim());
}

export function islandTables(metadata: DataModelMetadata | undefined): string[] {
  if (!metadata) {
    return [];
  }
  return metadata.tables
    .filter((table) => !table.isSystem && !table.isSynthetic && !isSyntheticName(table.name))
    .map((table) => table.name.trim())
    .filter((name) => isIslandTableName(name))
    .sort((left, right) => left.localeCompare(right));
}

/** Fields that drive island selections: the table's own Select* fields, else the table name. */
export function islandSelectionFields(metadata: DataModelMetadata | undefined): string[] {
  const tables = islandTables(metadata);
  if (tables.length === 0) {
    return [];
  }
  const fields = metadata?.fields ?? [];
  const selected: string[] = [];
  for (const table of tables) {
    const tableFields = fields
      .filter((field) => !field.isSystem && !field.isSynthetic && field.srcTables.includes(table))
      .map((field) => field.name.trim())
      .filter(Boolean);
    const preferred = tableFields.filter(
      (name) => name === table || /^select[\s_]/i.test(name),
    );
    const chosen =
      preferred.length > 0
        ? preferred
        : tableFields.length > 0
          ? [tableFields[0]!]
          : fallbackIslandFields(table);
    for (const name of chosen) {
      if (!selected.includes(name)) {
        selected.push(name);
      }
    }
  }
  return selected;
}

function fallbackIslandFields(table: string): string[] {
  if (/calen/i.test(table)) {
    return ["Select Year", "Select MonthNameLong"];
  }
  return [table];
}

export function pickDefaultFieldValue(
  field: string,
  values: string[],
  now: Date = new Date(),
): string | undefined {
  const unique = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  if (unique.length === 0) {
    return undefined;
  }
  if (/year/i.test(field)) {
    const current = String(now.getUTCFullYear());
    if (unique.includes(current)) {
      return current;
    }
    const numeric = unique
      .map((value) => ({ value, year: Number(value) }))
      .filter((entry) => Number.isInteger(entry.year));
    if (numeric.length > 0) {
      return numeric.sort((left, right) => right.year - left.year)[0]!.value;
    }
  }
  if (/month/i.test(field)) {
    const current = MONTH_NAMES[now.getUTCMonth()];
    if (current && unique.includes(current)) {
      return current;
    }
  }
  return unique[0];
}

export function mergeSelections(
  base: Record<string, string[]> | undefined,
  overlay: Record<string, string[]> | undefined,
): Record<string, string[]> | undefined {
  if (!base && !overlay) {
    return undefined;
  }
  return { ...(base ?? {}), ...(overlay ?? {}) };
}

export function describeContext(context: VerifyEvalContext): string {
  if (context.source === "bookmark") {
    const title = context.bookmarkTitle || context.bookmarkId || "default";
    return `default bookmark "${title}"`;
  }
  const pairs = Object.entries(context.selections)
    .map(([field, values]) => `${field}=${values.join("|")}`)
    .join(", ");
  if (context.source === "config") {
    return pairs ? `configured default selections (${pairs})` : "configured default selections";
  }
  if (context.source === "islands") {
    return pairs ? `island defaults (${pairs})` : "island defaults";
  }
  return context.unavailableReason ?? "no default bookmark or island selections";
}

export function emptyContext(reason: string): VerifyEvalContext {
  return {
    source: "none",
    selections: {},
    description: reason,
    unavailableReason: reason,
  };
}

export async function resolveVerifyContext(options: {
  cli: CliExecutor;
  appId: string;
  metadata?: DataModelMetadata;
  configuredSelections?: Record<string, string[]>;
  configuredBookmark?: string;
  engine?: EngineEvalSession;
  now?: Date;
}): Promise<VerifyEvalContext> {
  const bookmarks = await listBookmarks(options.cli, options.appId, options.engine);
  const configuredBookmark = options.configuredBookmark?.trim();
  const defaultBookmark =
    (configuredBookmark
      ? bookmarks.find(
          (bookmark) => bookmark.id === configuredBookmark || bookmark.title === configuredBookmark,
        )
      : undefined) ?? bookmarks.find((bookmark) => bookmark.isDefault);
  if (defaultBookmark) {
    return {
      source: "bookmark",
      bookmarkId: defaultBookmark.id,
      bookmarkTitle: defaultBookmark.title,
      selections: {},
      description: describeContext({
        source: "bookmark",
        bookmarkId: defaultBookmark.id,
        bookmarkTitle: defaultBookmark.title,
        selections: {},
        description: "",
      }),
    };
  }
  if (configuredBookmark) {
    return emptyContext(`configured bookmark "${configuredBookmark}" was not found`);
  }

  if (options.configuredSelections && Object.keys(options.configuredSelections).length > 0) {
    const context: VerifyEvalContext = {
      source: "config",
      selections: options.configuredSelections,
      description: "",
    };
    context.description = describeContext(context);
    return context;
  }

  const fields = islandSelectionFields(options.metadata);
  if (fields.length === 0) {
    return emptyContext("no default bookmark and no Select* island tables");
  }

  const selections: Record<string, string[]> = {};
  const missing: string[] = [];
  for (const field of fields) {
    const values = await listFieldValues(options.cli, options.appId, field, options.engine);
    const picked = pickDefaultFieldValue(field, values, options.now);
    if (!picked) {
      missing.push(field);
      continue;
    }
    selections[field] = [picked];
  }
  if (Object.keys(selections).length === 0) {
    return emptyContext(
      `island tables exist but no default values could be read for ${missing.join(", ") || fields.join(", ")}`,
    );
  }
  const context: VerifyEvalContext = {
    source: "islands",
    selections,
    description: "",
    ...(missing.length > 0
      ? { unavailableReason: `no values for ${missing.join(", ")}` }
      : {}),
  };
  context.description = describeContext(context);
  return context;
}

export function notCheckedReason(
  context: VerifyEvalContext,
  measureName: string,
): string {
  if (context.source === "none") {
    return `${measureName} was empty in both apps because ${context.unavailableReason ?? "no evaluation context was applied"}.`;
  }
  return `${measureName} was empty in both apps after applying ${context.description}.`;
}

async function listBookmarks(
  cli: CliExecutor,
  appId: string,
  engine?: EngineEvalSession,
): Promise<BookmarkCandidate[]> {
  if (engine?.listBookmarks) {
    const fromEngine = await engine.listBookmarks().catch(() => undefined);
    if (fromEngine && fromEngine.length > 0) {
      return fromEngine;
    }
  }
  const result = await cli.run(appBookmarkListArgs(appId), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    return [];
  }
  return parseBookmarkList(result.stdout || result.stderr);
}

export function parseBookmarkList(output: string): BookmarkCandidate[] {
  const payload = extractJsonPayload(output);
  const items = asArray(payload);
  const bookmarks: BookmarkCandidate[] = [];
  for (const item of items) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const nested = asRecord(record.qMeta) ?? asRecord(record.qData) ?? record;
    const id =
      readString(record, ["qId", "id"]) ??
      readString(asRecord(record.qInfo), ["qId"]) ??
      readString(nested, ["qId", "id"]);
    if (!id) {
      continue;
    }
    const title =
      readString(record, ["title", "qTitle", "name"]) ??
      readString(nested, ["title", "qTitle", "name"]) ??
      id;
    const isDefault = Boolean(
      record.qIsDefault ?? record.isDefault ?? nested.qIsDefault ?? nested.isDefault,
    );
    bookmarks.push({ id, title, isDefault });
  }
  return bookmarks;
}

async function listFieldValues(
  cli: CliExecutor,
  appId: string,
  field: string,
  engine?: EngineEvalSession,
): Promise<string[]> {
  if (engine?.listFieldValues) {
    const fromEngine = await engine.listFieldValues(field).catch(() => undefined);
    if (fromEngine && fromEngine.length > 0) {
      return fromEngine;
    }
  }
  const result = await cli.run(appValuesArgs(field, appId), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    return [];
  }
  return parseFieldValues(result.stdout || result.stderr);
}

export function parseFieldValues(output: string): string[] {
  const payload = extractJsonPayload(output);
  if (payload === undefined) {
    return output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^field\b/i.test(line));
  }
  const values: string[] = [];
  const visit = (entry: unknown): void => {
    if (typeof entry === "string" || typeof entry === "number") {
      const text = String(entry).trim();
      if (text) {
        values.push(text);
      }
      return;
    }
    const record = asRecord(entry);
    if (!record) {
      if (Array.isArray(entry)) {
        for (const item of entry) {
          visit(item);
        }
      }
      return;
    }
    const text =
      readString(record, ["qText", "text", "value", "qName"]) ??
      (typeof record.qNum === "number" && Number.isFinite(record.qNum) ? String(record.qNum) : undefined);
    if (text) {
      values.push(text);
      return;
    }
    for (const nested of Object.values(record)) {
      if (Array.isArray(nested)) {
        visit(nested);
      }
    }
  };
  visit(payload);
  return [...new Set(values)];
}
