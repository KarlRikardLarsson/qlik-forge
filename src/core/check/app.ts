import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { mapParallel, PARALLEL_FILES } from "../parallel";
import { asArray, asRecord, readString } from "../parsers/json";
import type { DownloadedApp } from "../types";
import { findScriptSecrets, IGNORE_MARKER } from "./secrets";

export type Severity = "error" | "warning" | "info";

export interface Finding {
  rule:
    | "invalid-json"
    | "duplicate-id"
    | "missing-master-item"
    | "script-secret"
    | "duplicate-title"
    | "duplicate-definition"
    | "missing-description";
  severity: Severity;
  message: string;
  /** Relative to the workspace, with forward slashes. */
  file: string;
  /** Counted from 1. */
  line: number;
}

interface SourceFile {
  file: string;
  text: string;
  json: unknown;
}

interface MasterItem {
  id: string;
  title: string;
  description: string;
  definition: string;
}

/** Checks the local files of one app. Needs no connection to Qlik Cloud. */
export async function checkApp(root: string, app: DownloadedApp): Promise<Finding[]> {
  const findings: Finding[] = [];
  const read = async (file: string): Promise<SourceFile | undefined> => {
    const text = await readFile(join(root, file), "utf8").catch(() => undefined);
    if (text === undefined) {
      return undefined;
    }
    try {
      return { file, text, json: text.trim() ? (JSON.parse(text) as unknown) : [] };
    } catch {
      findings.push({
        rule: "invalid-json",
        severity: "error",
        message: "This file is not valid JSON, so Safe Build refuses it.",
        file,
        line: 1,
      });
      return undefined;
    }
  };

  const measures = await read(`${app.srcPath}/measures.json`);
  const dimensions = await read(`${app.srcPath}/dimensions.json`);
  const names = await readdir(join(root, app.srcPath, "objects")).catch(() => [] as string[]);
  const objectNames = names.filter((name) => name.toLowerCase().endsWith(".json")).sort();
  const objects = (
    await mapParallel(objectNames, PARALLEL_FILES, (name) => read(`${app.srcPath}/objects/${name}`))
  ).filter((object) => object !== undefined);

  const measureItems = masterItems(measures, readMeasure);
  const dimensionItems = masterItems(dimensions, readDimension);
  findings.push(
    ...checkMasterItems("measure", measures, measureItems),
    ...checkMasterItems("dimension", dimensions, dimensionItems),
    ...checkObjectIds(objects),
  );
  // Without both lists, every master measure and dimension would look missing.
  const known = new Set([...measureItems, ...dimensionItems].map((item) => item.id));
  findings.push(...checkReferences(objects, measures && dimensions ? known : undefined));

  const script = await readFile(join(root, app.scriptPath), "utf8").catch(() => "");
  for (const secret of findScriptSecrets(script)) {
    findings.push({
      rule: "script-secret",
      severity: "warning",
      message: `This line seems to contain a password or key (${secret.name}). Move it to a data connection, or add // ${IGNORE_MARKER} to the line if it is not a secret.`,
      file: app.scriptPath,
      line: secret.line,
    });
  }
  return findings;
}

function masterItems(
  source: SourceFile | undefined,
  read: (record: Record<string, unknown>) => Omit<MasterItem, "id" | "description">,
): MasterItem[] {
  return asArray(source?.json).flatMap((value) => {
    const record = unwrap(value);
    const id = readString(asRecord(record?.qInfo), ["qId"]);
    if (!record || !id) {
      return [];
    }
    const item = read(record);
    const meta = asRecord(record.qMetaDef);
    return [
      {
        id,
        title: readString(meta, ["title"]) ?? (item.title || id),
        description: readString(meta, ["description"])?.trim() ?? "",
        definition: item.definition,
      },
    ];
  });
}

function readMeasure(record: Record<string, unknown>): { title: string; definition: string } {
  const measure = asRecord(record.qMeasure);
  return {
    title: readString(measure, ["qLabel"]) ?? "",
    definition: (readString(measure, ["qDef"]) ?? "").replace(/^\s*=/, "").replace(/\s+/g, " ").trim(),
  };
}

function readDimension(record: Record<string, unknown>): { title: string; definition: string } {
  const dimension = asRecord(record.qDim);
  const fields = Array.isArray(dimension?.qFieldDefs) ? dimension.qFieldDefs : [];
  return {
    title: "",
    definition:
      fields.length > 0 ? JSON.stringify([fields, readString(dimension, ["qGrouping"]) ?? "N"]) : "",
  };
}

