import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { asArray, asRecord, readBoolean, readString } from "../parsers/json";
import type { DownloadedApp, ForgeManifestDefaults } from "../types";
import {
  APPS_DIR,
  SRC_DIR,
  appScriptPath,
  appSrcPath,
  manifestPath,
  relativeWorkspacePath,
  sanitizeAppFolderName,
} from "./paths";
import { downloadedAppsFromResourceMap, readResourceMap } from "./resourceMap";

const DEFAULT_MANIFEST_DEFAULTS: ForgeManifestDefaults = {
  autoPublish: false,
  deployScript: true,
};

/** Folder tenant. The URL is authoritative. The context name is a local hint. Never a key. */
export interface ManifestTenant {
  url: string;
  context: string;
}

export interface ForgeManifest {
  version: 1;
  defaults: ForgeManifestDefaults;
  tenant?: ManifestTenant;
  apps: DownloadedApp[];
}

function emptyForgeManifest(): ForgeManifest {
  return { version: 1, defaults: { ...DEFAULT_MANIFEST_DEFAULTS }, apps: [] };
}

export async function readForgeManifest(workspaceRoot: string): Promise<ForgeManifest> {
  try {
    const raw = await readFile(manifestPath(workspaceRoot), "utf8");
    const record = asRecord(JSON.parse(raw) as unknown);
    const defaultsRecord = asRecord(record?.defaults);
    const apps = asArray(record?.apps)
      .map((entry) => downloadedAppFromUnknown(entry))
      .filter((item): item is DownloadedApp => Boolean(item));
    const tenant = tenantFromUnknown(record?.tenant);
    return {
      version: 1,
      defaults: {
        autoPublish: readBoolean(defaultsRecord, ["autoPublish"]) ?? false,
        deployScript: readBoolean(defaultsRecord, ["deployScript"]) ?? true,
      },
      ...(tenant ? { tenant } : {}),
      apps,
    };
  } catch {
    return emptyForgeManifest();
  }
}

let lastUpdate: Promise<unknown> = Promise.resolve();

/** One update at a time: each one reads the file, and would otherwise drop the others' changes. */
export function upsertDownloadedApp(
  workspaceRoot: string,
  app: DownloadedApp,
): Promise<ForgeManifest> {
  const update = lastUpdate.then(() => updateManifest(workspaceRoot, app));
  lastUpdate = update.catch(() => undefined);
  return update;
}

async function updateManifest(workspaceRoot: string, app: DownloadedApp): Promise<ForgeManifest> {
  const manifest = await readForgeManifest(workspaceRoot);
  const existing = manifest.apps.find((entry) => entry.appId === app.appId);
  const updated = preservePublishSettings(existing, app);
  // An app keeps its place, so that a new download of apps with the same name does not reorder them.
  const nextApps = existing
    ? manifest.apps.map((entry) => (entry === existing ? updated : entry))
    : [...manifest.apps, updated];
  nextApps.sort((left, right) => left.appName.localeCompare(right.appName));
  const next: ForgeManifest = {
    version: 1,
    defaults: manifest.defaults ?? { ...DEFAULT_MANIFEST_DEFAULTS },
    ...(manifest.tenant ? { tenant: manifest.tenant } : {}),
    apps: nextApps,
  };
  await writeForgeManifest(workspaceRoot, next);
  return next;
}

export async function writeForgeManifest(
  workspaceRoot: string,
  manifest: ForgeManifest,
): Promise<void> {
  const filePath = manifestPath(workspaceRoot);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(manifest, MANIFEST_KEYS, 2)}\n`, "utf8");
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
  return resolveAppPaths(workspaceRoot, app, await discoverDownloadedApps(workspaceRoot));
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
    tenant: incoming.tenant ?? existing.tenant,
    autoPublish: existing.autoPublish ?? incoming.autoPublish,
    deployScript: existing.deployScript ?? incoming.deployScript,
    publishedAppId: existing.publishedAppId || incoming.publishedAppId,
    targetSpaceId: existing.targetSpaceId || incoming.targetSpaceId,
    sandboxAppId: incoming.sandboxAppId || existing.sandboxAppId,
    sandboxAppName: incoming.sandboxAppName || existing.sandboxAppName,
  };
}

/** The manifest wins over resource-map.json, apart from the sandbox. */
function mergeDownloadedApp(existing: DownloadedApp | undefined, incoming: DownloadedApp): DownloadedApp {
  return {
    ...incoming,
    ...Object.fromEntries(Object.entries(existing ?? {}).filter(([, value]) => value !== undefined && value !== "")),
    sandboxAppId: incoming.sandboxAppId || existing?.sandboxAppId,
    sandboxAppName: incoming.sandboxAppName || existing?.sandboxAppName,
  };
}

function tenantFromUnknown(value: unknown): ManifestTenant | undefined {
  const record = asRecord(value);
  const url = readString(record, ["url"]);
  if (!url) {
    return undefined;
  }
  return { url, context: readString(record, ["context"]) ?? "" };
}

function downloadedAppFromUnknown(entry: unknown): DownloadedApp | undefined {
  const record = asRecord(entry);
  const text = (key: keyof DownloadedApp): string | undefined => readString(record, [key]);
  const appId = text("appId");
  const appName = text("appName");
  const srcPath = text("srcPath");
  const scriptPath = text("scriptPath");
  if (!appId || !appName || !srcPath || !scriptPath) {
    return undefined;
  }
  return {
    appId,
    appName,
    srcPath,
    scriptPath,
    spaceId: text("spaceId"),
    tenant: text("tenant"),
    autoPublish: readBoolean(record, ["autoPublish"]),
    deployScript: readBoolean(record, ["deployScript"]),
    publishedAppId: text("publishedAppId"),
    targetSpaceId: text("targetSpaceId"),
    sandboxAppId: text("sandboxAppId"),
    sandboxAppName: text("sandboxAppName"),
  };
}

/** Everything that is written, in this order at each level, so that the file only changes when a value does. */
const MANIFEST_KEYS = [
  "version",
  "defaults",
  "tenant",
  "url",
  "context",
  "apps",
  "appId",
  "appName",
  "srcPath",
  "scriptPath",
  "spaceId",
  "tenant",
  "autoPublish",
  "deployScript",
  "publishedAppId",
  "targetSpaceId",
  "sandboxAppId",
  "sandboxAppName",
];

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
