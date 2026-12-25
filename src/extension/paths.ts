import { readdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import * as vscode from "vscode";
import { isUnbuiltAppDirectory } from "../core/inspect/reader";
import { discoverDownloadedApps, resolveAppPaths } from "../core/layout/manifest";
import { readConfig } from "./config";

export function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

export function layoutRoot(configuredDirectory: string): string {
  const root = workspaceRoot() ?? process.cwd();
  if (!configuredDirectory) {
    return root;
  }
  return isAbsolute(configuredDirectory)
    ? configuredDirectory
    : resolve(root, configuredDirectory);
}

/** The folder that holds downloads, or undefined when no folder is open. */
export function localRoot(): string | undefined {
  const { unbuildDirectory } = readConfig();
  return workspaceRoot() || isAbsolute(unbuildDirectory) ? layoutRoot(unbuildDirectory) : undefined;
}

export interface LocalApp {
  id: string;
  name: string;
  spaceId?: string;
  srcDir: string;
}

/** Apps with local source, by app id. Folders not linked to a cloud app are left out. */
export async function downloadedApps(): Promise<Map<string, LocalApp>> {
  const root = localRoot();
  const apps = new Map<string, LocalApp>();
  for (const app of root ? await discoverDownloadedApps(root) : []) {
    const srcDir = join(root!, app.srcPath);
    if (app.appId && (await looksLikeUnbuiltApp(srcDir))) {
      apps.set(app.appId, { id: app.appId, name: app.appName, spaceId: app.spaceId, srcDir });
    }
  }
  return apps;
}

/** The app that a file or folder in the Explorer belongs to. */
export async function findAppForPath(path: string): Promise<Omit<LocalApp, "srcDir"> | undefined> {
  const root = localRoot();
  if (!root) {
    return undefined;
  }
  const app = (await discoverDownloadedApps(root)).find(({ srcPath, scriptPath }) => {
    const folder = dirname(join(root, srcPath));
    return path === join(root, scriptPath) || path === folder || path.startsWith(folder + sep);
  });
  return app && { id: app.appId, name: app.appName, spaceId: app.spaceId };
}

/**
 * The local source of one specific app. Never falls back to another app's
 * folder, because Safe Build pushes whatever this returns.
 */
export async function findUnbuiltDirectoryForApp(
  appId: string,
  appName: string,
): Promise<string | undefined> {
  const root = localRoot();
  if (!root) {
    return undefined;
  }
  const { srcDir } = resolveAppPaths(root, { appId, appName }, await discoverDownloadedApps(root));
  return (await looksLikeUnbuiltApp(srcDir)) ? srcDir : undefined;
}

/** The source folder for a folder clicked in the Explorer: the app folder or the source itself. */
export async function findUnbuiltDirectoryForPath(path: string): Promise<string | undefined> {
  const source = join(path, "src");
  return (await looksLikeUnbuiltApp(source)) ? source : walkUpForUnbuiltApp(path);
}

async function looksLikeUnbuiltApp(directory: string): Promise<boolean> {
  try {
    const info = await stat(directory);
    if (!info.isDirectory()) {
      return false;
    }
    const names = await readdir(directory);
    return isUnbuiltAppDirectory(names);
  } catch {
    return false;
  }
}

async function walkUpForUnbuiltApp(filePath: string): Promise<string | undefined> {
  let current = filePath;
  for (let i = 0; i < 8; i += 1) {
    const dir = (await stat(current).catch(() => undefined))?.isDirectory()
      ? current
      : dirname(current);
    if (await looksLikeUnbuiltApp(dir)) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    current = parent;
  }
  return undefined;
}
