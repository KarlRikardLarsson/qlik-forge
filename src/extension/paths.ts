import { readdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import * as vscode from "vscode";
import { isUnbuiltAppDirectory } from "../core/inspect/reader";
import { discoverDownloadedApps } from "../core/layout/manifest";
import {
  appScriptPath,
  appSrcPath,
  relativeWorkspacePath,
} from "../core/layout/paths";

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

export function resolveUnbuildDirectory(
  appName: string,
  configuredDirectory: string,
): string {
  return appSrcPath(layoutRoot(configuredDirectory), appName);
}

export function resolveScriptPath(appName: string, configuredDirectory: string): string {
  return appScriptPath(layoutRoot(configuredDirectory), appName);
}

export async function findUnbuiltDirectoryForApp(
  appId: string,
  appName: string,
  configuredDirectory: string,
): Promise<string | undefined> {
  const root = layoutRoot(configuredDirectory);
  const discovered = await discoverDownloadedApps(root);
  const match = discovered.find((app) => app.appId === appId || app.appName === appName);
  if (match) {
    const absolute = join(root, match.srcPath);
    if (await looksLikeUnbuiltApp(absolute)) {
      return absolute;
    }
  }

  const preferred = resolveUnbuildDirectory(appName, configuredDirectory);
  if (await looksLikeUnbuiltApp(preferred)) {
    return preferred;
  }

  const roots = vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? [];
  for (const folder of roots) {
    const found = await searchUnbuiltApp(folder, 0);
    if (found) {
      return found;
    }
  }
  return undefined;
}

export async function findAnyUnbuiltDirectory(): Promise<string | undefined> {
  const editorPath = vscode.window.activeTextEditor?.document.uri.fsPath;
  if (editorPath) {
    const fromEditor = await walkUpForUnbuiltApp(editorPath);
    if (fromEditor) {
      return fromEditor;
    }
  }

  const roots = vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? [];
  for (const root of roots) {
    const discovered = await discoverDownloadedApps(root);
    for (const app of discovered) {
      const absolute = join(root, app.srcPath);
      if (await looksLikeUnbuiltApp(absolute)) {
        return absolute;
      }
    }
    const match = await searchUnbuiltApp(root, 0);
    if (match) {
      return match;
    }
  }
  return undefined;
}

export function workspaceRelative(absolutePath: string, configuredDirectory: string): string {
  return relativeWorkspacePath(layoutRoot(configuredDirectory), absolutePath);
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

async function searchUnbuiltApp(directory: string, depth: number): Promise<string | undefined> {
  if (depth > 4) {
    return undefined;
  }
  if (await looksLikeUnbuiltApp(directory)) {
    return directory;
  }

  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return undefined;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") {
      continue;
    }
    const match = await searchUnbuiltApp(join(directory, entry.name), depth + 1);
    if (match) {
      return match;
    }
  }
  return undefined;
}
