import { join, relative } from "node:path";
import { HypersmithError } from "../errors";
import { discoverDownloadedApps } from "../layout/manifest";
import { toPosixPath } from "../layout/paths";
import { rewriteCleanFiles } from "./cleanup";

export interface FormatResult {
  apps: number;
  /** Relative to the workspace, with forward slashes. */
  filesRewritten: string[];
  invalidFiles: string[];
}

/** Writes local app files the way a download writes them, so hand-made edits give small git diffs. */
export async function formatWorkspace(root: string, app?: string): Promise<FormatResult> {
  const apps = (await discoverDownloadedApps(root)).filter(
    (entry) => !app || entry.appId === app || entry.appName === app,
  );
  if (app && apps.length === 0) {
    throw new HypersmithError("APP_NOT_FOUND", `No downloaded app has the id or name ${app}.`);
  }
  const result: FormatResult = { apps: apps.length, filesRewritten: [], invalidFiles: [] };
  const toRelative = (path: string): string => toPosixPath(relative(root, path));
  for (const entry of apps) {
    const { filesRewritten, invalidFiles } = await rewriteCleanFiles(join(root, entry.srcPath));
    result.filesRewritten.push(...filesRewritten.map(toRelative));
    result.invalidFiles.push(...invalidFiles.map(toRelative));
  }
  return result;
}
