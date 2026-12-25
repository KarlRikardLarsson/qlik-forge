import type { QlikSpace } from "../types";
import { asArray, asRecord, extractJsonPayload, readString } from "./json";

export function parseSpace(output: string): QlikSpace | undefined {
  const json = extractJsonPayload(output);
  if (json !== undefined) {
    return spaceFromUnknown(json) ?? spaceFromUnknown(asRecord(json)?.data) ?? parseSpaces(output)[0];
  }
  return parseSpaces(output)[0];
}

export function parseSpaces(output: string): QlikSpace[] {
  const json = extractJsonPayload(output);
  if (json !== undefined) {
    const parsed = asArray(json)
      .map((entry) => spaceFromUnknown(entry))
      .filter((item): item is QlikSpace => Boolean(item));
    if (parsed.length > 0) {
      return parsed;
    }
  }
  return parseSpacesTable(output);
}

function spaceFromUnknown(entry: unknown): QlikSpace | undefined {
  const record = asRecord(entry);
  const id = readString(record, ["id", "Id", "spaceId"]);
  const name = readString(record, ["name", "Name"]) ?? (id ? "Personal" : undefined);
  if (!id || !name) {
    return undefined;
  }
  return {
    id,
    name,
    type: readString(record, ["type", "Type"]) ?? "shared",
    ownerId: readString(record, ["ownerId", "owner"]),
  };
}

function parseSpacesTable(output: string): QlikSpace[] {
  const spaces: QlikSpace[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^id\b/i.test(line) || /^-+$/.test(line)) {
      continue;
    }
    const columns = line.split(/\s{2,}|\s+\|\s+/).map((part) => part.trim()).filter(Boolean);
    if (columns.length >= 2 && /^[a-f0-9]{16,}$/i.test(columns[0] ?? "")) {
      spaces.push({
        id: columns[0]!,
        name: columns[1]!,
        type: columns[2] ?? "shared",
      });
    }
  }
  return spaces;
}
