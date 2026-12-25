import { access, copyFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import {
  appBuildArgs,
  appListByNameArgs,
  appObjectListArgs,
  appObjectPublishArgs,
  assertNoDataFlagAbsent,
  assertSafeBuildArgs,
  type AppBuildFiles,
} from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import { CliCommandError, ForbiddenFileError, InvalidJsonError, QlikForgeError } from "../errors";
import { FORBIDDEN_SRC_FILES } from "../layout/paths";
import { parseApps } from "../parsers/apps";
import { parseAppObjects, unpublishedSheets } from "../parsers/objects";
import type { CliExecutor } from "../types";
import { assertAppAccess } from "./preflight";

const ALL_OBJECTS = "objects/*.json";

export interface SafeBuildRequest {
  appId: string;
  directory: string;
  noReload?: boolean;
  publishSheets?: boolean;
  files?: AppBuildFiles;
  filePaths?: string[];
}

export interface SafeBuildResult {
  appId: string;
  publishedSheetIds: string[];
}

export class StrayAppError extends QlikForgeError {
  readonly appId: string;

  constructor(appId: string, strayIds: string[]) {
    super(
      "STRAY_APP",
      `Safe Build left stray app(s) named "${appId}": ${strayIds.join(", ")}. Delete them before retrying.`,
    );
    this.name = "StrayAppError";
    this.appId = appId;
  }
}

export async function safeBuild(
  cli: CliExecutor,
  request: SafeBuildRequest,
): Promise<SafeBuildResult> {
  await assertAppAccess(cli, request.appId);
  await access(request.directory);
  assertNoForbiddenBuildFiles(request.filePaths);
  const forbidden = await findForbiddenBuildFiles(request.directory);
  if (forbidden.length > 0) {
    throw new ForbiddenFileError(forbidden);
  }

  void request.noReload;
  const files = request.files ?? (await resolveBuildFiles(request.directory));
  await assertValidBuildJson(request.directory, files);
  const staged = await stageSelectedObjects(request.directory, files);
  try {
    const buildArgs = appBuildArgs(request.appId, staged.files);
    assertSafeBuildArgs(buildArgs);
    assertNoDataFlagAbsent(buildArgs);

    const buildResult = await cli.run(buildArgs, {
      cwd: request.directory,
      timeoutMs: 180_000,
    });
    if (buildResult.exitCode !== 0) {
      throw new CliCommandError("qlik app build", combinedOutput(buildResult) || `exit ${buildResult.exitCode}`);
    }
  } finally {
    if (staged.directory) {
      await rm(staged.directory, { recursive: true, force: true });
    }
  }

  await assertNoStrayApps(cli, request.appId);

  const publishedSheetIds: string[] = [];
  if (request.publishSheets) {
    publishedSheetIds.push(...(await publishUnpublishedSheets(cli, request.appId)));
  }

  return { appId: request.appId, publishedSheetIds };
}

export async function assertNoStrayApps(cli: CliExecutor, appId: string): Promise<void> {
  const result = await cli.run(appListByNameArgs(appId), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError(
      "qlik app ls",
      combinedOutput(result) || `exit ${result.exitCode}`,
    );
  }
  const stray = parseApps(result.stdout || result.stderr).filter(
    (app) => app.name === appId && app.id !== appId,
  );
  if (stray.length > 0) {
    throw new StrayAppError(
      appId,
      stray.map((app) => app.id),
    );
  }
}

export function buildFilesFromPaths(directory: string, filePaths: string[]): AppBuildFiles {
  const files: AppBuildFiles = {};
  const objectPaths: string[] = [];
  for (const filePath of filePaths) {
    const relative = toBuildRelativePath(directory, filePath);
    const base = relative.split(/[/\\]/).pop()?.toLowerCase() ?? "";
    if ((FORBIDDEN_SRC_FILES as readonly string[]).includes(base)) {
      throw new ForbiddenFileError([filePath]);
    }
    if (base === "measures.json") {
      files.measures = relative;
    } else if (base === "dimensions.json") {
      files.dimensions = relative;
    } else if (base === "bookmarks.json") {
      files.bookmarks = relative;
    } else if (relative.replace(/\\/g, "/").includes("objects/") && relative.toLowerCase().endsWith(".json")) {
      objectPaths.push(relative.replace(/\\/g, "/"));
    } else {
      throw new Error(`Unsupported Safe Build file: ${filePath}`);
    }
  }
  if (objectPaths.length === 1) {
    files.objects = objectPaths[0];
  } else if (objectPaths.length > 1) {
    files.objectFiles = objectPaths;
  }
  return files;
}

/**
 * qlik-cli takes one path or glob for --objects, so several selected files are
 * copied to a temporary folder that holds nothing else.
 */
async function stageSelectedObjects(
  directory: string,
  files: AppBuildFiles,
): Promise<{ files: AppBuildFiles; directory?: string }> {
  if (!files.objectFiles?.length) {
    return { files };
  }
  const stageDir = await mkdtemp(join(tmpdir(), "qlik-forge-objects-"));
  try {
    for (const [index, filePath] of files.objectFiles.entries()) {
      await copyFile(
        resolveBuildPath(directory, filePath),
        join(stageDir, `${index}-${basename(filePath)}`),
      );
    }
  } catch (error) {
    await rm(stageDir, { recursive: true, force: true });
    throw error;
  }
  return { files: { ...files, objects: join(stageDir, "*.json") }, directory: stageDir };
}

async function assertValidBuildJson(directory: string, files: AppBuildFiles): Promise<void> {
  const paths = [files.measures, files.dimensions, files.bookmarks, ...(files.objectFiles ?? [])];
  if (files.objects === ALL_OBJECTS) {
    const names = await readdir(join(directory, "objects"));
    paths.push(
      ...names.filter((name) => name.toLowerCase().endsWith(".json")).map((name) => `objects/${name}`),
    );
  } else {
    paths.push(files.objects);
  }
  const invalid: string[] = [];
  for (const filePath of paths) {
    if (!filePath) {
      continue;
    }
    const text = await readFile(resolveBuildPath(directory, filePath), "utf8");
    try {
      JSON.parse(text);
    } catch {
      invalid.push(filePath);
    }
  }
  if (invalid.length > 0) {
    throw new InvalidJsonError(invalid);
  }
}

function resolveBuildPath(directory: string, filePath: string): string {
  return isAbsolute(filePath) ? filePath : join(directory, filePath);
}

export async function findForbiddenBuildFiles(directory: string): Promise<string[]> {
  const matches: string[] = [];
  await collectForbiddenBuildFiles(directory, directory, matches);
  return matches.sort();
}

async function collectForbiddenBuildFiles(
  root: string,
  current: string,
  matches: string[],
): Promise<void> {
  let entries;
  try {
    entries = await readdir(current, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = join(current, entry.name);
    if (entry.isDirectory()) {
      await collectForbiddenBuildFiles(root, fullPath, matches);
      continue;
    }
    if ((FORBIDDEN_SRC_FILES as readonly string[]).includes(entry.name.toLowerCase())) {
      const relative = fullPath.slice(root.length).replace(/^[/\\]/, "").replace(/\\/g, "/");
      matches.push(relative || entry.name);
    }
  }
}

function assertNoForbiddenBuildFiles(filePaths?: string[]): void {
  const matches = (filePaths ?? []).filter((filePath) => {
    const base = filePath.split(/[/\\]/).pop()?.toLowerCase() ?? "";
    return (FORBIDDEN_SRC_FILES as readonly string[]).includes(base);
  });
  if (matches.length > 0) {
    throw new ForbiddenFileError(matches);
  }
}

function toBuildRelativePath(directory: string, filePath: string): string {
  const normalizedDir = directory.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedFile = filePath.replace(/\\/g, "/");
  if (normalizedFile.startsWith(`${normalizedDir}/`)) {
    return normalizedFile.slice(normalizedDir.length + 1);
  }
  return filePath.replace(/\\/g, "/");
}

async function resolveBuildFiles(directory: string): Promise<AppBuildFiles> {
  const files: AppBuildFiles = {};
  if (await directoryExists(join(directory, "objects"))) {
    files.objects = ALL_OBJECTS;
  }
  if (await hasJsonContent(join(directory, "dimensions.json"))) {
    files.dimensions = "dimensions.json";
  }
  if (await hasJsonContent(join(directory, "measures.json"))) {
    files.measures = "measures.json";
  }
  if (await hasJsonContent(join(directory, "bookmarks.json"))) {
    files.bookmarks = "bookmarks.json";
  }
  return files;
}

async function hasJsonContent(filePath: string): Promise<boolean> {
  let text: string;
  try {
    text = (await readFile(filePath, "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
  if (!text) {
    return false;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? parsed.length > 0 : Boolean(parsed);
  } catch {
    throw new InvalidJsonError([basename(filePath)]);
  }
}

async function directoryExists(directory: string): Promise<boolean> {
  try {
    const entries = await readdir(directory);
    return entries.length >= 0;
  } catch {
    return false;
  }
}

export async function publishUnpublishedSheets(
  cli: CliExecutor,
  appId: string,
): Promise<string[]> {
  await assertAppAccess(cli, appId);
  const listResult = await cli.run(appObjectListArgs(appId), { timeoutMs: 60_000 });
  if (listResult.exitCode !== 0) {
    throw new CliCommandError(
      "qlik app object ls",
      combinedOutput(listResult) || `exit ${listResult.exitCode}`,
    );
  }

  const sheets = unpublishedSheets(parseAppObjects(listResult.stdout || listResult.stderr));
  const published: string[] = [];
  for (const sheet of sheets) {
    const args = appObjectPublishArgs(sheet.id, appId);
    assertNoDataFlagAbsent(args);
    const publishResult = await cli.run(args, { timeoutMs: 30_000 });
    if (publishResult.exitCode !== 0) {
      throw new CliCommandError(
        "qlik app object publish",
        combinedOutput(publishResult) || `exit ${publishResult.exitCode}`,
      );
    }
    published.push(sheet.id);
  }
  return published;
}

export async function publishSheet(
  cli: CliExecutor,
  appId: string,
  sheetId: string,
): Promise<void> {
  await assertAppAccess(cli, appId);
  const args = appObjectPublishArgs(sheetId, appId);
  assertNoDataFlagAbsent(args);
  const result = await cli.run(args, { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError(
      "qlik app object publish",
      combinedOutput(result) || `exit ${result.exitCode}`,
    );
  }
}
