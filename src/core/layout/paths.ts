import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const APPS_DIR = "apps";
export const SRC_DIR = "src";
const SCRIPT_DIR = "qlik cloud";
const AUTOMATIONS_DIR = "automations";
const DATA_PRODUCTS_DIR = "data-products";
export const OTHER_PRIVATE_DIR = "other-private";
export const CLI_PRIVATE_DIR = "cli-private";
const DATA_DIR = ".hypersmith";
/** The name before 0.23.0, when Hypersmith was called Qlik Forge. */
const LEGACY_DATA_DIR = ".qlik-forge";
const MANIFEST_FILE = "manifest.json";
/** For file watchers, which must see the file before anyone knows which folder a repository has. */
export const MANIFEST_GLOBS = [DATA_DIR, LEGACY_DATA_DIR].map((directory) => `${directory}/${MANIFEST_FILE}`);
export const RESOURCE_MAP_FILE = "resource-map.json";

export const FORBIDDEN_SRC_FILES = [
  "script.qvs",
  "script.txt",
  "variables.json",
  "variable.json",
] as const;

export function sanitizeAppFolderName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[<>:"/\\|?*]/g, "-")
    .split("")
    .map((char) => (char.charCodeAt(0) < 32 ? "-" : char))
    .join("")
    .replace(/[. ]+$/g, "")
    .slice(0, 120);
  return cleaned || "app";
}

export function sanitizeFileName(name: string): string {
  return sanitizeAppFolderName(name);
}

/**
 * The folder for the manifest and baselines. A repository from before the rename keeps its folder,
 * because the deploy workflow that is already committed there reads the manifest from it.
 */
export function dataDir(workspaceRoot: string): string {
  const has = (directory: string): boolean => existsSync(join(workspaceRoot, directory, MANIFEST_FILE));
  return !has(DATA_DIR) && has(LEGACY_DATA_DIR) ? LEGACY_DATA_DIR : DATA_DIR;
}

export function manifestPath(workspaceRoot: string): string {
  return join(workspaceRoot, dataDir(workspaceRoot), MANIFEST_FILE);
}

/** Walk up from a folder until the Hypersmith manifest, or a leftover tenant file, is found. */
export function findWorkspaceRoot(start: string): string {
  const origin = resolve(start);
  let current = origin;
  for (;;) {
    if (
      existsSync(join(current, DATA_DIR, MANIFEST_FILE)) ||
      existsSync(join(current, LEGACY_DATA_DIR, MANIFEST_FILE)) ||
      existsSync(join(current, DATA_DIR, "tenant.json")) ||
      existsSync(join(current, LEGACY_DATA_DIR, "tenant.json"))
    ) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return origin;
    }
    current = parent;
  }
}

export function toPosixPath(value: string): string {
  return value.replace(/\\/g, "/");
}

function appFolderPath(workspaceRoot: string, appName: string): string {
  return join(workspaceRoot, APPS_DIR, sanitizeAppFolderName(appName));
}

export function appSrcPath(workspaceRoot: string, appName: string): string {
  return join(appFolderPath(workspaceRoot, appName), SRC_DIR);
}

export function appScriptPath(workspaceRoot: string, appName: string): string {
  return join(workspaceRoot, SCRIPT_DIR, `${sanitizeAppFolderName(appName)}.app.qvs`);
}

export function automationFilePath(workspaceRoot: string, automationName: string): string {
  return join(workspaceRoot, AUTOMATIONS_DIR, `${sanitizeFileName(automationName)}.json`);
}

export function dataProductFolderPath(workspaceRoot: string, productName: string): string {
  return join(workspaceRoot, DATA_PRODUCTS_DIR, sanitizeFileName(productName));
}

export function relativeWorkspacePath(workspaceRoot: string, absolutePath: string): string {
  const root = toPosixPath(workspaceRoot).replace(/\/+$/, "");
  const target = toPosixPath(absolutePath);
  if (target === root) {
    return ".";
  }
  if (target.startsWith(`${root}/`)) {
    return target.slice(root.length + 1);
  }
  return target;
}
