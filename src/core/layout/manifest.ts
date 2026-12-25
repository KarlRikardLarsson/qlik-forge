import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { asArray, asRecord, readBoolean, readString } from "../parsers/json";
import type { DownloadedApp, ForgeManifestDefaults } from "../types";
import {
  APPS_DIR,
  MANIFEST_RELATIVE_PATH,
  SRC_DIR,
  appScriptPath,
  appSrcPath,
  relativeWorkspacePath,
  sanitizeAppFolderName,
} from "./paths";
import { downloadedAppsFromResourceMap, readResourceMap } from "./resourceMap";

export const DEFAULT_MANIFEST_DEFAULTS: ForgeManifestDefaults = {
  autoPublish: false,
};

export interface ForgeManifest {
  version: 1;
  defaults: ForgeManifestDefaults;
  apps: DownloadedApp[];
}

export function emptyForgeManifest(): ForgeManifest {
  return { version: 1, defaults: { ...DEFAULT_MANIFEST_DEFAULTS }, apps: [] };
}

export async function readForgeManifest(workspaceRoot: string): Promise<ForgeManifest> {
  try {
    const raw = await readFile(join(workspaceRoot, MANIFEST_RELATIVE_PATH), "utf8");
    const record = asRecord(JSON.parse(raw) as unknown);
    const defaultsRecord = asRecord(record?.defaults);
    const apps = asArray(record?.apps)
      .map((entry) => downloadedAppFromUnknown(entry))
      .filter((item): item is DownloadedApp => Boolean(item));
    return {
      version: 1,
      defaults: {
        autoPublish: readBoolean(defaultsRecord, ["autoPublish"]) ?? false,
        deployScript: readBoolean(defaultsRecord, ["deployScript"]),
      },
      apps,
    };
  } catch {
    return emptyForgeManifest();
  }
}

/** Off unless the app has "saveVariables": true. */
export async function savesVariables(workspaceRoot: string, appId: string): Promise<boolean> {
  const { apps } = await readForgeManifest(workspaceRoot);
  return apps.find((app) => app.appId === appId)?.saveVariables === true;
}

export async function upsertDownloadedApp(
  workspaceRoot: string,
  app: DownloadedApp,
): Promise<ForgeManifest> {
  const manifest = await readForgeManifest(workspaceRoot);
  const existing = manifest.apps.find((entry) => entry.appId === app.appId);
  const nextApps = manifest.apps.filter((entry) => entry.appId !== app.appId);
  nextApps.push(preservePublishSettings(existing, app));
  nextApps.sort((left, right) => left.appName.localeCompare(right.appName));
  const next: ForgeManifest = {
    version: 1,
    defaults: manifest.defaults ?? { ...DEFAULT_MANIFEST_DEFAULTS },
    apps: nextApps,
  };
  await writeForgeManifest(workspaceRoot, next);
  return next;
}

