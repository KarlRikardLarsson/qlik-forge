import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { asRecord, readBoolean, readString } from "../parsers/json";
import { isOauthBotSubject } from "../parsers/user";
import type { QlikUser } from "../types";

export type PrivateSheetDestination = "src" | "other-private" | "cli-private";

export interface PrivateSheetMove {
  fileName: string;
  destination: PrivateSheetDestination;
}

export function classifyPrivateSheet(
  document: unknown,
  user: QlikUser | undefined,
): PrivateSheetDestination {
  if (!isPrivateSheet(document)) {
    return "src";
  }
  if (!user) {
    return "other-private";
  }
  if (!ownerMatchesUser(document, user)) {
    return "other-private";
  }
  if (isOauthBotSubject(user.subject)) {
    return "cli-private";
  }
  return "src";
}

export async function sortPrivateSheets(options: {
  objectsDir: string;
  otherPrivateDir: string;
  cliPrivateDir: string;
  user: QlikUser | undefined;
}): Promise<PrivateSheetMove[]> {
  await mkdir(options.otherPrivateDir, { recursive: true });
  await mkdir(options.cliPrivateDir, { recursive: true });
  await clearDirectoryFiles(options.otherPrivateDir);
  await clearDirectoryFiles(options.cliPrivateDir);

  const moves: PrivateSheetMove[] = [];
  let entries;
  try {
    entries = await readdir(options.objectsDir, { withFileTypes: true });
  } catch {
    return moves;
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) {
      continue;
    }
    const filePath = join(options.objectsDir, entry.name);
    let document: unknown;
    try {
      document = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    } catch {
      continue;
    }
    const destination = classifyPrivateSheet(document, options.user);
    if (destination === "src") {
      continue;
    }
    const targetDir =
      destination === "cli-private" ? options.cliPrivateDir : options.otherPrivateDir;
    await rename(filePath, join(targetDir, entry.name));
    moves.push({ fileName: entry.name, destination });
  }

  return moves;
}

export function isPrivateSheet(document: unknown): boolean {
  const record = unwrap(document);
  if (!record || !isSheet(record, document)) {
    return false;
  }
  const meta = sheetMeta(record);
  return readBoolean(meta, ["published"]) === false;
}

function ownerMatchesUser(document: unknown, user: QlikUser): boolean {
  const record = unwrap(document);
  const meta = sheetMeta(record);
  const owner = meta?.owner ?? meta?.ownerId ?? record?.owner;
  const ownerRecord = asRecord(owner);
  const ownerId =
    readString(ownerRecord, ["id", "userId"]) ??
    (typeof owner === "string" ? owner : undefined) ??
    readString(meta, ["ownerId"]);
  const ownerDirectory = readString(ownerRecord, ["userDirectory", "directory"]);
  const ownerUserId = readString(ownerRecord, ["userId"]);
  const ownerSubject =
    ownerDirectory && ownerUserId ? `${ownerDirectory}\\${ownerUserId}` : undefined;

  const candidates = [ownerId, ownerUserId, ownerSubject]
    .filter((value): value is string => Boolean(value))
    .map(normalizeIdentity);
  const userIds = [user.id, user.subject, subjectTail(user.subject)]
    .filter((value): value is string => Boolean(value))
    .map(normalizeIdentity);

  return candidates.some((candidate) => userIds.includes(candidate));
}

function isSheet(record: Record<string, unknown>, document: unknown): boolean {
  const info = asRecord(record.qInfo);
  const type = readString(info, ["qType"]) ?? readString(record, ["qType", "type"]);
  if (type?.toLowerCase() === "sheet") {
    return true;
  }
  const root = asRecord(document);
  const fileHint = readString(root, ["qType"]);
  return fileHint?.toLowerCase() === "sheet";
}

function sheetMeta(record: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  return asRecord(record?.qMeta) ?? asRecord(record?.qMetaDef);
}

function unwrap(document: unknown): Record<string, unknown> | undefined {
  const record = asRecord(document);
  return asRecord(record?.qProperty) ?? record;
}

function normalizeIdentity(value: string): string {
  return value.replace(/\//g, "\\").replace(/\\+/g, "\\").trim().toLowerCase();
}

function subjectTail(subject: string): string | undefined {
  const normalized = subject.replace(/\//g, "\\");
  const index = normalized.lastIndexOf("\\");
  return index >= 0 ? normalized.slice(index + 1) : undefined;
}

async function clearDirectoryFiles(directory: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isFile()) {
      await rm(join(directory, entry.name));
    }
  }
}

export function sheetFileName(filePath: string): string {
  return basename(filePath);
}
