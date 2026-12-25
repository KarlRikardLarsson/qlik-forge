import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { VARIABLES_FILE } from "../layout/paths";
import { asArray, asRecord, readString } from "../parsers/json";
import { DEFAULT_TIMESTAMP_FIELDS } from "../types";
import { redactSecretsInValue } from "../unbuild/secrets";
import { stripTimestampFields } from "../unbuild/timestamps";

export type SourceItemKind = "measure" | "dimension" | "bookmark" | "variable" | "object" | "script";

export interface SourceItem {
  /** Stable identity: kind plus the Qlik object id, so renamed files still match. */
  key: string;
  kind: SourceItemKind;
  title: string;
  /** Path relative to the app source folder. Empty for the load script. */
  file: string;
  hash: string;
}

export const SCRIPT_KEY = "script";

const LIST_FILES: Record<string, SourceItemKind> = {
  "measures.json": "measure",
  "dimensions.json": "dimension",
  "bookmarks.json": "bookmark",
  [VARIABLES_FILE]: "variable",
};

/** Items in one source file. Throws a SyntaxError when the file is not valid JSON. */
export function itemsFromFile(file: string, text: string): SourceItem[] {
  if (!text.trim()) {
    return [];
  }
  const parsed = JSON.parse(text) as unknown;
  const kind = LIST_FILES[file];
  if (!kind) {
    return [toItem("object", file, parsed, file)];
  }
  const entries = Array.isArray(parsed) ? parsed : asArray(parsed);
  const list = entries.length === 0 && asRecord(parsed)?.qInfo ? [parsed] : entries;
  return list.map((entry, index) => toItem(kind, file, entry, `${file}#${index}`));
}

export function scriptItem(text: string): SourceItem {
  return {
    key: SCRIPT_KEY,
    kind: "script",
    title: "Load script",
    file: "",
    hash: sha256(text.replace(/\r\n/g, "\n").trimEnd()),
  };
}

export async function readSourceItems(
  srcDir: string,
  scriptPath: string,
  includeVariables: boolean,
  onInvalid: (file: string) => void,
): Promise<Map<string, SourceItem>> {
  const objects = await readdir(join(srcDir, "objects")).catch(() => [] as string[]);
  const files = [
    ...Object.keys(LIST_FILES).filter((file) => includeVariables || file !== VARIABLES_FILE),
    ...objects.filter((name) => name.toLowerCase().endsWith(".json")).map((name) => `objects/${name}`),
  ];
  const items = new Map<string, SourceItem>();
  for (const file of files) {
    const text = await readOptional(join(srcDir, file));
    if (text === undefined) {
      continue;
    }
    try {
      for (const item of itemsFromFile(file, text)) {
        items.set(item.key, item);
      }
    } catch {
      onInvalid(file);
    }
  }
  const script = await readOptional(scriptPath);
  if (script !== undefined) {
    items.set(SCRIPT_KEY, scriptItem(script));
  }
  return items;
}

function toItem(kind: SourceItemKind, file: string, value: unknown, fallbackId: string): SourceItem {
  const root = asRecord(value);
  const property = asRecord(root?.qProperty) ?? root;
  const info = asRecord(property?.qInfo) ?? asRecord(root?.qInfo);
  const meta = asRecord(property?.qMetaDef) ?? asRecord(root?.qMetaDef);
  // qlik-cli matches variables by name, and a name is unique within an app.
  const id =
    (kind === "variable" ? readString(property, ["qName"]) : readString(info, ["qId"])) ?? fallbackId;
  return {
    key: `${kind}:${id}`,
    kind,
    title: readString(meta, ["title"]) ?? readString(property, ["title"]) ?? id,
    file,
    hash: sha256(JSON.stringify(canonical(value))),
  };
}

/** Ignores key order, volatile fields, and secrets, none of which are real edits. */
function canonical(value: unknown): unknown {
  return sortKeys(redactSecretsInValue(stripTimestampFields(value, DEFAULT_TIMESTAMP_FIELDS)));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  const record = asRecord(value);
  if (!record) {
    return value;
  }
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sortKeys(record[key])]),
  );
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}
