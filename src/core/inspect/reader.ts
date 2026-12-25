import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  MasterDimension,
  MasterMeasure,
  MasterObjectSummary,
  ObjectField,
  SheetObjectSummary,
  SheetSummary,
  UnbuiltAppInspection,
} from "../types";
import { asArray, asRecord, readBoolean, readString } from "../parsers/json";
import { compareNames } from "../sort";
import { inspectAppScript } from "./script";

export async function inspectUnbuiltApp(directory: string): Promise<UnbuiltAppInspection> {
  const info = await stat(directory);
  if (!info.isDirectory()) {
    throw new Error(`${directory} is not an unbuilt app directory`);
  }

  const appTitle = await readAppTitle(directory);
  const measures = await readMeasures(directory);
  const dimensions = await readDimensions(directory);
  const files = await readObjectFiles(directory);
  const masterObjects = readMasterObjects(files, { measures, dimensions, objects: [] });
  const sheets = readSheets(files, { measures, dimensions, objects: masterObjects });
  const script = await inspectAppScript(directory);

  return { directory, appTitle, measures, dimensions, sheets, masterObjects, script };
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

interface MasterItems {
  measures: MasterMeasure[];
  dimensions: MasterDimension[];
  objects: MasterObjectSummary[];
}

interface ObjectFile {
  filePath: string;
  root: Record<string, unknown>;
}

async function readObjectFiles(directory: string): Promise<ObjectFile[]> {
  const objectsDir = join(directory, "objects");
  let names: string[] = [];
  try {
    names = (await readdir(objectsDir)).filter((name) => name.toLowerCase().endsWith(".json"));
  } catch {
    return [];
  }

  const files: ObjectFile[] = [];
  for (const name of names.sort()) {
    const filePath = join(objectsDir, name);
    try {
      const root = asRecord(JSON.parse(await readFile(filePath, "utf8")) as unknown);
      if (root) {
        files.push({ filePath, root });
      }
    } catch {
      // Skip unreadable object files.
    }
  }
  return files;
}

function readMasterObjects(files: ObjectFile[], items: MasterItems): MasterObjectSummary[] {
  return files.flatMap(({ filePath, root }) => {
    const property = unwrapProperties(root);
    if (readString(asRecord(property?.qInfo), ["qType"]) !== "masterobject") {
      return [];
    }
    const [summary] = summarizeObject(root, items);
    const description = readString(asRecord(property?.qMetaDef), ["description"]) ?? "";
    return summary ? [{ ...summary, description, filePath }] : [];
  });
}

/** Sheets in the order Qlik shows them. */
function readSheets(files: ObjectFile[], items: MasterItems): SheetSummary[] {
  return files
    .flatMap(({ filePath, root }) => {
      const sheet = parseSheet(root, filePath, items);
      const rank = unwrapProperties(root)?.rank;
      return sheet ? [{ sheet, rank: typeof rank === "number" ? rank : Number.MAX_VALUE }] : [];
    })
    .sort((left, right) => left.rank - right.rank || compareNames(left.sheet.title, right.sheet.title))
    .map(({ sheet }) => sheet);
}

function parseSheet(
  root: Record<string, unknown>,
  filePath: string,
  items: MasterItems,
): SheetSummary | undefined {
  const property = asRecord(root.qProperty) ?? root;
  const info = asRecord(property.qInfo) ?? asRecord(root.qInfo);
  const type = readString(info, ["qType"]) ?? readString(property, ["qType"]);
  if (type && type.toLowerCase() !== "sheet") {
    return undefined;
  }
  if (!type && !property.cells && !root.qChildren) {
    return undefined;
  }

  const meta = asRecord(property.qMetaDef) ?? asRecord(root.qMetaDef) ?? asRecord(root.qMeta);
  const id = readString(info, ["qId"]) ?? readString(property, ["qId"]) ?? filePath;
  const children = asArray(root.qChildren ?? property.qChildren);
  const fromChildren = children.flatMap((child) => summarizeObject(child, items));
  const objects = fromChildren.length > 0 ? fromChildren : summarizeCells(asArray(property.cells));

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

/** The object, followed by the objects inside it when it is a container or filter pane. */
function summarizeObject(value: unknown, items: MasterItems): SheetObjectSummary[] {
  const root = asRecord(value);
  const property = unwrapProperties(value);
  const nested = asArray(root?.qChildren).flatMap((child) => summarizeObject(child, items));
  const info = asRecord(property?.qInfo);
  const id = readString(info, ["qId"]);
  if (!id) {
    return nested;
  }
  const masterObjectId = readString(property, ["qExtendsId"]);
  const master = items.objects.find((item) => item.id === masterObjectId);
  const cube = asRecord(property?.qHyperCubeDef);
  const listDefinition = asRecord(property?.qListObjectDef);
  const dimensions = [...asArray(cube?.qDimensions), ...(listDefinition ? [listDefinition] : [])]
    .map((item) => dimensionField(item, items.dimensions))
    .filter((item): item is ObjectField => Boolean(item));
  const measures = asArray(cube?.qMeasures)
    .map((item) => measureField(item, items.measures))
    .filter((item): item is ObjectField => Boolean(item));
  const summary: SheetObjectSummary = {
    id,
    type:
      master?.type ??
      readString(property, ["visualization"]) ??
      readString(info, ["qType"]) ??
      "object",
    title:
      readText(asRecord(property?.qMetaDef)?.title) ??
      readText(property?.title) ??
      master?.title ??
      id,
    dimensions: dimensions.length > 0 ? dimensions : (master?.dimensions ?? []),
    measures: measures.length > 0 ? measures : (master?.measures ?? []),
  };
  if (masterObjectId) {
    summary.masterObjectId = masterObjectId;
  }
  return [summary, ...nested];
}

function summarizeCells(cells: unknown[]): SheetObjectSummary[] {
  return cells.flatMap((cell) => {
    const record = asRecord(cell);
    const id = readString(record, ["name", "id"]);
    return id
      ? [
          {
            id,
            type: readString(record, ["type"]) ?? "object",
            title: id,
            dimensions: [],
            measures: [],
          },
        ]
      : [];
  });
}

function dimensionField(value: unknown, masters: MasterDimension[]): ObjectField | undefined {
  const record = asRecord(value);
  const masterItemId = readString(record, ["qLibraryId"]);
  if (masterItemId) {
    const master = masters.find((item) => item.id === masterItemId);
    return {
      label: master?.title ?? masterItemId,
      expression: master?.fieldDefs.join(", ") ?? "",
      masterItemId,
    };
  }
  const definition = asRecord(record?.qDef);
  const expression = readStringArray(definition?.qFieldDefs).join(", ");
  const label = firstString(definition?.qFieldLabels)?.trim() || expression;
  return label ? { label, expression } : undefined;
}

function measureField(value: unknown, masters: MasterMeasure[]): ObjectField | undefined {
  const record = asRecord(value);
  const masterItemId = readString(record, ["qLibraryId"]);
  if (masterItemId) {
    const master = masters.find((item) => item.id === masterItemId);
    return {
      label: master?.title ?? masterItemId,
      expression: master?.expression ?? "",
      masterItemId,
    };
  }
  const definition = asRecord(record?.qDef);
  const expression = readString(definition, ["qDef"]) ?? "";
  const label = readString(definition, ["qLabel"]) ?? expression;
  return label ? { label, expression } : undefined;
}

/** A title is plain text, or an expression such as { qStringExpression: { qExpr } }. */
function readText(value: unknown): string | undefined {
  const record = asRecord(value);
  if (!record) {
    return readString({ value }, ["value"]);
  }
  return (
    readString(asRecord(record.qStringExpression), ["qExpr"]) ??
    readString(record, ["qStringExpression"])
  );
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
