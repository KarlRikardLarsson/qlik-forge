import type { QlikAutomation } from "../types";
import { asArray, asRecord, extractJsonPayload, readString } from "./json";

const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function parseAutomations(output: string): QlikAutomation[] {
  const json = extractJsonPayload(stripCliWarnings(output));
  if (json !== undefined) {
    const parsed = asArray(json)
      .map((entry) => automationFromUnknown(entry))
      .filter((item): item is QlikAutomation => Boolean(item));
    if (parsed.length > 0 || Array.isArray(json) || asRecord(json)?.data) {
      return parsed;
    }
  }
  return parseAutomationsTable(output);
}

export function parseAutomation(output: string): QlikAutomation | undefined {
  const json = extractJsonPayload(stripCliWarnings(output));
  if (json !== undefined) {
    return automationFromUnknown(json) ?? automationFromUnknown(asRecord(json)?.data);
  }
  return parseAutomations(output)[0];
}

export function automationCursor(output: string): string | undefined {
  const json = extractJsonPayload(stripCliWarnings(output));
  const record = asRecord(json);
  const links = asRecord(record?.links);
  const next = asRecord(links?.next);
  return (
    readString(record, ["cursor", "next"]) ??
    readString(next, ["href", "cursor"]) ??
    undefined
  );
}

function automationFromUnknown(entry: unknown): QlikAutomation | undefined {
  const record = asRecord(entry);
  if (!record) {
    return undefined;
  }
  const attributes = asRecord(record.attributes) ?? record;
  const id =
    readString(record, ["id", "automationId"]) ??
    readString(attributes, ["id", "automationId"]);
  const name =
    readString(record, ["name", "title"]) ??
    readString(attributes, ["name", "title"]);
  if (!id || !name) {
    return undefined;
  }
  return {
    id,
    name,
    state: readString(record, ["state"]) ?? readString(attributes, ["state"]),
    spaceId: readString(record, ["spaceId"]) ?? readString(attributes, ["spaceId"]),
  };
}

function parseAutomationsTable(output: string): QlikAutomation[] {
  const automations: QlikAutomation[] = [];
  for (const rawLine of stripCliWarnings(output).split(/\r?\n/)) {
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
    automations.push({ id, name });
  }
  return automations;
}

function stripCliWarnings(output: string): string {
  return output
    .split(/\r?\n/)
    .filter((line) => !/^warning:/i.test(line.trim()))
    .join("\n");
}