function checkMasterItems(
  kind: "measure" | "dimension",
  source: SourceFile | undefined,
  items: MasterItem[],
): Finding[] {
  if (!source) {
    return [];
  }
  const label = kind === "measure" ? "Measure" : "Dimension";
  const findings: Finding[] = [];
  const add = (rule: Finding["rule"], severity: Severity, message: string, item: MasterItem): void => {
    const nth = items.filter((other) => other.id === item.id).indexOf(item);
    findings.push({ rule, severity, message, file: source.file, line: lineOf(source.text, "qId", item.id, nth) });
  };
  const ids = new Map<string, MasterItem>();
  const titles = new Map<string, MasterItem>();
  const definitions = new Map<string, MasterItem>();
  for (const item of items) {
    const sameId = ids.get(item.id);
    if (sameId) {
      add("duplicate-id", "error", `${label} "${item.title}" has the same id as "${sameId.title}" (${item.id}).`, item);
      continue;
    }
    ids.set(item.id, item);

    const title = item.title.trim().toLowerCase();
    const sameTitle = titles.get(title);
    if (sameTitle) {
      add("duplicate-title", "warning", `Another ${kind} is also named "${item.title}".`, item);
    } else {
      titles.set(title, item);
    }

    const sameDefinition = item.definition ? definitions.get(item.definition) : undefined;
    if (sameDefinition) {
      add(
        "duplicate-definition",
        "warning",
        `${label} "${item.title}" has the same definition as "${sameDefinition.title}".`,
        item,
      );
    } else {
      definitions.set(item.definition, item);
    }

    if (!item.description) {
      add("missing-description", "info", `${label} "${item.title}" has no description.`, item);
    }
  }
  return findings;
}

function checkObjectIds(objects: SourceFile[]): Finding[] {
  const seen = new Map<string, string>();
  return objects.flatMap(({ file, text, json }) => {
    const id = readString(asRecord(unwrap(json)?.qInfo), ["qId"]);
    const first = id ? seen.get(id) : undefined;
    if (!id || !first) {
      if (id) {
        seen.set(id, file);
      }
      return [];
    }
    return [
      {
        rule: "duplicate-id",
        severity: "error",
        message: `This object has the same id as ${first} (${id}), so one overwrites the other.`,
        file,
        line: lineOf(text, "qId", id),
      } satisfies Finding,
    ];
  });
}

/** Only warnings: Qlik Cloud keeps references to deleted items, and the files cannot show whether one still matters. */
function checkReferences(objects: SourceFile[], masterItemIds: Set<string> | undefined): Finding[] {
  const objectIds = new Set(
    objects.map(({ json }) => readString(asRecord(unwrap(json)?.qInfo), ["qId"])),
  );
  return objects.flatMap(({ file, text, json }) => {
    const missing = (
      key: string,
      ids: string[],
      what: string,
      known: (id: string) => boolean,
    ): Finding[] =>
      [...new Set(ids)]
        // A list definition maps a key to a path, such as "qExtendsId": "/qExtendsId".
        .filter((id) => !id.startsWith("/") && !known(id))
        .map((id) => ({
          rule: "missing-master-item",
          severity: "warning",
          message: `This object refers to a ${what} that is not in the downloaded files (${id}). It may have been deleted from the app.`,
          file,
          line: lineOf(text, key, id),
        }));
    return [
      ...missing(
        "qLibraryId",
        valuesOf(json, "qLibraryId"),
        "master measure or dimension",
        (id) => !masterItemIds || masterItemIds.has(id),
      ),
      ...missing("qExtendsId", extendedIds(json), "master visualization", (id) => objectIds.has(id)),
    ];
  });
}

/** The master visualizations that an object and its children are instances of. */
function extendedIds(value: unknown): string[] {
  const id = readString(unwrap(value), ["qExtendsId"]);
  return [...(id ? [id] : []), ...asArray(asRecord(value)?.qChildren).flatMap(extendedIds)];
}

/** Every non-empty value of a key. Skips qLayoutExclude and qUndoExclude, which hold unused old settings. */
function valuesOf(value: unknown, key: string): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => valuesOf(item, key));
  }
  const record = asRecord(value);
  if (!record) {
    return [];
  }
  return Object.entries(record).flatMap(([name, nested]) => {
    if (name === "qLayoutExclude" || name === "qUndoExclude") {
      return [];
    }
    return name === key && typeof nested === "string" ? (nested ? [nested] : []) : valuesOf(nested, key);
  });
}

function unwrap(value: unknown): Record<string, unknown> | undefined {
  const record = asRecord(value);
  return asRecord(record?.qProperty) ?? record;
}

function lineOf(text: string, key: string, value: string, nth = 0): number {
  const literal = (part: string): string => JSON.stringify(part).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [...text.matchAll(new RegExp(`${literal(key)}\\s*:\\s*${literal(value)}`, "g"))];
  const index = matches[nth]?.index ?? 0;
  return text.slice(0, index).split("\n").length;
}
