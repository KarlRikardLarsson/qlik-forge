import { listApps } from "../catalog";
import { DirtyGitError, errorMessage } from "../errors";
import { discoverDownloadedApps, resolveAppPaths, type AppPaths } from "../layout/manifest";
import { relativeWorkspacePath } from "../layout/paths";
import { mapParallel } from "../parallel";
import { describePublishedCopies, recordPublishedCopies } from "../publishedCopies";
import type {
  BatchItemResult,
  BatchSummary,
  CliExecutor,
  QlikApp,
} from "../types";
import { cleanUnbuild } from "../unbuild/pipeline";
import { describeLeftOut } from "../unbuild/privateSheets";
import type { GitRunner } from "../unbuild/gitCheck";

/** Qlik Cloud limits how many sessions one user can have open, so this stays low. */
const PARALLEL_DOWNLOADS = 3;

export interface AppBatchOptions {
  workspaceRoot: string;
  requireCleanGit: boolean;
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
  const targets = await planDownloads(options.workspaceRoot, apps);

  const results = await mapParallel(targets, PARALLEL_DOWNLOADS, ({ app, paths }, index) => {
    options.onProgress?.(app.name, index, apps.length);
    return downloadOneApp(cli, app, paths, options);
  });
  for (const [index, first] of results.entries()) {
    let result = first;
    if (first.status === "failed") {
      // Qlik Cloud can refuse a download only because others were running.
      const { app, paths } = targets[index]!;
      const again = await downloadOneApp(cli, app, paths, options);
      // The first try can leave files behind that make the folder look edited.
      result = again.status === "skipped" ? first : again;
    }
    summary[result.status].push(result);
  }
  // A skipped app keeps its files, but where it is published can still be filled in.
  summary.publishedCopies = await recordPublishedCopies(
    cli,
    options.workspaceRoot,
    [...summary.succeeded, ...summary.skipped].flatMap(({ id }) => id ?? []),
  );
  return summary;
}

/** Chooses every folder before the first download, so apps with the same name never share one. */
async function planDownloads(
  root: string,
  apps: QlikApp[],
): Promise<Array<{ app: QlikApp; paths: AppPaths }>> {
  const known = await discoverDownloadedApps(root);
  return apps.map((app) => {
    const target = { appId: app.id, appName: app.name };
    const paths = resolveAppPaths(root, target, known);
    known.push({
      ...target,
      srcPath: relativeWorkspacePath(root, paths.srcDir),
      scriptPath: relativeWorkspacePath(root, paths.scriptPath),
    });
    return { app, paths };
  });
}

async function downloadOneApp(
  cli: CliExecutor,
  app: QlikApp,
  paths: AppPaths,
  options: AppBatchOptions,
): Promise<BatchItemResult> {
  try {
    const { leftOutSheets } = await cleanUnbuild(
      cli,
      {
        appId: app.id,
        appName: app.name,
        spaceId: app.spaceId,
        workspaceRoot: options.workspaceRoot,
        directory: paths.srcDir,
        scriptPath: paths.scriptPath,
        requireCleanGit: options.requireCleanGit,
      },
      options.git,
    );
    return { name: app.name, id: app.id, status: "succeeded", ...(leftOutSheets.length > 0 ? { leftOutSheets } : {}) };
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
      reason: errorMessage(error),
    };
  }
}

export function formatBatchSummary(title: string, summary: BatchSummary): string {
  const lines = [
    `${title}: ${summary.succeeded.length} succeeded, ${summary.skipped.length} skipped, ${summary.failed.length} failed`,
  ];
  for (const { name, leftOutSheets = [] } of summary.succeeded) {
    if (leftOutSheets.length > 0) {
      lines.push(`${name}: ${describeLeftOut(leftOutSheets)}`);
    }
  }
  for (const item of summary.skipped) {
    lines.push(`skipped ${item.name}: ${item.reason ?? "skipped"}`);
  }
  for (const item of summary.failed) {
    lines.push(`failed ${item.name}: ${item.reason ?? "failed"}`);
  }
  if (summary.publishedCopies) {
    lines.push(...describePublishedCopies(summary.publishedCopies));
  }
  return lines.join("\n");
}
