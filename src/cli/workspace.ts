import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { appGetArgs } from "../core/cli/commands";
import { combinedOutput } from "../core/cli/runner";
import { CliCommandError } from "../core/errors";
import { discoverDownloadedApps } from "../core/layout/manifest";
import { appSrcPath } from "../core/layout/paths";
import { parseApp } from "../core/parsers/apps";
import type { CliExecutor, DownloadedApp, QlikApp } from "../core/types";

export async function resolveWorkspaceRoot(cwd?: string): Promise<string> {
  return resolve(cwd ?? process.cwd());
}

export async function resolveAppForUnbuild(cli: CliExecutor, appId: string): Promise<QlikApp> {
  const result = await cli.run(appGetArgs(appId), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app get", combinedOutput(result) || `exit ${result.exitCode}`);
  }
  const parsed = parseApp(result.stdout || result.stderr);
  if (parsed) {
    return { ...parsed, id: parsed.id || appId };
  }
  return { id: appId, name: appId };
}

export async function resolveDownloadedApp(
  workspaceRoot: string,
  appId: string,
): Promise<DownloadedApp | undefined> {
  const apps = await discoverDownloadedApps(workspaceRoot);
  return apps.find((app) => app.appId === appId);
}

export async function resolveBuildDirectory(
  workspaceRoot: string,
  appId: string,
  filePaths: string[],
): Promise<string> {
  const downloaded = await resolveDownloadedApp(workspaceRoot, appId);
  if (downloaded) {
    return join(workspaceRoot, downloaded.srcPath);
  }

  for (const filePath of filePaths) {
    const absolute = resolve(workspaceRoot, filePath);
    const srcDir = findSrcDirectory(absolute);
    if (srcDir) {
      return srcDir;
    }
  }

  return appSrcPath(workspaceRoot, appId);
}

export async function resolveInspectDirectory(workspaceRoot: string, appDir: string): Promise<string> {
  const absolute = resolve(workspaceRoot, appDir);
  const nestedSrc = join(absolute, "src");
  if (await isDirectory(nestedSrc)) {
    return nestedSrc;
  }
  return absolute;
}

function findSrcDirectory(filePath: string): string | undefined {
  const parts = filePath.replace(/\\/g, "/").split("/");
  const srcIndex = parts.lastIndexOf("src");
  if (srcIndex < 0) {
    return undefined;
  }
  return parts.slice(0, srcIndex + 1).join("/");
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
