import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  MasterDimension,
  MasterMeasure,
  SheetObjectSummary,
  SheetSummary,
  UnbuiltAppInspection,
} from "../types";
import { asArray, asRecord, readBoolean, readString } from "../parsers/json";

export async function inspectUnbuiltApp(directory: string): Promise<UnbuiltAppInspection> {
  const info = await stat(directory);
  if (!info.isDirectory()) {
    throw new Error(`${directory} is not an unbuilt app directory`);
  }

  const appTitle = await readAppTitle(directory);
  const measures = await readMeasures(directory);
  const dimensions = await readDimensions(directory);
  const sheets = await readSheets(directory);

  return { directory, appTitle, measures, dimensions, sheets };
}

async function readAppTitle(directory: string): Promise<string> {
  try {
    const raw = await readFile(join(directory, "app-properties.json"), "utf8");
    const record = asRecord(JSON.parse(raw) as unknown);
    return readString(record, ["qTitle", "title"]) ?? "Untitled app";
  } catch {
    return "Untitled app";
  }
}

async function readMeasures(directory: string): Promise<MasterMeasure[]> {
  const filePath = join(directory, "measures.json");
  const items = await readJsonArray(filePath);
  return items
    .map((item) => parseMeasure(item, filePath))
    .filter((item): item is MasterMeasure => Boolean(item));
}

async function readDimensions(directory: string): Promise<MasterDimension[]> {
  const filePath = join(directory, "dimensions.json");
  const items = await readJsonArray(filePath);
  return items
    .map((item) => parseDimension(item, filePath))
    .filter((item): item is MasterDimension => Boolean(item));
}

function parseMeasure(item: unknown, filePath: string): MasterMeasure | undefined {
  const record = unwrapProperties(item);
  const info = asRecord(record?.qInfo);
  const measure = asRecord(record?.qMeasure);
  const meta = asRecord(record?.qMetaDef);
  const id = readString(info, ["qId"]) ?? readString(record, ["qId", "id"]);
  if (!id) {
    return undefined;
  }
  const expression =
    readString(measure, ["qDef"]) ??
    firstString(measure?.qExpressions) ??
    "";
  return {
    id,
    title:
      readString(meta, ["title"]) ??
      readString(measure, ["qLabel"]) ??
      id,
    expression,
    description: readString(meta, ["description"]) ?? "",
    tags: readTags(meta),
    filePath,
  };
}

function parseDimension(item: unknown, filePath: string): MasterDimension | undefined {
  const record = unwrapProperties(item);
  const info = asRecord(record?.qInfo);
  const dim = asRecord(record?.qDim);
  const meta = asRecord(record?.qMetaDef);
  const id = readString(info, ["qId"]) ?? readString(record, ["qId", "id"]);
  if (!id) {
    return undefined;
  }
  return {
    id,
    title:
      readString(meta, ["title"]) ??
      firstString(dim?.qFieldLabels) ??
      id,
    fieldDefs: readStringArray(dim?.qFieldDefs),
    description: readString(meta, ["description"]) ?? "",
    tags: readTags(meta),
    filePath,
  };
}

async function readSheets(directory: string): Promise<SheetSummary[]> {
  const objectsDir = join(directory, "objects");
  let files: string[] = [];
  try {
    files = (await readdir(objectsDir)).filter((name) => name.toLowerCase().endsWith(".json"));
  } catch {
    return [];
  }

  const sheets: SheetSummary[] = [];
  for (const name of files.sort()) {
    const filePath = join(objectsDir, name);
    try {
      const parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown;
      const sheet = parseSheet(parsed, filePath);
      if (sheet) {
        sheets.push(sheet);
      }
    } catch {
      // Skip unreadable object files.
    }
  }
  return sheets;
}

function parseSheet(value: unknown, filePath: string): SheetSummary | undefined {
  const root = asRecord(value);
  const property = asRecord(root?.qProperty) ?? root;
  const info = asRecord(property?.qInfo) ?? asRecord(root?.qInfo);
  const type = readString(info, ["qType"]) ?? readString(property, ["qType"]);
  if (type && type.toLowerCase() !== "sheet") {
    return undefined;
  }
  if (!type && !property?.cells && !root?.qChildren) {
    return undefined;
  }

  const meta = asRecord(property?.qMetaDef) ?? asRecord(root?.qMetaDef) ?? asRecord(root?.qMeta);
  const id = readString(info, ["qId"]) ?? readString(property, ["qId"]) ?? filePath;
  const children = asArray(root?.qChildren ?? property?.qChildren);
  const cells = asArray(property?.cells);
  const objects = summarizeObjects(children, cells);

  return {
    id,
    title:
      readString(meta, ["title"]) ??
      readString(property, ["title"]) ??
      id,
    description:
      readString(meta, ["description"]) ??
      readString(property, ["description"]) ??
      "",
    published: readBoolean(meta, ["published"]),
    objectCount: objects.length,
    objects,
    filePath,
  };
}

function summarizeObjects(children: unknown[], cells: unknown[]): SheetObjectSummary[] {
  const fromChildren = children
    .map((child) => {
      const record = unwrapProperties(child);
      const info = asRecord(record?.qInfo);
      const meta = asRecord(record?.qMetaDef);
      const id = readString(info, ["qId"]);
      if (!id) {
        return undefined;
      }
      return {
        id,
        type: readString(info, ["qType"]) ?? "object",
        title:
          readString(meta, ["title"]) ??
          readString(record, ["title"]) ??
          id,
      } satisfies SheetObjectSummary;
    })
    .filter((item): item is SheetObjectSummary => Boolean(item));

  if (fromChildren.length > 0) {
    return fromChildren;
  }

  return cells
    .map((cell) => {
      const record = asRecord(cell);
      const id = readString(record, ["name", "id"]);
      if (!id) {
        return undefined;
      }
      return {
        id,
        type: readString(record, ["type"]) ?? "object",
        title: id,
      } satisfies SheetObjectSummary;
    })
    .filter((item): item is SheetObjectSummary => Boolean(item));
}

function unwrapProperties(value: unknown): Record<string, unknown> | undefined {
  const record = asRecord(value);
  return asRecord(record?.qProperty) ?? record;
}

async function readJsonArray(filePath: string): Promise<unknown[]> {
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    if (Array.isArray(parsed)) {
      return parsed;
    }
    const record = asRecord(parsed);
    if (record) {
      return asArray(parsed);
    }
    return [];
  } catch {
    return [];
  }
}

function readTags(meta: Record<string, unknown> | undefined): string[] {
  return readStringArray(meta?.tags);
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function firstString(value: unknown): string | undefined {
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }
  return undefined;
}

export function isUnbuiltAppDirectory(fileNames: string[]): boolean {
  const set = new Set(fileNames.map((name) => name.toLowerCase()));
  return set.has("config.yml") || (set.has("measures.json") && set.has("dimensions.json"));
}
