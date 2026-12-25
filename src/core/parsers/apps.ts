import type { QlikApp } from "../types";
import { asArray, asRecord, extractJsonPayload, readString } from "./json";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseApps(output: string): QlikApp[] {
  const json = extractJsonPayload(output);
  if (json !== undefined) {
    const parsed = asArray(json)
      .map((entry) => appFromUnknown(entry))
      .filter((item): item is QlikApp => Boolean(item));
    if (parsed.length > 0) {
      return parsed;
    }
  }
  return parseAppsTable(output);
}

function appFromUnknown(entry: unknown): QlikApp | undefined {
  const record = asRecord(entry);
  if (!record) {
    return undefined;
  }

  const attributes = asRecord(record.attributes);
  const resourceId = readString(record, ["resourceId", "appId"]);
  const attributeId = readString(attributes, ["id"]);
  const rawId = readString(record, ["id"]);
  const id =
    resourceId ??
    attributeId ??
    (rawId && UUID_RE.test(rawId) ? rawId : undefined) ??
    rawId;

  const name =
    readString(record, ["name", "Name", "title"]) ??
    readString(attributes, ["name", "title"]);

  if (!id || !name) {
    return undefined;
  }

  return {
    id,
    name,
    spaceId:
      readString(record, ["spaceId", "space"]) ??
      readString(attributes, ["spaceId"]) ??
      readString(asRecord(record.resourceAttributes), ["spaceId"]),
    description:
      readString(record, ["description"]) ??
      readString(attributes, ["description"]),
  };
}

function parseAppsTable(output: string): QlikApp[] {
  const apps: QlikApp[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^id\b/i.test(line) || /^name\b/i.test(line) || /^-+$/.test(line)) {
      continue;
    }
    const uuidMatch = line.match(UUID_RE);
    if (!uuidMatch) {
      continue;
    }
    const id = uuidMatch[0];
    const name = line.replace(id, "").replace(/\s{2,}/g, " ").trim() || id;
    apps.push({ id, name });
  }
  return apps;
}

export function parseApp(output: string): QlikApp | undefined {
  const json = extractJsonPayload(output);
  if (json !== undefined) {
    return appFromUnknown(json) ?? appFromUnknown(asRecord(json)?.data) ?? parseApps(output)[0];
  }
  return parseApps(output)[0];
}

export interface AppSpaceMetadata {
  spaceId?: string;
  spaceIdPresent: boolean;
  spaceType?: string;
}

export function parseAppSpaceMetadata(output: string): AppSpaceMetadata {
  const json = extractJsonPayload(output);
  const record = asRecord(json) ?? asRecord(asRecord(json)?.data);
  if (!record) {
    return { spaceIdPresent: false };
  }

  const appRecords = [record, asRecord(record.attributes), asRecord(record.resourceAttributes)];
  const spaceRecords = [
    asRecord(record.space),
    asRecord(asRecord(record.attributes)?.space),
    asRecord(asRecord(record.resourceAttributes)?.space),
  ];

  let spaceId: string | undefined;
  let spaceIdPresent = false;
  let spaceType: string | undefined;

  for (const source of appRecords) {
    if (!source) {
      continue;
    }
    ({ spaceId, spaceIdPresent } = mergeSpaceId(spaceId, spaceIdPresent, readSpaceIdField(source)));
    spaceType = mergeSpaceType(spaceType, readString(source, ["spaceType"]));
  }

  for (const source of spaceRecords) {
    if (!source) {
      continue;
    }
    ({ spaceId, spaceIdPresent } = mergeSpaceId(spaceId, spaceIdPresent, readSpaceIdField(source)));
    spaceType = mergeSpaceType(spaceType, readString(source, ["type", "spaceType"]));
  }

  return { spaceId, spaceIdPresent, spaceType };
}

function mergeSpaceId(
  current: string | undefined,
  present: boolean,
  field: { present: boolean; value: string },
): { spaceId: string | undefined; spaceIdPresent: boolean } {
  if (!field.present) {
    return { spaceId: current, spaceIdPresent: present };
  }
  if (field.value && field.value.toLowerCase() !== "personal") {
    return { spaceId: field.value, spaceIdPresent: true };
  }
  return { spaceId: current ?? field.value, spaceIdPresent: true };
}

function mergeSpaceType(current: string | undefined, value: string | undefined): string | undefined {
  if (!value) {
    return current;
  }
  const normalized = value.toLowerCase();
  if (normalized !== "personal") {
    return normalized;
  }
  return current ?? normalized;
}

function readSpaceIdField(
  record: Record<string, unknown>,
): { present: boolean; value: string } {
  for (const key of ["spaceId", "space"]) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      continue;
    }
    const value = record[key];
    if (typeof value === "string") {
      return { present: true, value: value.trim() };
    }
    const nested = asRecord(value);
    if (nested) {
      const nestedId = nested.spaceId ?? nested.id;
      if (typeof nestedId === "string") {
        return { present: true, value: nestedId.trim() };
      }
    }
  }
  return { present: false, value: "" };
}

export function parseAppId(output: string): string | undefined {
  const json = extractJsonPayload(output);
  const record = asRecord(json);
  const attributes = asRecord(record?.attributes);
  return (
    readString(record, ["resourceId", "appId", "id"]) ??
    readString(attributes, ["id"])
  );
}
