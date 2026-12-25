import { join } from "node:path";

export const APPS_DIR = "apps";
export const SRC_DIR = "src";
export const SCRIPT_DIR = "qlik cloud";
export const AUTOMATIONS_DIR = "automations";
export const DATA_PRODUCTS_DIR = "data-products";
export const SEMANTIC_LAYERS_DIR = "semantic-layers";
export const OTHER_PRIVATE_DIR = "other-private";
export const CLI_PRIVATE_DIR = "cli-private";
export const MANIFEST_RELATIVE_PATH = ".qlik-forge/manifest.json";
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

export function toPosixPath(value: string): string {
  return value.replace(/\\/g, "/");
}

export function appFolderPath(workspaceRoot: string, appName: string): string {
  return join(workspaceRoot, APPS_DIR, sanitizeAppFolderName(appName));
}

export function appSrcPath(workspaceRoot: string, appName: string): string {
  return join(appFolderPath(workspaceRoot, appName), SRC_DIR);
}

export function appScriptPath(workspaceRoot: string, appName: string): string {
  return join(workspaceRoot, SCRIPT_DIR, `${sanitizeAppFolderName(appName)}.app.qvs`);
}

export function otherPrivatePath(workspaceRoot: string, appName: string): string {
  return join(appFolderPath(workspaceRoot, appName), OTHER_PRIVATE_DIR);
}

export function cliPrivatePath(workspaceRoot: string, appName: string): string {
  return join(appFolderPath(workspaceRoot, appName), CLI_PRIVATE_DIR);
}

export function automationFilePath(workspaceRoot: string, automationName: string): string {
  return join(workspaceRoot, AUTOMATIONS_DIR, `${sanitizeFileName(automationName)}.json`);
}

export function dataProductFolderPath(workspaceRoot: string, productName: string): string {
  return join(workspaceRoot, DATA_PRODUCTS_DIR, sanitizeFileName(productName));
}

export function semanticLayerFolderPath(workspaceRoot: string, productName: string): string {
  return join(workspaceRoot, SEMANTIC_LAYERS_DIR, sanitizeFileName(productName));
}

export function semanticLayerScriptPath(workspaceRoot: string, productName: string): string {
  return join(
    workspaceRoot,
    SCRIPT_DIR,
    `${sanitizeFileName(productName)} Semantic Layer.app.qvs`,
  );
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
