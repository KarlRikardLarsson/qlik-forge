import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { compareNames, sortByName } from "../sort";
import { discoverDownloadedApps } from "./manifest";
import { AUTOMATIONS_DIR, CLI_PRIVATE_DIR, DATA_PRODUCTS_DIR, OTHER_PRIVATE_DIR, VARIABLES_FILE } from "./paths";

const PRIVATE_SHEET_LABELS: Record<string, string> = {
  [OTHER_PRIVATE_DIR]: "Other users' private sheets",
  [CLI_PRIVATE_DIR]: "OAuth client's private sheets",
};

export interface LocalEntry {
  name: string;
  /** Shown instead of the file name. */
  label?: string;
  path: string;
  isDirectory: boolean;
}

export interface LocalApp {
  /** Empty when the folder is not linked to a cloud app. */
  id: string;
  name: string;
  spaceId?: string;
  /** Undefined when only the load script is in the workspace. */
  srcDir?: string;
  scriptPath?: string;
}

export interface LocalFiles {
  apps: LocalApp[];
  automations: LocalEntry[];
  dataProducts: LocalEntry[];
}

/** Everything Qlik Forge has downloaded to a workspace. Needs no connection to Qlik Cloud. */
export async function listLocalFiles(root: string): Promise<LocalFiles> {
  const apps: LocalApp[] = [];
  for (const app of await discoverDownloadedApps(root)) {
    const srcDir = join(root, app.srcPath);
    const scriptPath = join(root, app.scriptPath);
    const local: LocalApp = {
      id: app.appId,
      name: app.appName,
      spaceId: app.spaceId,
      srcDir: (await kindOf(srcDir)) === "directory" ? srcDir : undefined,
      scriptPath: (await kindOf(scriptPath)) === "file" ? scriptPath : undefined,
    };
    if (local.srcDir || local.scriptPath) {
      apps.push(local);
    }
  }
  return {
    apps: sortByName(apps),
    automations: await listEntries(join(root, AUTOMATIONS_DIR)),
    dataProducts: await listEntries(join(root, DATA_PRODUCTS_DIR)),
  };
}

/** The load script, the variables, the unbuilt source, and any private sheets kept beside it. */
export async function listLocalAppFiles(app: LocalApp): Promise<LocalEntry[]> {
  const entries: LocalEntry[] = [];
  if (app.scriptPath) {
    entries.push({ name: basename(app.scriptPath), path: app.scriptPath, isDirectory: false });
  }
  if (app.srcDir) {
    const variables = join(app.srcDir, VARIABLES_FILE);
    if ((await kindOf(variables)) === "file") {
      entries.push({ name: basename(variables), path: variables, isDirectory: false });
    }
    entries.push(...(await listEntries(app.srcDir)));
    for (const [name, label] of Object.entries(PRIVATE_SHEET_LABELS)) {
      const path = join(dirname(app.srcDir), name);
      if ((await listEntries(path)).length > 0) {
        entries.push({ name, label, path, isDirectory: true });
      }
    }
  }
  return entries;
}

/** Folders first, then files, by name. A missing folder is empty. */
export async function listEntries(directory: string): Promise<LocalEntry[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => !entry.name.startsWith("."))
    .map((entry) => ({
      name: entry.name,
      path: join(directory, entry.name),
      isDirectory: entry.isDirectory(),
    }))
    .sort(
      (left, right) =>
        Number(right.isDirectory) - Number(left.isDirectory) || compareNames(left.name, right.name),
    );
}

async function kindOf(path: string): Promise<"directory" | "file" | undefined> {
  const info = await stat(path).catch(() => undefined);
  if (!info) {
    return undefined;
  }
  return info.isDirectory() ? "directory" : "file";
}
