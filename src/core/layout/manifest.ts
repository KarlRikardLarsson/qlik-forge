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

export function resolveAutoPublish(
  app: Pick<DownloadedApp, "autoPublish"> | undefined,
  defaults: ForgeManifestDefaults | undefined,
): boolean {
  return app?.autoPublish ?? defaults?.autoPublish ?? false;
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
      },
      apps,
    };
  } catch {
    return emptyForgeManifest();
  }
}

export async function upsertDownloadedApp(
  workspaceRoot: string,
  app: DownloadedApp,
): Promise<ForgeManifest> {
  const manifest = await readForgeManifest(workspaceRoot);
  const existing = manifest.apps.find(
    (entry) => entry.appId === app.appId || entry.appName === app.appName,
  );
  const nextApps = manifest.apps.filter(
    (entry) => entry.appId !== app.appId && entry.appName !== app.appName,
  );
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
      const existing = byKey.get(app.appId) ?? [...byKey.values()].find((item) => item.appName === app.appName);
      byKey.set(app.appId, mergeDownloadedApp(existing, app));
    }
  }

  for (const folderName of await listAppFolders(workspaceRoot)) {
    const srcPath = join(workspaceRoot, APPS_DIR, folderName, SRC_DIR);
    if (!(await isDirectory(srcPath))) {
      continue;
    }
    const existing = [...byKey.values()].find((item) => item.appName === folderName);
    if (existing) {
      continue;
    }
    byKey.set(`folder:${folderName}`, {
      appId: "",
      appName: folderName,
      srcPath: relativeWorkspacePath(workspaceRoot, appSrcPath(workspaceRoot, folderName)),
      scriptPath: relativeWorkspacePath(workspaceRoot, appScriptPath(workspaceRoot, folderName)),
    });
  }

  return [...byKey.values()].sort((left, right) => left.appName.localeCompare(right.appName));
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
  const existing = manifest.apps.find(
    (entry) => entry.appId === app.appId || entry.appName === app.appName,
  );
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
