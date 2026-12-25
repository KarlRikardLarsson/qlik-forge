import { dirname, relative, resolve } from "node:path";
import { downloadAllAutomations, downloadAutomation } from "../core/automations/download";
import { getAutomation } from "../core/automations/catalog";
import { downloadAppsInSpace, formatBatchSummary, updateAllDownloadedApps } from "../core/batch/apps";
import { createReload, reloadApp } from "../core/build/reload";
import { buildFilesFromPaths } from "../core/build/safeBuild";
import {
  buildAndRecord,
  CloudChangedError,
  compareScriptWithCloud,
  compareWithCloud,
  describeItem,
  overwrittenBy,
  pushScript,
} from "../core/compare/cloud";
import { setUpAgents } from "../core/agents/setup";
import { checkWorkspace, toGitHubAnnotation } from "../core/check/workspace";
import { listContexts, useContext } from "../core/catalog";
import { assertFolderTenant } from "../core/context/mismatch";
import { QlikCliRunner } from "../core/cli/runner";
import { detectDataProductsCapability } from "../core/dataProducts/capability";
import { getDataProduct } from "../core/dataProducts/catalog";
import { downloadAllDataProducts, downloadDataProduct } from "../core/dataProducts/download";
import { DataProductsUnlicensedError, InvalidJsonError } from "../core/errors";
import { inspectUnbuiltApp } from "../core/inspect/reader";
import { resolveDownloadPaths } from "../core/layout/manifest";
import { toPosixPath } from "../core/layout/paths";
import type { BatchSummary, CliExecutor } from "../core/types";
import { resolveSandboxApp, testInPersonalSandbox } from "../core/sandbox/personal";
import { formatWorkspace } from "../core/unbuild/format";
import { cleanUnbuild } from "../core/unbuild/pipeline";
import { defaultGitRunner, type GitRunner } from "../core/unbuild/gitCheck";
import type { ParsedCliArgs } from "./args";
import { EXIT } from "./exitCodes";
import {
  resolveAppForUnbuild,
  resolveBuildDirectory,
  resolveDownloadedApp,
  resolveInspectDirectory,
  resolveWorkspaceRoot,
} from "./workspace";

export interface CommandRuntime {
  cli: CliExecutor;
  git?: GitRunner;
}

export interface CommandResult {
  command: string;
  data: unknown;
  human?: string;
  exitCode?: number;
  /** The JSON error for a non-zero exitCode. */
  failure?: { code: string; message: string };
}

export async function executeCommand(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
): Promise<CommandResult> {
  const workspaceRoot = await resolveWorkspaceRoot(parsed.cwd);
  const commandName = commandLabel(parsed);

  switch (parsed.command) {
    case "contexts":
      return runContexts(parsed, runtime, commandName);
    case "unbuild":
      return runUnbuild(parsed, runtime, workspaceRoot, commandName);
    case "unbuild-space":
      return runUnbuildSpace(parsed, runtime, workspaceRoot, commandName);
    case "update-all":
      return runUpdateAll(parsed, runtime, workspaceRoot, commandName);
    case "compare":
      return runCompare(parsed, runtime, workspaceRoot, commandName);
    case "build":
      return runBuild(parsed, runtime, workspaceRoot, commandName);
    case "push-script":
      return runPushScript(parsed, runtime, workspaceRoot, commandName);
    case "reload":
      return runReload(parsed, runtime, workspaceRoot, commandName);
    case "format":
      return runFormat(parsed, workspaceRoot, commandName);
    case "agents":
      return runAgents(parsed, workspaceRoot, commandName);
    case "check":
      return runCheck(parsed, runtime, workspaceRoot, commandName);
    case "inspect":
      return runInspect(parsed, workspaceRoot, commandName);
    case "automations":
      return runAutomations(parsed, runtime, workspaceRoot, commandName);
    case "data-products":
      return runDataProducts(parsed, runtime, workspaceRoot, commandName);
    case "sandbox":
      return runSandbox(parsed, runtime, workspaceRoot, commandName);
    default:
      throw new UsageError(`Unknown command: ${parsed.command ?? "(none)"}`);
  }
}