export async function writeForgeManifest(
  workspaceRoot: string,
  manifest: ForgeManifest,
): Promise<void> {
  const filePath = join(workspaceRoot, MANIFEST_RELATIVE_PATH);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(serializeManifest(manifest), null, 2)}\n`, "utf8");
}

export async function discoverDownloadedApps(workspaceRoot: string): Promise<DownloadedApp[]> {
  const byKey = new Map<string, DownloadedApp>();

  const manifest = await readForgeManifest(workspaceRoot);
  for (const app of manifest.apps) {
    byKey.set(app.appId || app.appName, app);
  }

  const resourceMap = await readResourceMap(workspaceRoot);
  if (resourceMap) {
    for (const app of downloadedAppsFromResourceMap(workspaceRoot, resourceMap)) {
      const paths = resolveAppPaths(workspaceRoot, app, [...byKey.values()]);
      byKey.set(
        app.appId,
        mergeDownloadedApp(byKey.get(app.appId), {
          ...app,
          srcPath: relativeWorkspacePath(workspaceRoot, paths.srcDir),
        }),
      );
    }
  }

  for (const folderName of await listAppFolders(workspaceRoot)) {
    const srcPath = join(workspaceRoot, APPS_DIR, folderName, SRC_DIR);
    if (!(await isDirectory(srcPath))) {
      continue;
    }
    const relativeSrc = relativeWorkspacePath(workspaceRoot, srcPath);
    if ([...byKey.values()].some((item) => samePath(item.srcPath, relativeSrc))) {
      continue;
    }
    byKey.set(`folder:${folderName}`, {
      appId: "",
      appName: folderName,
      srcPath: relativeSrc,
      scriptPath: relativeWorkspacePath(workspaceRoot, appScriptPath(workspaceRoot, folderName)),
    });
  }

  return [...byKey.values()].sort((left, right) => left.appName.localeCompare(right.appName));
}

export interface AppPaths {
  srcDir: string;
  scriptPath: string;
}

/**
 * Local paths for an app. A downloaded app keeps its recorded paths. A new app
 * whose folder already belongs to another app id gets the id in its folder name.
 */
export function resolveAppPaths(
  workspaceRoot: string,
  app: { appId: string; appName: string },
  known: DownloadedApp[],
): AppPaths {
  const recorded = known.find((entry) => entry.appId === app.appId);
  if (recorded) {
    return {
      srcDir: join(workspaceRoot, recorded.srcPath),
      scriptPath: join(workspaceRoot, recorded.scriptPath),
    };
  }
  const candidates = [app.appName, appNameWithId(app.appName, app.appId.slice(0, 8))];
  for (const name of candidates) {
    const paths = {
      srcDir: appSrcPath(workspaceRoot, name),
      scriptPath: appScriptPath(workspaceRoot, name),
    };
    const srcPath = relativeWorkspacePath(workspaceRoot, paths.srcDir);
    const scriptPath = relativeWorkspacePath(workspaceRoot, paths.scriptPath);
    const taken = known.some(
      (entry) =>
        entry.appId &&
        (samePath(entry.srcPath, srcPath) || samePath(entry.scriptPath, scriptPath)),
    );
    if (!taken) {
      return paths;
    }
  }
  const fullName = appNameWithId(app.appName, app.appId);
  return {
    srcDir: appSrcPath(workspaceRoot, fullName),
    scriptPath: appScriptPath(workspaceRoot, fullName),
  };
}

export async function resolveDownloadPaths(
  workspaceRoot: string,
  app: { appId: string; appName: string },
): Promise<AppPaths> {
  return resolveAppPaths(workspaceRoot, app, (await readForgeManifest(workspaceRoot)).apps);
}

function appNameWithId(appName: string, id: string): string {
  return `${sanitizeAppFolderName(appName).slice(0, 80)} (${id})`;
}

/** Windows and macOS folders ignore case and Unicode form, so compare the same way. */
function samePath(left: string, right: string): boolean {
  return left.normalize("NFC").toLowerCase() === right.normalize("NFC").toLowerCase();
}

function preservePublishSettings(
  existing: DownloadedApp | undefined,
  incoming: DownloadedApp,
): DownloadedApp {
  if (!existing) {
    return incoming;
  }
  return {
    ...incoming,
    autoPublish: existing.autoPublish ?? incoming.autoPublish,
    deployScript: existing.deployScript ?? incoming.deployScript,
    saveVariables: existing.saveVariables ?? incoming.saveVariables,
    publishedAppId: existing.publishedAppId || incoming.publishedAppId,
    targetSpaceId: existing.targetSpaceId || incoming.targetSpaceId,
    sandboxAppId: incoming.sandboxAppId || existing.sandboxAppId,
    sandboxAppName: incoming.sandboxAppName || existing.sandboxAppName,
  };
}

function mergeDownloadedApp(
  existing: DownloadedApp | undefined,
  incoming: DownloadedApp,
): DownloadedApp {
  if (!existing) {
    return incoming;
  }
  return {
    appId: existing.appId || incoming.appId,
    appName: existing.appName || incoming.appName,
    spaceId: existing.spaceId || incoming.spaceId,
    srcPath: existing.srcPath || incoming.srcPath,
    scriptPath: existing.scriptPath || incoming.scriptPath,
    autoPublish: existing.autoPublish ?? incoming.autoPublish,
    deployScript: existing.deployScript ?? incoming.deployScript,
    saveVariables: existing.saveVariables ?? incoming.saveVariables,
    publishedAppId: existing.publishedAppId || incoming.publishedAppId,
    targetSpaceId: existing.targetSpaceId || incoming.targetSpaceId,
    sandboxAppId: incoming.sandboxAppId || existing.sandboxAppId,
    sandboxAppName: incoming.sandboxAppName || existing.sandboxAppName,
  };
}

function downloadedAppFromUnknown(entry: unknown): DownloadedApp | undefined {
  const record = asRecord(entry);
  const appId = readString(record, ["appId"]);
  const appName = readString(record, ["appName"]);
  const srcPath = readString(record, ["srcPath"]);
  const scriptPath = readString(record, ["scriptPath"]);
  if (!appId || !appName || !srcPath || !scriptPath) {
    return undefined;
  }
  const app: DownloadedApp = {
    appId,
    appName,
    spaceId: readString(record, ["spaceId"]),
    srcPath,
    scriptPath,
  };
  const autoPublish = readBoolean(record, ["autoPublish"]);
  if (autoPublish !== undefined) {
    app.autoPublish = autoPublish;
  }
  const deployScript = readBoolean(record, ["deployScript"]);
  if (deployScript !== undefined) {
    app.deployScript = deployScript;
  }
  const saveVariables = readBoolean(record, ["saveVariables"]);
  if (saveVariables !== undefined) {
    app.saveVariables = saveVariables;
  }
  const publishedAppId = readString(record, ["publishedAppId"]);
  if (publishedAppId) {
    app.publishedAppId = publishedAppId;
  }
  const targetSpaceId = readString(record, ["targetSpaceId"]);
  if (targetSpaceId) {
    app.targetSpaceId = targetSpaceId;
  }
  const sandboxAppId = readString(record, ["sandboxAppId"]);
  if (sandboxAppId) {
    app.sandboxAppId = sandboxAppId;
  }
  const sandboxAppName = readString(record, ["sandboxAppName"]);
  if (sandboxAppName) {
    app.sandboxAppName = sandboxAppName;
  }
  return app;
}

function serializeManifest(manifest: ForgeManifest): Record<string, unknown> {
  return {
    version: 1,
    defaults: {
      autoPublish: manifest.defaults?.autoPublish ?? false,
      deployScript: manifest.defaults?.deployScript,
    },
    apps: manifest.apps.map((app) => serializeApp(app)),
  };
}

function serializeApp(app: DownloadedApp): Record<string, unknown> {
  const serialized: Record<string, unknown> = {
    appId: app.appId,
    appName: app.appName,
    srcPath: app.srcPath,
    scriptPath: app.scriptPath,
  };
  if (app.spaceId) {
    serialized.spaceId = app.spaceId;
  }
  if (app.autoPublish !== undefined) {
    serialized.autoPublish = app.autoPublish;
  }
  if (app.deployScript !== undefined) {
    serialized.deployScript = app.deployScript;
  }
  if (app.saveVariables !== undefined) {
    serialized.saveVariables = app.saveVariables;
  }
  if (app.publishedAppId) {
    serialized.publishedAppId = app.publishedAppId;
  }
  if (app.targetSpaceId) {
    serialized.targetSpaceId = app.targetSpaceId;
  }
  if (app.sandboxAppId) {
    serialized.sandboxAppId = app.sandboxAppId;
  }
  if (app.sandboxAppName) {
    serialized.sandboxAppName = app.sandboxAppName;
  }
  return serialized;
}

export async function updateSandboxApp(
  workspaceRoot: string,
  app: Pick<DownloadedApp, "appId" | "appName" | "srcPath" | "scriptPath">,
  sandbox: { sandboxAppId: string; sandboxAppName: string },
): Promise<DownloadedApp> {
  const manifest = await readForgeManifest(workspaceRoot);
  const existing = manifest.apps.find((entry) => entry.appId === app.appId);
  const next: DownloadedApp = {
    ...(existing ?? {
      appId: app.appId,
      appName: app.appName,
      srcPath: app.srcPath,
      scriptPath: app.scriptPath,
    }),
    sandboxAppId: sandbox.sandboxAppId,
    sandboxAppName: sandbox.sandboxAppName,
  };
  await upsertDownloadedApp(workspaceRoot, next);
  return next;
}

async function listAppFolders(workspaceRoot: string): Promise<string[]> {
  try {
    const entries = await readdir(join(workspaceRoot, APPS_DIR), { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
