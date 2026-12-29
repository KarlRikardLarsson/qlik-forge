import { asRecord, extractJsonPayload, readBoolean, readString } from "./json";

export interface DataModelTable {
  name: string;
  rowCount: number;
  fieldCount: number;
  keyFieldCount: number;
  isSystem: boolean;
  isSynthetic: boolean;
  isLoose: boolean;
}

export interface DataModelField {
  name: string;
  srcTables: string[];
  isSystem: boolean;
  isSynthetic: boolean;
  tags?: string[];
}

export interface DataModelMetadata {
  tables: DataModelTable[];
  fields: DataModelField[];
}

const SYNTHETIC_NAME_PATTERN = /^\$syn\b/i;

export function isSyntheticName(name: string): boolean {
  return SYNTHETIC_NAME_PATTERN.test(name.trim());
}

/**
 * Parses data model metadata from either `qlik app data metadata --json` (Qlik Cloud REST)
 * or `qlik app meta --json` / `qlik app tables --json` (Qlik Associative Engine).
 */
export function parseDataModelMetadata(output: string): DataModelMetadata | undefined {
  const payload = extractJsonPayload(output);
  if (payload === undefined) {
    return undefined;
  }

  if (Array.isArray(payload)) {
    const tables = payload.map(parseTable).filter((item): item is DataModelTable => Boolean(item));
    return tables.length > 0 ? { tables, fields: [] } : undefined;
  }

  const root = asRecord(payload);
  if (!root) {
    return undefined;
  }
  const container = asRecord(root.data) ?? asRecord(root.result) ?? root;

  const rawTables = firstArray(container, ["tables", "qtr"]);
  const rawFields = firstArray(container, ["fields"]);
  const rawKeys = firstArray(container, ["qk", "keys", "associations"]);

  if (rawTables === undefined && rawFields === undefined && rawKeys === undefined) {
    return undefined;
  }

  const tables = (rawTables ?? [])
    .map(parseTable)
    .filter((item): item is DataModelTable => Boolean(item));
  const fields = (rawFields ?? [])
    .map(parseField)
    .filter((item): item is DataModelField => Boolean(item));

  for (const keyEntry of rawKeys ?? []) {
    const keyFields = parseKeyEntryAsFields(keyEntry);
    for (const keyField of keyFields) {
      if (!fields.some((existing) => existing.name === keyField.name)) {
        fields.push(keyField);
      }
    }
  }

  return { tables, fields };
}

function parseTable(entry: unknown): DataModelTable | undefined {
  const record = asRecord(entry);
  if (!record) {
    return undefined;
  }
  const name = readString(record, ["name", "qName", "tableName"]);
  if (!name) {
    return undefined;
  }
  const isSynthetic =
    readBoolean(record, ["is_synthetic", "isSynthetic", "qIsSynthetic"]) ??
    isSyntheticName(name);
  const isSystem =
    readBoolean(record, ["is_system", "isSystem", "qIsSystem"]) ?? isSynthetic;
  const isLoose =
    readBoolean(record, ["is_loose", "isLoose", "loose", "qLoose"]) ?? false;
  const rowCount = readNumber(record, ["no_of_rows", "noOfRows", "qNoOfRows", "rows", "rowCount"]) ?? 0;
  const fieldCount =
    readNumber(record, ["no_of_fields", "noOfFields", "qNoOfFields", "fields"]) ?? 0;
  const keyFieldCount =
    readNumber(record, ["no_of_key_fields", "noOfKeyFields", "qNoOfKeyFields", "keyFields"]) ?? 0;

  return {
    name,
    rowCount,
    fieldCount,
    keyFieldCount,
    isSystem,
    isSynthetic,
    isLoose,
  };
}

function parseField(entry: unknown): DataModelField | undefined {
  const record = asRecord(entry);
  if (!record) {
    return undefined;
  }
  const name = readString(record, ["name", "qName", "fieldName"]);
  if (!name) {
    return undefined;
  }
  const srcTables = readStringArray(record, ["src_tables", "srcTables", "qSrcTables", "tables"]);
  const isSynthetic =
    readBoolean(record, ["is_synthetic", "isSynthetic", "qIsSynthetic"]) ??
    isSyntheticName(name);
  const isSystem =
    readBoolean(record, ["is_system", "isSystem", "qIsSystem"]) ?? isSynthetic;
  const tags = readStringArray(record, ["tags", "qTags", "qFieldTags"]);
  return {
    name,
    srcTables,
    isSystem,
    isSynthetic,
    tags,
  };
}

/** Converts Engine `qk` key association objects into `DataModelField` records for cycle analysis. */
function parseKeyEntryAsFields(entry: unknown): DataModelField[] {
  const record = asRecord(entry);
  if (!record) {
    return [];
  }
  const keyNames = readStringArray(record, ["qKeyFields", "keyFields", "fields"]);
  const tables = readStringArray(record, ["qTables", "tables"]);
  if (keyNames.length === 0 || tables.length === 0) {
    return [];
  }
  return keyNames.map((name) => {
    const isSynthetic = isSyntheticName(name);
    return {
      name,
      srcTables: tables,
      isSystem: isSynthetic,
      isSynthetic,
      tags: [],
    };
  });
}

function firstArray(record: Record<string, unknown>, keys: string[]): unknown[] | undefined {
  for (const key of keys) {
    if (Array.isArray(record[key])) {
      return record[key] as unknown[];
    }
  }
  return undefined;
}

function readNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value.trim());
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
}

function readStringArray(record: Record<string, unknown>, keys: string[]): string[] {
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) {
      return value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
    }
  }
  return [];
}
