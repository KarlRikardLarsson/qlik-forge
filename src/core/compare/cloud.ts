import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { assertAppAccess } from "../build/preflight";
import { appScriptGetArgs, appScriptSetArgs } from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import {
  buildFilesFromPaths,
  safeBuild,
  type SafeBuildRequest,
  type SafeBuildResult,
} from "../build/safeBuild";
import { setAppVariables } from "../build/variables";
import { savesVariables } from "../layout/manifest";
import { VARIABLES_FILE } from "../layout/paths";
import { AccessDeniedError, CliCommandError, InvalidJsonError, QlikForgeError } from "../errors";
import type { CliExecutor, UnbuildCleanupOptions } from "../types";
import { defaultGitRunner, type GitRunner } from "../unbuild/gitCheck";
import { isAccessDeniedResult } from "../parsers/access";
import { cleanUnbuild } from "../unbuild/pipeline";
import { readBaseline, writeBaseline } from "./baseline";
import { itemsFromFile, readSourceItems, SCRIPT_KEY, scriptItem, type SourceItem, type SourceItemKind } from "./items";

export interface CompareRequest {
  appId: string;
  workspaceRoot: string;
  srcDir: string;
  scriptPath: string;
  cleanup?: UnbuildCleanupOptions;
}

export interface ItemChange {
  key: string;
  kind: SourceItemKind;
  title: string;
  /** Relative to the source folder, empty for the script. Undefined when the item is missing on that side. */
  localFile?: string;
  cloudFile?: string;
  localChanged: boolean;
  /** The cloud version is not one this workspace has seen, so pushing would overwrite someone's work. */
  cloudChanged: boolean;
}

export interface CloudComparison {
  changes: ItemChange[];
  cloudSrcDir: string;
  cloudScriptPath: string;
  dispose: () => Promise<void>;
}

export class CloudChangedError extends QlikForgeError {
  readonly items: ItemChange[];

  constructor(items: ItemChange[]) {
    super(
      "CLOUD_CHANGED",
      `The cloud app has changes this workspace has not downloaded: ${items.map(describeItem).join(", ")}. Pushing would overwrite them. Run compare to review, or pass --force to overwrite.`,
    );
    this.name = "CloudChangedError";
    this.items = items;
  }
}

/** Differences between the local source and a fresh copy of the cloud app. Call dispose when done. */
export async function compareWithCloud(
  cli: CliExecutor,
  request: CompareRequest,
  git: GitRunner = defaultGitRunner,
): Promise<CloudComparison> {
  const invalid: string[] = [];
  const local = await readSourceItems(
    request.srcDir,
    request.scriptPath,
    await savesVariables(request.workspaceRoot, request.appId),
    (file) => invalid.push(file),
  );
  if (invalid.length > 0) {
    throw new InvalidJsonError(invalid);
  }
  await assertAppAccess(cli, request.appId);
  const copy = await downloadCloudCopy(cli, request);
  try {
    const baseline = await readBaseline(request.workspaceRoot, request.appId);
    const committed = committedLookup(request, git);
    const changes: ItemChange[] = [];
    for (const key of new Set([...local.keys(), ...copy.items.keys()])) {
      const localItem = local.get(key);
      const cloudItem = copy.items.get(key);
      const change = await classify(localItem, cloudItem, baseline[key], committed);
      if (change) {
        changes.push(change);
      }
    }
    return {
      changes,
      cloudSrcDir: copy.srcDir,
      cloudScriptPath: copy.scriptPath,
      dispose: copy.dispose,
    };
  } catch (error) {
    await copy.dispose();
    throw error;
  }
}

