import type { QlikAutomation } from "../types";
import { asArray, asRecord, extractJsonPayload, readString } from "./json";

export function parseAutomations(output: string): QlikAutomation[] {
  return asArray(extractJsonPayload(stripCliWarnings(output)))
    .map((entry) => automationFromUnknown(entry))
    .filter((item): item is QlikAutomation => Boolean(item));
}

export function parseAutomation(output: string): QlikAutomation | undefined {
  const json = extractJsonPayload(stripCliWarnings(output));
  return automationFromUnknown(json) ?? automationFromUnknown(asRecord(json)?.data);
}

export function automationCursor(output: string): string | undefined {
  const json = extractJsonPayload(stripCliWarnings(output));
  const record = asRecord(json);
  const links = asRecord(record?.links);
  const next = asRecord(links?.next);
  return readString(record, ["cursor", "next"]) ?? readString(next, ["href", "cursor"]);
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

function stripCliWarnings(output: string): string {
  return output
    .split(/\r?\n/)
    .filter((line) => !/^warning:/i.test(line.trim()))
    .join("\n");
}
