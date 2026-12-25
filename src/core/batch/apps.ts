import { join } from "node:path";
import { listApps } from "../catalog";
import { DirtyGitError } from "../errors";
import { discoverDownloadedApps, resolveDownloadPaths } from "../layout/manifest";
import type {
  BatchItemResult,
  BatchSummary,
  CliExecutor,
  DownloadedApp,
  QlikApp,
  QlikUser,
  UnbuildCleanupOptions,
} from "../types";
import { cleanUnbuild, fetchCurrentUser } from "../unbuild/pipeline";
import type { GitRunner } from "../unbuild/gitCheck";

export interface AppBatchOptions {
  workspaceRoot: string;
  requireCleanGit: boolean;
  cleanup?: UnbuildCleanupOptions;
  git?: GitRunner;
  onProgress?: (appName: string, index: number, total: number) => void;
}

export async function downloadAppsInSpace(
  cli: CliExecutor,
  spaceId: string,
  options: AppBatchOptions,
): Promise<BatchSummary> {
  const apps = await listApps(cli, spaceId);
  return downloadAppBatch(cli, apps, options);
}

export async function updateAllDownloadedApps(
  cli: CliExecutor,
  options: AppBatchOptions,
): Promise<BatchSummary> {
  const discovered = await discoverDownloadedApps(options.workspaceRoot);
  const apps: QlikApp[] = [];
  const missingId: BatchItemResult[] = [];
  for (const item of discovered) {
    if (!item.appId) {
      missingId.push({
        name: item.appName,
        status: "failed",
        reason: "No app id in the local manifest or resource-map.json",
      });
      continue;
    }
    apps.push({
      id: item.appId,
      name: item.appName,
      spaceId: item.spaceId,
    });
  }
  const summary = await downloadAppBatch(cli, apps, options);
  summary.failed.push(...missingId);
  return summary;
}

export async function downloadAppBatch(
  cli: CliExecutor,
  apps: QlikApp[],
  options: AppBatchOptions,
): Promise<BatchSummary> {
  const summary: BatchSummary = { succeeded: [], skipped: [], failed: [] };
  const user = await fetchCurrentUser(cli);

  for (const [index, app] of apps.entries()) {
    options.onProgress?.(app.name, index, apps.length);
    const result = await downloadOneApp(cli, app, options, user);
    summary[result.status].push(result);
  }
  return summary;
}

async function downloadOneApp(
  cli: CliExecutor,
  app: QlikApp,
  options: AppBatchOptions,
  user: QlikUser | undefined,
): Promise<BatchItemResult> {
  try {
    const paths = await resolveDownloadPaths(options.workspaceRoot, {
      appId: app.id,
      appName: app.name,
    });
    await cleanUnbuild(
      cli,
      {
        appId: app.id,
        appName: app.name,
        spaceId: app.spaceId,
        workspaceRoot: options.workspaceRoot,
        directory: paths.srcDir,
        scriptPath: paths.scriptPath,
        requireCleanGit: options.requireCleanGit,
        cleanup: options.cleanup,
        user,
      },
      options.git,
    );
    return { name: app.name, id: app.id, status: "succeeded" };
  } catch (error) {
    if (error instanceof DirtyGitError) {
      return {
        name: app.name,
        id: app.id,
        status: "skipped",
        reason: "Uncommitted git changes",
      };
    }
    return {
      name: app.name,
      id: app.id,
      status: "failed",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export function formatBatchSummary(title: string, summary: BatchSummary): string {
  const lines = [
    `${title}: ${summary.succeeded.length} succeeded, ${summary.skipped.length} skipped, ${summary.failed.length} failed`,
  ];
  for (const item of summary.skipped) {
    lines.push(`skipped ${item.name}: ${item.reason ?? "skipped"}`);
  }
  for (const item of summary.failed) {
    lines.push(`failed ${item.name}: ${item.reason ?? "failed"}`);
  }
  return lines.join("\n");
}

export function downloadedAppDirectory(workspaceRoot: string, app: DownloadedApp): string {
  return join(workspaceRoot, app.srcPath);
}
