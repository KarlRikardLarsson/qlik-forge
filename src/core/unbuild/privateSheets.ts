import { readdir, readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { readPublicState } from "../build/sheets";
import { mapParallel, PARALLEL_FILES } from "../parallel";
import { asRecord, readString } from "../parsers/json";
import type { CliExecutor } from "../types";

/** Each check opens the app, and Qlik Cloud limits how many sessions one user can have open. */
const PARALLEL_CHECKS = 4;

/** A sheet that is in the app but not in the files. */
export interface LeftOutSheet {
  id: string;
  title: string;
  /** "unknown" when Qlik Cloud did not tell whether the sheet is public. */
  reason: "private" | "unknown";
}

interface SheetFile {
  path: string;
  id: string;
  title: string;
}

/** The ids of the sheets in the folder. */
export async function readSheetIds(objectsDir: string): Promise<Set<string>> {
  return new Set((await readSheets(objectsDir)).map(({ id }) => id));
}

/**
 * Deletes the files of private sheets that this download brought. A sheet that was in the files
 * before stays, because someone put it there, such as a new sheet that is not public yet.
 */
export async function leaveOutPrivateSheets(
  cli: CliExecutor,
  appId: string,
  objectsDir: string,
  inFilesBefore: ReadonlySet<string>,
): Promise<LeftOutSheet[]> {
  const added = (await readSheets(objectsDir)).filter(({ id }) => !inFilesBefore.has(id));
  const results = await mapParallel(added, PARALLEL_CHECKS, async ({ path, id, title }) => {
    const isPublic = await readPublicState(cli, appId, id);
    if (isPublic) {
      return undefined;
    }
    await rm(path);
    return { id, title, reason: isPublic === false ? ("private" as const) : ("unknown" as const) };
  });
  return results.filter((sheet) => sheet !== undefined);
}

/** One sentence for the person who downloads. Empty when nothing was left out. */
export function describeLeftOut(sheets: LeftOutSheet[]): string {
  const names = (reason: LeftOutSheet["reason"]): string[] =>
    sheets.filter((sheet) => sheet.reason === reason).map(({ title }) => title);
  const [isPrivate, unknown] = [names("private"), names("unknown")];
  return [
    ...(isPrivate.length > 0 ? [`Left out ${count(isPrivate.length, "private sheet")}: ${isPrivate.join(", ")}.`] : []),
    ...(unknown.length > 0
      ? [`Left out ${count(unknown.length, "sheet")} that Qlik Cloud did not say is public: ${unknown.join(", ")}. Download the app again to retry.`]
      : []),
  ].join(" ");
}

/** Deletes a folder that earlier versions kept private sheets in, unless it has subfolders. */
export async function removePrivateFolder(directory: string): Promise<void> {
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
  if (entries.every((entry) => entry.isFile())) {
    await rmdir(directory);
  }
}

async function readSheets(objectsDir: string): Promise<SheetFile[]> {
  const names = (await readdir(objectsDir).catch(() => [] as string[])).filter((name) =>
    name.toLowerCase().endsWith(".json"),
  );
  const sheets = await mapParallel(names, PARALLEL_FILES, async (name) => {
    const path = join(objectsDir, name);
    const sheet = parseSheet(await readFile(path, "utf8"));
    return sheet && { path, ...sheet };
  });
  return sheets.filter((sheet) => sheet !== undefined);
}

/** The id and title when the text is a sheet's file. */
export function parseSheet(text: string): { id: string; title: string } | undefined {
  let root;
  try {
    root = asRecord(JSON.parse(text));
  } catch {
    return undefined;
  }
  const properties = asRecord(root?.qProperty) ?? root;
  const info = asRecord(properties?.qInfo);
  const id = readString(info, ["qId"]);
  if (!id || readString(info, ["qType"])?.toLowerCase() !== "sheet") {
    return undefined;
  }
  return { id, title: readString(asRecord(properties?.qMetaDef), ["title"]) ?? id };
}

function count(number: number, noun: string): string {
  return `${number} ${noun}${number === 1 ? "" : "s"}`;
}