export function createCliExecutor(qlikPath?: string): CliExecutor {
  return new QlikCliRunner(qlikPath ?? process.env.QLIK_FORGE_QLIK_PATH ?? "qlik");
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

async function runContexts(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  commandName: string,
): Promise<CommandResult> {
  if (parsed.subcommand === "ls") {
    const contexts = await listContexts(runtime.cli);
    return { command: commandName, data: { contexts } };
  }
  if (parsed.subcommand === "use") {
    const name = parsed.positionals[0];
    if (!name) {
      throw new UsageError("contexts use requires a context name");
    }
    await useContext(runtime.cli, name);
    return { command: commandName, data: { name, current: true } };
  }
  throw new UsageError("contexts requires ls or use <name>");
}

async function runUnbuild(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const appId = parsed.positionals[0];
  if (!appId) {
    throw new UsageError("unbuild requires an app id");
  }
  const app = await resolveAppForUnbuild(runtime.cli, appId);
  const paths = await resolveDownloadPaths(workspaceRoot, { appId: app.id, appName: app.name });
  const result = await cleanUnbuild(
    runtime.cli,
    {
      appId: app.id,
      appName: app.name,
      spaceId: app.spaceId,
      workspaceRoot,
      directory: paths.srcDir,
      scriptPath: paths.scriptPath,
      requireCleanGit: parsed.requireCleanGit,
    },
    runtime.git,
  );
  return {
    command: commandName,
    data: {
      appId: app.id,
      appName: app.name,
      directory: result.directory,
      scriptPath: result.scriptPath,
      staleObjectsRemoved: result.staleObjectsRemoved,
      privateSheetMoves: result.privateSheetMoves,
    },
  };
}

async function runUnbuildSpace(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const spaceId = parsed.positionals[0];
  if (!spaceId) {
    throw new UsageError("unbuild-space requires a space id");
  }
  const summary = await downloadAppsInSpace(runtime.cli, spaceId, {
    workspaceRoot,
    requireCleanGit: parsed.requireCleanGit,
    git: runtime.git,
  });
  return batchResult(commandName, "Unbuild space", summary);
}

async function runUpdateAll(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const summary = await updateAllDownloadedApps(runtime.cli, {
    workspaceRoot,
    requireCleanGit: parsed.requireCleanGit,
    git: runtime.git,
  });
  return batchResult(commandName, "Update all", summary);
}

async function runBuild(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const appId = parsed.positionals[0];
  if (!appId) {
    throw new UsageError("build requires an app id");
  }
  if (parsed.files.length === 0) {
    throw new UsageError("build requires --files <path...>");
  }
  await assertFolderTenant(runtime.cli, workspaceRoot, appId);
  const directory = await resolveBuildDirectory(workspaceRoot, appId, parsed.files);
  const absoluteFiles = parsed.files.map((filePath) => resolve(workspaceRoot, filePath));
  const files = buildFilesFromPaths(directory, absoluteFiles);
  const target = {
    appId,
    workspaceRoot,
    srcDir: directory,
    scriptPath: await resolveLocalScript(workspaceRoot, appId),
  };
  const selected = absoluteFiles.map((filePath) => toPosixPath(relative(directory, filePath)));
  if (!parsed.force) {
    const comparison = await compareWithCloud(runtime.cli, target, runtime.git);
    await comparison.dispose();
    const overwritten = overwrittenBy(comparison.changes, selected);
    if (overwritten.length > 0) {
      throw new CloudChangedError(overwritten);
    }
  }
  const result = await buildAndRecord(runtime.cli, { ...target, files: selected });
  return {
    command: commandName,
    data: {
      appId: result.appId,
      directory,
      files,
      publishedSheetIds: result.publishedSheetIds,
    },
  };
}

async function resolveLocalScript(workspaceRoot: string, appId: string): Promise<string> {
  const { scriptPath } = await resolveDownloadPaths(workspaceRoot, { appId, appName: appId });
  return scriptPath;
}

async function runCompare(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const appId = parsed.positionals[0];
  if (!appId) {
    throw new UsageError("compare requires an app id");
  }
  const app = await resolveDownloadedApp(workspaceRoot, appId);
  if (!app) {
    throw new Error(`App ${appId} is not downloaded. Run unbuild first.`);
  }
  const comparison = await compareWithCloud(
    runtime.cli,
    {
      appId,
      workspaceRoot,
      srcDir: resolve(workspaceRoot, app.srcPath),
      scriptPath: resolve(workspaceRoot, app.scriptPath),
    },
    runtime.git,
  );
  await comparison.dispose();
  const lines = comparison.changes.map((change) => {
    const sides = [change.localChanged && "local", change.cloudChanged && "cloud"].filter(Boolean);
    return `${describeItem(change)}: changed in ${sides.join(" and ")}`;
  });
  return {
    command: commandName,
    data: { appId, changes: comparison.changes },
    human: `${lines.join("\n") || "No differences"}\n`,
  };
}

async function runPushScript(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const appId = parsed.positionals[0];
  if (!appId) {
    throw new UsageError("push-script requires an app id");
  }
  await assertFolderTenant(runtime.cli, workspaceRoot, appId);
  const app = await resolveDownloadedApp(workspaceRoot, appId);
  if (!app) {
    throw new Error(`App ${appId} is not downloaded. Run unbuild first.`);
  }
  const target = {
    appId,
    workspaceRoot,
    srcDir: resolve(workspaceRoot, app.srcPath),
    scriptPath: resolve(workspaceRoot, app.scriptPath),
  };
  const comparison = await compareScriptWithCloud(runtime.cli, target, runtime.git);
  const [change] = comparison.changes;
  const diff =
    change && !parsed.approved
      ? await diffFiles(comparison.cloudScriptPath, target.scriptPath, runtime.git)
      : "";
  await comparison.dispose();
  if (change?.cloudChanged && !parsed.force) {
    throw new CloudChangedError([change]);
  }
  if (change && !parsed.approved) {
    const message = `This replaces the load script in Qlik Cloud with ${app.scriptPath}. Show the change to a person, and run the command again with --approved when they agree.`;
    return {
      command: commandName,
      data: { appId, scriptPath: app.scriptPath, pushed: false, diff },
      human: `${diff}${message}\n`,
      exitCode: EXIT.APPROVAL_REQUIRED,
      failure: { code: "APPROVAL_REQUIRED", message },
    };
  }
  if (change) {
    await pushScript(runtime.cli, target);
  }
  return {
    command: commandName,
    data: { appId, scriptPath: app.scriptPath, pushed: Boolean(change) },
    human: change
      ? `Pushed ${app.scriptPath}. It takes effect at the next reload.\n`
      : "The cloud load script already matches.\n",
  };
}

/** The changed lines from one file to the other. Empty when git is not available. */
async function diffFiles(from: string, to: string, git: GitRunner = defaultGitRunner): Promise<string> {
  const args = ["diff", "--no-index", "--no-color", "--no-ext-diff", "--ignore-cr-at-eol", "--", from, to];
  const { stdout } = await git(args, dirname(to));
  const start = stdout.search(/^@@/m);
  return start < 0 ? "" : stdout.slice(start);
}

async function runFormat(
  parsed: ParsedCliArgs,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const result = await formatWorkspace(workspaceRoot, parsed.positionals[0]);
  if (result.invalidFiles.length > 0) {
    throw new InvalidJsonError(result.invalidFiles);
  }
  const lines = result.filesRewritten.map((file) => `Formatted ${file}`);
  return {
    command: commandName,
    data: { apps: result.apps, filesRewritten: result.filesRewritten },
    human: `${lines.join("\n") || "Every file already has the download format"}\n`,
  };
}

async function runAgents(
  parsed: ParsedCliArgs,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  if (parsed.subcommand !== "init") {
    throw new UsageError("agents requires init");
  }
  const files = await setUpAgents(workspaceRoot);
  const lines = files.map(({ path, status, reason }) => `${path}: ${status}${reason ? `. ${reason}` : ""}`);
  return { command: commandName, data: { files }, human: `${lines.join("\n")}\n` };
}

async function runReload(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const appId = parsed.positionals[0];
  if (!appId) {
    throw new UsageError("reload requires an app id");
  }
  await assertFolderTenant(runtime.cli, workspaceRoot, appId);
  const record = parsed.wait
    ? await reloadApp(runtime.cli, appId)
    : await createReload(runtime.cli, appId);
  return { command: commandName, data: record };
}

async function runCheck(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const { apps, findings } = await checkWorkspace(workspaceRoot, {
    app: parsed.positionals[0],
    since: parsed.since,
    git: runtime.git,
  });
  const count = (severity: string): number =>
    findings.filter((finding) => finding.severity === severity).length;
  const errors = count("error");
  const summary = `Checked ${apps} app(s): ${errors} error(s), ${count("warning")} warning(s), ${count("info")} note(s)`;
  const lines = findings.map((finding) =>
    parsed.github
      ? toGitHubAnnotation(finding)
      : `${finding.file}:${finding.line}: ${finding.severity}: ${finding.message} [${finding.rule}]`,
  );
  return {
    command: commandName,
    data: { apps, findings },
    human: `${[...lines, summary].join("\n")}\n`,
    ...(errors > 0
      ? { exitCode: EXIT.CHECK_FAILED, failure: { code: "CHECK_FAILED", message: summary } }
      : {}),
  };
}

async function runInspect(
  parsed: ParsedCliArgs,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const appDir = parsed.positionals[0];
  if (!appDir) {
    throw new UsageError("inspect requires an app directory");
  }
  const directory = await resolveInspectDirectory(workspaceRoot, appDir);
  const inspection = await inspectUnbuiltApp(directory);
  return { command: commandName, data: inspection };
}

async function runAutomations(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  if (parsed.subcommand !== "pull") {
    throw new UsageError("automations requires pull [automationId]");
  }
  const automationId = parsed.positionals[0];
  if (!automationId) {
    const summary = await downloadAllAutomations(runtime.cli, workspaceRoot);
    return batchResult(commandName, "Pull automations", summary);
  }
  const fetched = await getAutomation(runtime.cli, automationId);
  const result = await downloadAutomation(runtime.cli, workspaceRoot, fetched.automation);
  return {
    command: commandName,
    data: { automation: result.automation, filePath: result.filePath },
  };
}

async function runDataProducts(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  if (parsed.subcommand !== "pull") {
    throw new UsageError("data-products requires pull [productId]");
  }
  await assertDataProductsLicensed(runtime.cli);
  const productId = parsed.positionals[0];
  if (!productId) {
    const summary = await downloadAllDataProducts(runtime.cli, workspaceRoot);
    return batchResult(commandName, "Pull data products", summary);
  }
  const product = (await getDataProduct(runtime.cli, productId)) ?? {
    id: productId,
    name: productId,
    datasetIds: [],
    apiConsumableDatasetIds: [],
    glossaryIds: [],
  };
  const result = await downloadDataProduct(runtime.cli, workspaceRoot, product);
  return {
    command: commandName,
    data: {
      product: result.product,
      directory: result.directory,
      wroteReadme: result.wroteReadme,
      wroteDocumentation: result.wroteDocumentation,
    },
  };
}

async function runSandbox(
  parsed: ParsedCliArgs,
  runtime: CommandRuntime,
  workspaceRoot: string,
  commandName: string,
): Promise<CommandResult> {
  const target = parsed.positionals[0];
  if (!target) {
    throw new UsageError("sandbox requires an app id or name");
  }
  const { appId } = await resolveSandboxApp(workspaceRoot, target);
  await assertFolderTenant(runtime.cli, workspaceRoot, appId);
  const result = await testInPersonalSandbox(runtime.cli, workspaceRoot, target, {
    reload: !parsed.noReload,
  });
  return {
    command: commandName,
    data: result,
    human: [
      `Sandbox ${result.sandboxAppName} (${result.sandboxAppId})`,
      result.cloudUrl ? `Open: ${result.cloudUrl}` : undefined,
      result.reload ? `Reload: ${result.reload.status}` : "Reload: skipped",
      ...result.reloadLog,
      "",
    ]
      .filter((line) => line !== undefined)
      .join("\n"),
  };
}

async function assertDataProductsLicensed(cli: CliExecutor): Promise<void> {
  const available = await detectDataProductsCapability(cli);
  if (!available) {
    throw new DataProductsUnlicensedError();
  }
}

function batchResult(command: string, title: string, summary: BatchSummary): CommandResult {
  return {
    command,
    data: summary,
    human: `${formatBatchSummary(title, summary)}\n`,
    exitCode: summary.failed.length > 0 ? 1 : 0,
  };
}

function commandLabel(parsed: ParsedCliArgs): string {
  return [parsed.command, parsed.subcommand].filter(Boolean).join(" ");
}
