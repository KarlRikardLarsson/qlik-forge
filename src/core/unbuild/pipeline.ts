import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { appScriptGetArgs, appUnbuildArgs, userMeArgs } from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import { AccessDeniedError, CliCommandError } from "../errors";
import {
  CLI_PRIVATE_DIR,
  FORBIDDEN_SRC_FILES,
  OTHER_PRIVATE_DIR,
  VARIABLES_FILE,
  appScriptPath,
  appSrcPath,
  relativeWorkspacePath,
} from "../layout/paths";
import { savesVariables, upsertDownloadedApp } from "../layout/manifest";
import { writeBaseline } from "../compare/baseline";
import { readSourceItems } from "../compare/items";
import { readResourceMap } from "../layout/resourceMap";
import { isAccessDeniedResult } from "../parsers/access";
import { parseUserMe } from "../parsers/user";
import type { CliExecutor, QlikUser, UnbuildCleanupOptions } from "../types";
import { cleanupUnbuiltApp, DEFAULT_CLEANUP_OPTIONS, type CleanupReport } from "./cleanup";
import { assertCleanGitPaths, type GitRunner } from "./gitCheck";
import { sortPrivateSheets, type PrivateSheetMove } from "./privateSheets";
import { extractVariables } from "./variables";
import { removeStaleObjects, snapshotObjects } from "./staleObjects";

export interface CleanUnbuildRequest {
  appId: string;
  appName?: string;
  spaceId?: string;
  workspaceRoot?: string;
  directory: string;
  scriptPath?: string;
  requireCleanGit: boolean;
  cleanup?: UnbuildCleanupOptions;
  /** Defaults to the app's saveVariables in the manifest. */
  saveVariables?: boolean;
  user?: QlikUser;
}

export interface CleanUnbuildResult {
  directory: string;
  scriptPath?: string;
  cleanup: CleanupReport;
  staleObjectsRemoved: string[];
  privateSheetMoves: PrivateSheetMove[];
  /** Variables not written to disk because their names look like secrets. */
  secretVariables: string[];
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

  const guardPaths = [
    layout.srcDir,
    layout.scriptPath,
    layout.variablesPath,
    layout.otherPrivateDir,
    layout.cliPrivateDir,
  ].filter((path): path is string => Boolean(path));
  await assertCleanGitPaths(guardPaths, request.requireCleanGit, git);

  const objectsDir = join(layout.srcDir, "objects");
  const snapshot = await snapshotObjects(objectsDir);

  const result = await cli.run(appUnbuildArgs(request.appId, layout.srcDir), {
    timeoutMs: 180_000,
  });

  if (isAccessDeniedResult(result.stdout, result.stderr, result.exitCode)) {
    throw new AccessDeniedError(request.appId, combinedOutput(result));
  }
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app unbuild", combinedOutput(result) || `exit ${result.exitCode}`);
  }

  const staleObjectsRemoved = await removeStaleObjects(objectsDir, snapshot);
  const scriptPath = await writeLoadScript(cli, request.appId, layout);
  const cleanupOptions = request.cleanup ?? DEFAULT_CLEANUP_OPTIONS;
  const saveVariables =
    request.saveVariables ??
    (layout.workspaceRoot ? await savesVariables(layout.workspaceRoot, request.appId) : false);
  const secretVariables =
    saveVariables && layout.variablesPath && scriptPath
      ? await extractVariables(
          layout.srcDir,
          layout.variablesPath,
          await readFile(scriptPath, "utf8"),
          cleanupOptions,
        )
      : [];
  await removeForbiddenSrcFiles(layout.srcDir);

  const user = request.user ?? (await fetchCurrentUser(cli));
  const privateSheetMoves =
    layout.otherPrivateDir && layout.cliPrivateDir
      ? await sortPrivateSheets({
          objectsDir,
          otherPrivateDir: layout.otherPrivateDir,
          cliPrivateDir: layout.cliPrivateDir,
          user,
        })
      : [];

  const cleanup = await cleanupUnbuiltApp(layout.srcDir, cleanupOptions);
  for (const directory of new Set(privateSheetMoves.map((move) => move.destination))) {
    await cleanupUnbuiltApp(join(dirname(layout.srcDir), directory), cleanupOptions);
  }
  await removeForbiddenSrcFiles(layout.srcDir);

  if (layout.workspaceRoot && layout.appName && scriptPath) {
    await readResourceMap(layout.workspaceRoot);
    await upsertDownloadedApp(layout.workspaceRoot, {
      appId: request.appId,
      appName: layout.appName,
      spaceId: request.spaceId,
      srcPath: relativeWorkspacePath(layout.workspaceRoot, layout.srcDir),
      scriptPath: relativeWorkspacePath(layout.workspaceRoot, scriptPath),
    });
    const items = await readSourceItems(
      layout.srcDir,
      scriptPath,
      saveVariables,
      () => undefined,
    );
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
    privateSheetMoves,
    secretVariables,
  };
}

export async function fetchCurrentUser(cli: CliExecutor): Promise<QlikUser | undefined> {
  const result = await cli.run(userMeArgs(), { timeoutMs: 20_000 });
  if (result.exitCode !== 0) {
    return undefined;
  }
  return parseUserMe(result.stdout || result.stderr);
}

interface ResolvedLayout {
  workspaceRoot?: string;
  appName?: string;
  srcDir: string;
  scriptPath?: string;
  variablesPath?: string;
  otherPrivateDir?: string;
  cliPrivateDir?: string;
}

function resolveLayout(request: CleanUnbuildRequest): ResolvedLayout {
  if (request.workspaceRoot && request.appName) {
    const srcDir = request.directory || appSrcPath(request.workspaceRoot, request.appName);
    return {
      workspaceRoot: request.workspaceRoot,
      appName: request.appName,
      srcDir,
      scriptPath: request.scriptPath ?? appScriptPath(request.workspaceRoot, request.appName),
      variablesPath: join(srcDir, VARIABLES_FILE),
      otherPrivateDir: join(dirname(srcDir), OTHER_PRIVATE_DIR),
      cliPrivateDir: join(dirname(srcDir), CLI_PRIVATE_DIR),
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
    const scriptResult = await cli.run(appScriptGetArgs(appId), { timeoutMs: 60_000 });
    if (scriptResult.exitCode !== 0) {
      throw new CliCommandError(
        "qlik app script get",
        combinedOutput(scriptResult) || `exit ${scriptResult.exitCode}`,
      );
    }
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

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
