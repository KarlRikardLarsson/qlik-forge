import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { APPS_DIR, FORBIDDEN_SRC_FILES, SRC_DIR, toPosixPath } from "../layout/paths";
import { readForgeManifest } from "../layout/manifest";
import { downloadedAppsFromResourceMap, readResourceMap } from "../layout/resourceMap";

const BUILD_FILE_PATTERNS = [
  /^apps\/([^/]+)\/src\/measures\.json$/,
  /^apps\/([^/]+)\/src\/dimensions\.json$/,
  /^apps\/([^/]+)\/src\/objects\/[^/]+\.json$/,
];

export interface ChangedAppBuild {
  appName: string;
  measures: boolean;
  dimensions: boolean;
  objects: boolean;
}

export async function findForbiddenAppSrcFiles(workspaceRoot: string): Promise<string[]> {
  const matches: string[] = [];
  for (const srcDir of await listAppSrcDirectories(workspaceRoot)) {
    for (const filePath of await listFilesRecursive(srcDir)) {
      const base = filePath.split(/[/\\]/).pop()?.toLowerCase() ?? "";
      if ((FORBIDDEN_SRC_FILES as readonly string[]).includes(base)) {
        matches.push(toPosixPath(relative(workspaceRoot, filePath)));
      }
    }
  }
  return matches.sort();
}

export async function validateAppSrcJson(workspaceRoot: string): Promise<string[]> {
  const invalid: string[] = [];
  for (const srcDir of await listAppSrcDirectories(workspaceRoot)) {
    for (const filePath of await listFilesRecursive(srcDir)) {
      if (!filePath.toLowerCase().endsWith(".json")) {
        continue;
      }
      try {
        JSON.parse(await readFile(filePath, "utf8"));
      } catch {
        invalid.push(toPosixPath(relative(workspaceRoot, filePath)));
      }
    }
  }
  return invalid.sort();
}

export function changedAppBuildsFromDiff(paths: string[]): ChangedAppBuild[] {
  const byName = new Map<string, ChangedAppBuild>();
  for (const raw of paths) {
    const path = toPosixPath(raw).replace(/^\.\//, "");
    for (const pattern of BUILD_FILE_PATTERNS) {
      const match = path.match(pattern);
      const appName = match?.[1];
      if (!appName) {
        continue;
      }
      const current = byName.get(appName) ?? {
        appName,
        measures: false,
        dimensions: false,
        objects: false,
      };
      if (path.endsWith("/measures.json")) {
        current.measures = true;
      } else if (path.endsWith("/dimensions.json")) {
        current.dimensions = true;
      } else {
        current.objects = true;
      }
      byName.set(appName, current);
    }
  }
  return [...byName.values()].sort((left, right) => left.appName.localeCompare(right.appName));
}

export async function resolveAppId(
  workspaceRoot: string,
  appName: string,
): Promise<string | undefined> {
  const manifest = await readForgeManifest(workspaceRoot);
  const fromManifest = manifest.apps.find((app) => app.appName === appName)?.appId;
  if (fromManifest) {
    return fromManifest;
  }

  const resourceMap = await readResourceMap(workspaceRoot);
  if (!resourceMap) {
    return undefined;
  }
  return downloadedAppsFromResourceMap(workspaceRoot, resourceMap).find(
    (app) => app.appName === appName,
  )?.appId;
}

async function listAppSrcDirectories(workspaceRoot: string): Promise<string[]> {
  try {
    const entries = await readdir(join(workspaceRoot, APPS_DIR), { withFileTypes: true });
    const directories: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const srcDir = join(workspaceRoot, APPS_DIR, entry.name, SRC_DIR);
      if (await isDirectory(srcDir)) {
        directories.push(srcDir);
      }
    }
    return directories;
  } catch {
    return [];
  }
}

async function listFilesRecursive(directory: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(path)));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
