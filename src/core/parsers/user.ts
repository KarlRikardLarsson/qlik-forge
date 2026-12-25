import type { QlikUser } from "../types";
import { asRecord, extractJsonPayload, readString } from "./json";

export function parseUserMe(output: string): QlikUser | undefined {
  const json = extractJsonPayload(output);
  const record = asRecord(json);
  if (!record) {
    return parseUserMeTable(output);
  }

  const nested = asRecord(record.data) ?? asRecord(record.attributes) ?? record;
  const id = readString(nested, ["id", "userId"]) ?? readString(record, ["id", "userId"]);
  const subject =
    readString(nested, ["subject", "userDirectory"]) ??
    readString(record, ["subject"]);
  const name = readString(nested, ["name", "userName"]) ?? readString(record, ["name"]);

  if (!id && !subject) {
    return undefined;
  }

  return {
    id: id ?? subject ?? "",
    subject: subject ?? "",
    name,
  };
}

export function isOauthBotSubject(subject: string | undefined): boolean {
  if (!subject) {
    return false;
  }
  const normalized = subject.replace(/\//g, "\\").replace(/\\+/g, "\\").trim().toLowerCase();
  return normalized.startsWith("qlikbot\\") || normalized === "qlikbot";
}

function parseUserMeTable(output: string): QlikUser | undefined {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const subjectMatch = line.match(/qlikbot\\+\S+/i);
    if (subjectMatch) {
      return { id: subjectMatch[0], subject: subjectMatch[0] };
    }
  }
  return undefined;
}