/** Like compareWithCloud, for the load script alone, which avoids downloading the whole app. */
export async function compareScriptWithCloud(
  cli: CliExecutor,
  request: CompareRequest,
  git: GitRunner = defaultGitRunner,
): Promise<CloudComparison> {
  const local = scriptItem(await readLocalScript(request.scriptPath));
  await assertAppAccess(cli, request.appId);
  const result = await cli.run(appScriptGetArgs(request.appId), { timeoutMs: 60_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app script get", combinedOutput(result) || `exit ${result.exitCode}`);
  }
  const baseline = await readBaseline(request.workspaceRoot, request.appId);
  const change = await classify(
    local,
    scriptItem(result.stdout),
    baseline[SCRIPT_KEY],
    committedLookup(request, git),
  );
  const root = await mkdtemp(join(tmpdir(), "qlik-forge-cloud-"));
  const cloudScriptPath = join(root, "script.qvs");
  await writeFile(cloudScriptPath, result.stdout.replace(/\r\n/g, "\n"), "utf8");
  return {
    changes: change ? [change] : [],
    cloudSrcDir: join(root, "src"),
    cloudScriptPath,
    dispose: () => rm(root, { recursive: true, force: true }),
  };
}

/** Replaces the load script of the cloud app. It takes effect at the next reload. */
export async function pushScript(cli: CliExecutor, request: CompareRequest): Promise<void> {
  const script = scriptItem(await readLocalScript(request.scriptPath));
  await assertAppAccess(cli, request.appId);
  const result = await cli.run(appScriptSetArgs(request.appId, request.scriptPath), {
    timeoutMs: 60_000,
  });
  if (isAccessDeniedResult(result.stdout, result.stderr, result.exitCode)) {
    throw new AccessDeniedError(request.appId, combinedOutput(result));
  }
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app script set", combinedOutput(result) || `exit ${result.exitCode}`);
  }
  const baseline = await readBaseline(request.workspaceRoot, request.appId);
  await writeBaseline(request.workspaceRoot, request.appId, { ...baseline, [SCRIPT_KEY]: script.hash });
}

async function readLocalScript(scriptPath: string): Promise<string> {
  const text = await readFile(scriptPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") {
      return "";
    }
    throw error;
  });
  if (!text.trim()) {
    throw new QlikForgeError("EMPTY_SCRIPT", `No load script to push: ${scriptPath} is missing or empty.`);
  }
  return text;
}

/** Source files with local edits. Safe Build does not push the load script. */
export function filesToPush(changes: ItemChange[]): string[] {
  const files = changes
    .filter((change) => change.localChanged && change.localFile)
    .map((change) => change.localFile as string);
  return [...new Set(files)];
}

/** Cloud edits that pushing these files would replace. */
export function overwrittenBy(changes: ItemChange[], files: string[]): ItemChange[] {
  return changes.filter(
    (change) => change.cloudChanged && change.localFile && files.includes(change.localFile),
  );
}

export function describeItem(item: Pick<ItemChange, "kind" | "title">): string {
  return item.kind === "script" ? item.title : `${item.kind} "${item.title}"`;
}

/** Pushes variables and runs Safe Build for the selected files, then records what the cloud app holds for them. */
export async function buildAndRecord(
  cli: CliExecutor,
  request: CompareRequest & Pick<SafeBuildRequest, "publishSheets"> & { files: string[] },
): Promise<SafeBuildResult> {
  const paths = request.files
    .filter((file) => file !== VARIABLES_FILE)
    .map((file) => join(request.srcDir, file));
  const pushVariables = request.files.includes(VARIABLES_FILE);
  // Measures and objects can refer to new variables, so those go first.
  if (pushVariables) {
    if (!(await savesVariables(request.workspaceRoot, request.appId))) {
      throw new QlikForgeError(
        "VARIABLES_OFF",
        `Variables are not pushed for app ${request.appId}. Set "saveVariables" to true for it in .qlik-forge/manifest.json first.`,
      );
    }
    await setAppVariables(cli, request.appId, join(request.srcDir, VARIABLES_FILE));
  }
  const result =
    pushVariables && paths.length === 0
      ? { appId: request.appId, publishedSheetIds: [] }
      : await safeBuild(cli, {
          appId: request.appId,
          directory: request.srcDir,
          publishSheets: request.publishSheets,
          files: buildFilesFromPaths(request.srcDir, paths),
          filePaths: paths,
        });
  await recordPushed(cli, request);
  return result;
}

