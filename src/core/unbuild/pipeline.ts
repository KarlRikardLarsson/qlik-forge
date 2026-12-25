import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { appScriptGetArgs, appUnbuildArgs } from "../cli/commands";
import { combinedOutput, runChecked } from "../cli/runner";
import { activeTenantHost } from "../context/mismatch";
import { AccessDeniedError, CliCommandError } from "../errors";
import {
  CLI_PRIVATE_DIR,
  FORBIDDEN_SRC_FILES,
  OTHER_PRIVATE_DIR,
  appScriptPath,
  appSrcPath,
  relativeWorkspacePath,
} from "../layout/paths";
import { upsertDownloadedApp } from "../layout/manifest";
import { writeBaseline } from "../compare/baseline";
import { readSourceItems } from "../compare/items";
import { readResourceMap } from "../layout/resourceMap";
import { isAccessDeniedResult } from "../parsers/access";
import type { CliExecutor } from "../types";
import { cleanupUnbuiltApp, type CleanupReport } from "./cleanup";
import { assertCleanGitPaths, type GitRunner } from "./gitCheck";
import { leaveOutPrivateSheets, readSheetIds, removePrivateFolder, type LeftOutSheet } from "./privateSheets";
import { removeStaleObjects, snapshotObjects } from "./staleObjects";

export interface CleanUnbuildRequest {
  appId: string;
  appName?: string;
  spaceId?: string;
  workspaceRoot?: string;
  directory: string;
  scriptPath?: string;
  requireCleanGit: boolean;
  /** The sheets that are in the person's files already. By default, the ones in the folder. */
  sheetsInFiles?: ReadonlySet<string>;
}

export interface CleanUnbuildResult {
  directory: string;
  scriptPath?: string;
  cleanup: CleanupReport;
  staleObjectsRemoved: string[];
  leftOutSheets: LeftOutSheet[];
}

export async function cleanUnbuild(
  cli: CliExecutor,
  request: CleanUnbuildRequest,
  git?: GitRunner,
): Promise<CleanUnbuildResult> {
  const layout = resolveLayout(request);
  await mkdir(dirname(layout.srcDir), { recursive: true });
  await mkdir(layout.srcDir, { recursive: true });
  if (layout.scriptPath) {
    await mkdir(dirname(layout.scriptPath), { recursive: true });
  }

  // Earlier versions kept private sheets there, and git would still upload them.
  const privateFolders = layout.workspaceRoot
    ? [OTHER_PRIVATE_DIR, CLI_PRIVATE_DIR].map((name) => join(dirname(layout.srcDir), name))
    : [];
  const guardPaths = [layout.srcDir, layout.scriptPath, ...privateFolders].filter((path): path is string => Boolean(path));
  await assertCleanGitPaths(guardPaths, request.requireCleanGit, git);

  const objectsDir = join(layout.srcDir, "objects");
  const snapshot = await snapshotObjects(objectsDir);
  const sheetsInFiles = request.sheetsInFiles ?? (await readSheetIds(objectsDir));

  const result = await cli.run(appUnbuildArgs(request.appId, layout.srcDir), { timeoutMs: 180_000 });

  if (isAccessDeniedResult(result.stdout, result.stderr, result.exitCode)) {
    throw new AccessDeniedError(request.appId, combinedOutput(result));
  }
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app unbuild", combinedOutput(result) || `exit ${result.exitCode}`);
  }

  const staleObjectsRemoved = await removeStaleObjects(objectsDir, snapshot);
  const scriptPath = await writeLoadScript(cli, request.appId, layout);
  await removeForbiddenSrcFiles(layout.srcDir);

  // Everything in a personal app is its owner's, and its sheets are usually not public.
  const isPersonal = !request.spaceId || request.spaceId === "personal";
  const leftOutSheets = isPersonal
    ? []
    : await leaveOutPrivateSheets(cli, request.appId, objectsDir, sheetsInFiles);
  await Promise.all(privateFolders.map(removePrivateFolder));

  const cleanup = await cleanupUnbuiltApp(layout.srcDir);
  await removeForbiddenSrcFiles(layout.srcDir);

  if (layout.workspaceRoot && layout.appName && scriptPath) {
    await readResourceMap(layout.workspaceRoot);
    await upsertDownloadedApp(layout.workspaceRoot, {
      appId: request.appId,
      appName: layout.appName,
      spaceId: request.spaceId,
      tenant: await activeTenantHost(cli),
      srcPath: relativeWorkspacePath(layout.workspaceRoot, layout.srcDir),
      scriptPath: relativeWorkspacePath(layout.workspaceRoot, scriptPath),
    });
    const items = await readSourceItems(layout.srcDir, scriptPath, () => undefined);
    await writeBaseline(
      layout.workspaceRoot,
      request.appId,
      Object.fromEntries([...items].map(([key, item]) => [key, item.hash])),
    );
  }

  return {
    directory: layout.srcDir,
    scriptPath,
    cleanup,
    staleObjectsRemoved,
    leftOutSheets,
  };
}

interface ResolvedLayout {
  workspaceRoot?: string;
  appName?: string;
  srcDir: string;
  scriptPath?: string;
}

function resolveLayout(request: CleanUnbuildRequest): ResolvedLayout {
  if (request.workspaceRoot && request.appName) {
    const srcDir = request.directory || appSrcPath(request.workspaceRoot, request.appName);
    return {
      workspaceRoot: request.workspaceRoot,
      appName: request.appName,
      srcDir,
      scriptPath: request.scriptPath ?? appScriptPath(request.workspaceRoot, request.appName),
    };
  }
  return {
    srcDir: request.directory,
    scriptPath: request.scriptPath,
  };
}

async function writeLoadScript(
  cli: CliExecutor,
  appId: string,
  layout: ResolvedLayout,
): Promise<string | undefined> {
  if (!layout.scriptPath) {
    return undefined;
  }

  const unbuildScript = join(layout.srcDir, "script.qvs");
  let scriptText: string | undefined;
  try {
    scriptText = await readFile(unbuildScript, "utf8");
  } catch {
    scriptText = undefined;
  }

  if (scriptText === undefined) {
    const scriptResult = await runChecked(cli, "qlik app script get", appScriptGetArgs(appId), 60_000);
    scriptText = scriptResult.stdout;
  }

  await mkdir(dirname(layout.scriptPath), { recursive: true });
  await writeFile(layout.scriptPath, scriptText.replace(/\r\n/g, "\n"), "utf8");
  return layout.scriptPath;
}

async function removeForbiddenSrcFiles(srcDir: string): Promise<void> {
  for (const name of FORBIDDEN_SRC_FILES) {
    await rm(join(srcDir, name), { force: true });
  }
}