/**
 * Qlik can normalize what it stores, so the baseline comes from the app itself
 * and not from the pushed files. Without it, the next build would report our own
 * change as someone else's.
 */
async function recordPushed(
  cli: CliExecutor,
  request: CompareRequest & { files: string[] },
): Promise<void> {
  const local = await readSourceItems(
    request.srcDir,
    request.scriptPath,
    await savesVariables(request.workspaceRoot, request.appId),
    () => undefined,
  );
  const pushed = [...local.values()].filter((item) => request.files.includes(item.file));
  const baseline = await readBaseline(request.workspaceRoot, request.appId);
  let cloud = local;
  try {
    const copy = await downloadCloudCopy(cli, request);
    cloud = copy.items;
    await copy.dispose();
  } catch {
    // The build succeeded. The pushed content is the best record left.
  }
  for (const item of pushed) {
    const stored = cloud.get(item.key);
    if (stored) {
      baseline[item.key] = stored.hash;
    } else {
      delete baseline[item.key];
    }
  }
  await writeBaseline(request.workspaceRoot, request.appId, baseline);
}

type CommittedLookup = (item: SourceItem) => Promise<string | undefined>;

async function classify(
  local: SourceItem | undefined,
  cloud: SourceItem | undefined,
  base: string | undefined,
  committed: CommittedLookup,
): Promise<ItemChange | undefined> {
  if (local?.hash === cloud?.hash) {
    return undefined;
  }
  const item = local ?? cloud;
  if (!item) {
    return undefined;
  }
  const change = {
    key: item.key,
    kind: item.kind,
    title: item.title,
    localFile: local?.file,
    cloudFile: cloud?.file,
  };
  if (!local) {
    return { ...change, localChanged: base !== undefined, cloudChanged: cloud?.hash !== base };
  }
  if (!cloud) {
    return {
      ...change,
      localChanged: local.hash !== base,
      cloudChanged: base !== undefined,
    };
  }
  // Deploys from CI and other machines push committed files, so HEAD is known content too.
  // Without a baseline the local side counts as changed, so Safe Build still offers to push it.
  const head = await committed(local);
  return {
    ...change,
    localChanged: local.hash !== base,
    cloudChanged: cloud.hash !== base && cloud.hash !== head,
  };
}

function committedLookup(request: CompareRequest, git: GitRunner): CommittedLookup {
  const cache = new Map<string, Promise<Map<string, string>>>();
  const load = async (item: SourceItem): Promise<Map<string, string>> => {
    const path = item.kind === "script" ? request.scriptPath : join(request.srcDir, item.file);
    const result = await git(["show", `HEAD:./${basename(path)}`], dirname(path));
    if (result.exitCode !== 0) {
      return new Map();
    }
    try {
      const items =
        item.kind === "script" ? [scriptItem(result.stdout)] : itemsFromFile(item.file, result.stdout);
      return new Map(items.map((entry) => [entry.key, entry.hash]));
    } catch {
      return new Map();
    }
  };
  return async (item) => {
    const hashes = cache.get(item.file) ?? load(item);
    cache.set(item.file, hashes);
    return (await hashes).get(item.key);
  };
}

async function downloadCloudCopy(
  cli: CliExecutor,
  request: CompareRequest,
): Promise<{
  items: Map<string, SourceItem>;
  srcDir: string;
  scriptPath: string;
  dispose: () => Promise<void>;
}> {
  const saveVariables = await savesVariables(request.workspaceRoot, request.appId);
  const root = await mkdtemp(join(tmpdir(), "qlik-forge-cloud-"));
  const dispose = (): Promise<void> => rm(root, { recursive: true, force: true });
  try {
    const srcDir = join(root, "app", "src");
    const scriptPath = join(root, "app", "script.qvs");
    await cleanUnbuild(cli, {
      appId: request.appId,
      appName: "app",
      workspaceRoot: root,
      directory: srcDir,
      scriptPath,
      requireCleanGit: false,
      cleanup: request.cleanup,
      saveVariables,
    });
    const items = await readSourceItems(srcDir, scriptPath, saveVariables, () => undefined);
    return { items, srcDir, scriptPath, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
