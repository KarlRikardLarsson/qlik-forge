import { appendFile, mkdir, writeFile } from "node:fs/promises";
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
import { pinContext } from "../core/cloud/oauthClient";
import { readFolderTenant, resolveFolderContext, writeFolderTenant } from "../core/context/binding";
import { assertFolderTenant } from "../core/context/mismatch";
import { QlikCliRunner } from "../core/cli/runner";
import { detectDataProductsCapability } from "../core/dataProducts/capability";
import { getDataProduct } from "../core/dataProducts/catalog";
import { downloadAllDataProducts, downloadDataProduct } from "../core/dataProducts/download";
import { DataProductsUnlicensedError, InvalidJsonError } from "../core/errors";
import { inspectUnbuiltApp } from "../core/inspect/reader";
import { resolveDownloadPaths } from "../core/layout/manifest";
import { recordPublishedCopies } from "../core/publishedCopies";
import { findWorkspaceRoot, toPosixPath } from "../core/layout/paths";
import type { BatchSummary, CliExecutor } from "../core/types";
import { resolveSandboxApp, testInPersonalSandbox } from "../core/sandbox/personal";
import { formatInitSummary, initVerifyConfig } from "../core/verify/init";
import { verifySandboxData } from "../core/verify/sandboxVerify";
import type { VerifyDataReport } from "../core/verify/summary";
import { formatWorkspace } from "../core/unbuild/format";
import { cleanUnbuild } from "../core/unbuild/pipeline";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitHubApi } from "../core/gitops/githubApi";
import { sendForReview } from "../core/review/send";
import { appHasLocalChanges, readGitHubRepoName, readOpenReviewUrl, readPublishFailure } from "../core/review/status";
import { defaultGitRunner, type GitRunner } from "../core/unbuild/gitCheck";
import type { ParsedCliArgs } from "./args";
import { UsageError } from "./errors";
import { EXIT } from "./exitCodes";
import {
  resolveAppForUnbuild,
  resolveBuildDirectory,
  resolveDownloadedApp,
  resolveInspectDirectory,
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

type Outcome = Omit<CommandResult, "command">;

interface Context extends CommandRuntime {
  parsed: ParsedCliArgs;
  workspaceRoot: string;
}

const COMMANDS: Record<string, (context: Context) => Promise<Outcome>> = {
  contexts: runContexts,
  unbuild: runUnbuild,
  "unbuild-space": runUnbuildSpace,
  "update-all": runUpdateAll,
  compare: runCompare,
  build: runBuild,
  "push-script": runPushScript,
  reload: runReload,
  format: runFormat,
  agents: runAgents,
  check: runCheck,
  inspect: runInspect,
  automations: runAutomations,
  "data-products": runDataProducts,
  sandbox: runSandbox,
  "verify-data": runVerifyData,
  review: runReview,
  status: runStatus,
};

export async function executeCommand(parsed: ParsedCliArgs, runtime: CommandRuntime): Promise<CommandResult> {
  const { command = "(none)", subcommand } = parsed;
  const workspaceRoot = findWorkspaceRoot(resolve(parsed.cwd ?? process.cwd()));
  const cli = await bindCli(runtime.cli, workspaceRoot, command === "contexts" && subcommand === "ls");
  if (command === "qlik") {
    return runQlik(cli, parsed.qlikArgs ?? []);
  }
  if (!Object.hasOwn(COMMANDS, command)) {
    throw new UsageError(`Unknown command: ${command}`);
  }
  const outcome = await COMMANDS[command]({
    ...runtime,
    cli,
    parsed,
    workspaceRoot,
  });
  return { command: [command, subcommand].filter(Boolean).join(" "), ...outcome };
}

const MISSING_CONTEXT =
  "Open this folder in VS Code and run Hypersmith: Connect Tenant.";

/** Pin the folder tenant. A bound folder never falls back to the global context. */
async function bindCli(cli: CliExecutor, workspaceRoot: string, allowUnboundList: boolean): Promise<CliExecutor> {
  const binding = await readFolderTenant(workspaceRoot);
  if (!binding) {
    return cli;
  }
  const contexts = await listContexts(cli).catch(() => []);
  const matched = resolveFolderContext(binding, contexts);
  if (!matched) {
    if (allowUnboundList) {
      return cli;
    }
    throw new UsageError(MISSING_CONTEXT);
  }
  return pinContext(cli, matched.name);
}

const CONTEXT_WRITES = new Set(["use", "create", "rm", "remove", "update", "init"]);

async function runQlik(cli: CliExecutor, args: string[]): Promise<CommandResult> {
  if (args.length === 0) {
    throw new UsageError("qlik requires a qlik-cli command");
  }
  if (args[0] === "context" && CONTEXT_WRITES.has(args[1] ?? "")) {
    throw new UsageError("Do not change qlik-cli contexts. Open this folder in VS Code and run Hypersmith: Connect Tenant.");
  }
  const forced = forceBoundContext(args, cli.contextName);
  const result = await cli.run(forced);
  return {
    command: "qlik",
    data: { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode },
    human: result.exitCode === 0 ? result.stdout : `${result.stdout}${result.stderr}`,
    exitCode: result.exitCode === 0 ? undefined : result.exitCode,
    ...(result.exitCode === 0
      ? {}
      : { failure: { code: "QLIK_FAILED", message: (result.stderr || result.stdout || "qlik-cli failed").trim() } }),
  };
}

/** A bound folder always names its own context. A caller cannot point the command at another one. */
function forceBoundContext(args: string[], contextName: string | undefined): string[] {
  if (!contextName || args[0] === "context" || args[0] === "version") {
    return args;
  }
  const kept: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--context") {
      index += 1;
      continue;
    }
    kept.push(args[index]!);
  }
  return [...kept, "--context", contextName];
}

/** The first argument of a command that needs one. */
function required(parsed: ParsedCliArgs, usage: string): string {
  const [value] = parsed.positionals;
  if (!value) {
    throw new UsageError(usage);
  }
  return value;
}

export function createCliExecutor(qlikPath?: string): CliExecutor {
  return new QlikCliRunner(qlikPath ?? process.env.HYPERSMITH_QLIK_PATH ?? process.env.QLIK_FORGE_QLIK_PATH ?? "qlik");
}

async function runContexts({ parsed, cli, workspaceRoot }: Context): Promise<Outcome> {
  if (parsed.subcommand === "ls") {
    const contexts = await listContexts(cli);
    return { data: { contexts } };
  }
  if (parsed.subcommand === "use") {
    const name = required(parsed, "contexts use requires a context name");
    const contexts = await listContexts(cli);
    const chosen = contexts.find((context) => context.name === name);
    if (chosen?.server && (await readFolderTenant(workspaceRoot))) {
      await writeFolderTenant(workspaceRoot, { tenantUrl: chosen.server, context: chosen.name });
      return { data: { name, current: true } };
    }
    await useContext(cli, name);
    return { data: { name, current: true } };
  }
  throw new UsageError("contexts requires ls or use <name>");
}

async function runUnbuild({ parsed, cli, git, workspaceRoot }: Context): Promise<Outcome> {
  const appId = required(parsed, "unbuild requires an app id");
  const app = await resolveAppForUnbuild(cli, appId);
  const paths = await resolveDownloadPaths(workspaceRoot, { appId: app.id, appName: app.name });
  const result = await cleanUnbuild(
    cli,
    {
      appId: app.id,
      appName: app.name,
      spaceId: app.spaceId,
      workspaceRoot,
      directory: paths.srcDir,
      scriptPath: paths.scriptPath,
      requireCleanGit: parsed.requireCleanGit,
    },
    git,
  );
  const publishedCopies = await recordPublishedCopies(cli, workspaceRoot, [app.id]);
  return {
    data: {
      appId: app.id,
      appName: app.name,
      publishedCopies,
      directory: result.directory,
      scriptPath: result.scriptPath,
      staleObjectsRemoved: result.staleObjectsRemoved,
      leftOutSheets: result.leftOutSheets,
    },
  };
}

async function runUnbuildSpace({ parsed, cli, git, workspaceRoot }: Context): Promise<Outcome> {
  const spaceId = required(parsed, "unbuild-space requires a space id");
  const summary = await downloadAppsInSpace(cli, spaceId, {
    workspaceRoot,
    requireCleanGit: parsed.requireCleanGit,
    git,
  });
  return batchResult("Unbuild space", summary);
}

async function runUpdateAll({ parsed, cli, git, workspaceRoot }: Context): Promise<Outcome> {
  const summary = await updateAllDownloadedApps(cli, {
    workspaceRoot,
    requireCleanGit: parsed.requireCleanGit,
    git,
  });
  return batchResult("Update all", summary);
}

async function runBuild({ parsed, cli, git, workspaceRoot }: Context): Promise<Outcome> {
  const appId = required(parsed, "build requires an app id");
  if (parsed.files.length === 0) {
    throw new UsageError("build requires --files <path...>");
  }
  await assertFolderTenant(cli, workspaceRoot, appId);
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
    const comparison = await compareWithCloud(cli, target, git);
    await comparison.dispose();
    const overwritten = overwrittenBy(comparison.changes, selected);
    if (overwritten.length > 0) {
      throw new CloudChangedError(overwritten);
    }
  }
  const result = await buildAndRecord(cli, { ...target, files: selected });
  return {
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

async function runCompare({ parsed, cli, git, workspaceRoot }: Context): Promise<Outcome> {
  const appId = required(parsed, "compare requires an app id");
  const app = await resolveDownloadedApp(workspaceRoot, appId);
  if (!app) {
    throw new Error(`App ${appId} is not downloaded. Run unbuild first.`);
  }
  const comparison = await compareWithCloud(
    cli,
    {
      appId,
      workspaceRoot,
      srcDir: resolve(workspaceRoot, app.srcPath),
      scriptPath: resolve(workspaceRoot, app.scriptPath),
    },
    git,
  );
  await comparison.dispose();
  const lines = comparison.changes.map((change) => {
    const sides = [change.localChanged && "local", change.cloudChanged && "cloud"].filter(Boolean);
    return `${describeItem(change)}: changed in ${sides.join(" and ")}`;
  });
  return {
    data: { appId, changes: comparison.changes },
    human: `${lines.join("\n") || "No differences"}\n`,
  };
}

async function runPushScript({ parsed, cli, git, workspaceRoot }: Context): Promise<Outcome> {
  const appId = required(parsed, "push-script requires an app id");
  await assertFolderTenant(cli, workspaceRoot, appId);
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
  const comparison = await compareScriptWithCloud(cli, target, git);
  const [change] = comparison.changes;
  const diff =
    change && !parsed.approved
      ? await diffFiles(comparison.cloudScriptPath, target.scriptPath, git)
      : "";
  await comparison.dispose();
  if (change?.cloudChanged && !parsed.force) {
    throw new CloudChangedError([change]);
  }
  if (change && !parsed.approved) {
    const message = `This replaces the load script in Qlik Cloud with ${app.scriptPath}. Show the change to a person, and run the command again with --approved when they agree.`;
    return {
        data: { appId, scriptPath: app.scriptPath, pushed: false, diff },
      human: `${diff}${message}\n`,
      exitCode: EXIT.APPROVAL_REQUIRED,
      failure: { code: "APPROVAL_REQUIRED", message },
    };
  }
  if (change) {
    await pushScript(cli, target);
  }
  return {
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

async function runFormat({ parsed, workspaceRoot }: Context): Promise<Outcome> {
  const result = await formatWorkspace(workspaceRoot, parsed.positionals[0]);
  if (result.invalidFiles.length > 0) {
    throw new InvalidJsonError(result.invalidFiles);
  }
  const lines = result.filesRewritten.map((file) => `Formatted ${file}`);
  return {
    data: { apps: result.apps, filesRewritten: result.filesRewritten },
    human: `${lines.join("\n") || "Every file already has the download format"}\n`,
  };
}

async function runAgents({ parsed, workspaceRoot }: Context): Promise<Outcome> {
  if (parsed.subcommand !== "init") {
    throw new UsageError("agents requires init");
  }
  const files = await setUpAgents(workspaceRoot);
  const lines = files.map(({ path, status, reason }) => `${path}: ${status}${reason ? `. ${reason}` : ""}`);
  return { data: { files }, human: `${lines.join("\n")}\n` };
}

async function runReload({ parsed, cli, workspaceRoot }: Context): Promise<Outcome> {
  const appId = required(parsed, "reload requires an app id");
  await assertFolderTenant(cli, workspaceRoot, appId);
  const record = parsed.wait
    ? await reloadApp(cli, appId)
    : await createReload(cli, appId);
  return { data: record };
}

async function runCheck({ parsed, git, workspaceRoot }: Context): Promise<Outcome> {
  const { apps, findings } = await checkWorkspace(workspaceRoot, {
    app: parsed.positionals[0],
    since: parsed.since,
    git,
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
    data: { apps, findings },
    human: `${[...lines, summary].join("\n")}\n`,
    ...(errors > 0
      ? { exitCode: EXIT.CHECK_FAILED, failure: { code: "CHECK_FAILED", message: summary } }
      : {}),
  };
}

async function runInspect({ parsed, workspaceRoot }: Context): Promise<Outcome> {
  const appDir = required(parsed, "inspect requires an app directory");
  const directory = await resolveInspectDirectory(workspaceRoot, appDir);
  const inspection = await inspectUnbuiltApp(directory);
  return { data: inspection };
}

async function runAutomations({ parsed, cli, workspaceRoot }: Context): Promise<Outcome> {
  if (parsed.subcommand !== "pull") {
    throw new UsageError("automations requires pull [automationId]");
  }
  const automationId = parsed.positionals[0];
  if (!automationId) {
    const summary = await downloadAllAutomations(cli, workspaceRoot);
    return batchResult("Pull automations", summary);
  }
  const fetched = await getAutomation(cli, automationId);
  const result = await downloadAutomation(cli, workspaceRoot, fetched.automation);
  return {
    data: { automation: result.automation, filePath: result.filePath },
  };
}

async function runDataProducts({ parsed, cli, workspaceRoot }: Context): Promise<Outcome> {
  if (parsed.subcommand !== "pull") {
    throw new UsageError("data-products requires pull [productId]");
  }
  await assertDataProductsLicensed(cli);
  const productId = parsed.positionals[0];
  if (!productId) {
    const summary = await downloadAllDataProducts(cli, workspaceRoot);
    return batchResult("Pull data products", summary);
  }
  const product = (await getDataProduct(cli, productId)) ?? {
    id: productId,
    name: productId,
    datasetIds: [],
    apiConsumableDatasetIds: [],
    glossaryIds: [],
  };
  const result = await downloadDataProduct(cli, workspaceRoot, product);
  return {
    data: {
      product: result.product,
      directory: result.directory,
      wroteReadme: result.wroteReadme,
      wroteDocumentation: result.wroteDocumentation,
    },
  };
}

async function runSandbox({ parsed, cli, workspaceRoot }: Context): Promise<Outcome> {
  const target = required(parsed, "sandbox requires an app id or name");
  const { appId } = await resolveSandboxApp(workspaceRoot, target);
  await assertFolderTenant(cli, workspaceRoot, appId);
  const result = await testInPersonalSandbox(cli, workspaceRoot, target, {
    reload: !parsed.noReload,
  });
  return {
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

async function runVerifyData({ parsed, cli, workspaceRoot }: Context): Promise<Outcome> {
  if (parsed.subcommand === "init") {
    return runVerifyDataInit({ parsed, cli, workspaceRoot });
  }

  const reloadTimeoutSec = parsePositiveNumberFlag(parsed.reloadTimeoutSec, "--reload-timeout");
  const debugLimit = parsePositiveIntFlag(parsed.debugLimit, "--debug-limit");

  let report: VerifyDataReport;
  try {
    report = await verifySandboxData(cli, workspaceRoot, {
      appSelector: parsed.positionals[0],
      configPath: parsed.verifyConfig,
      sandboxSpaceId: parsed.sandboxSpaceId,
      baselineAppId: parsed.baselineAppId,
      keepSandbox: parsed.keepSandbox,
      onProgress: (message) => {
        process.stderr.write(`${message}\n`);
      },
      ...(reloadTimeoutSec !== undefined ? { reloadTimeoutSec } : {}),
      ...(parsed.partial ? { partial: true } : {}),
      ...(debugLimit !== undefined ? { debugLimit } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/verify-data timed out after/.test(message)) {
      process.stderr.write(`${message}\n`);
      process.exit(1);
    }
    throw error;
  }

  await writeSummaryOutput(workspaceRoot, report.markdown, parsed.summaryFile);

  const failedApps = report.apps.filter((app) => !app.passed);
  const summaryMessage =
    failedApps.length === 0
      ? `Verified ${report.apps.length} app(s): all checks passed.`
      : `Data verification failed for ${failedApps.map((app) => app.appName).join(", ")} (${failedApps.reduce((sum, app) => sum + app.failures.length, 0)} failure(s)).`;

  return {
    data: report,
    human: report.markdown,
    ...(report.passed
      ? {}
      : {
          exitCode: EXIT.VERIFY_FAILED,
          failure: { code: "VERIFY_FAILED", message: summaryMessage },
        }),
  };
}

const execFileAsync = promisify(execFile);

async function cliGitHubToken(): Promise<string> {
  const fromEnv = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (fromEnv) {
    return fromEnv;
  }
  try {
    const { stdout } = await execFileAsync("gh", ["auth", "token"], {
      timeout: 10_000,
      windowsHide: true,
      env: { ...process.env, GH_PROMPT_DISABLED: "1" },
    });
    if (stdout.trim()) {
      return stdout.trim();
    }
  } catch {
    // The command below reports the missing sign-in.
  }
  throw new UsageError("Sign in to GitHub before sending changes for review.");
}

async function runReview({ workspaceRoot, git }: Context): Promise<Outcome> {
  const token = await cliGitHubToken();
  const sent = await sendForReview({ root: workspaceRoot, token, api: gitHubApi(token), git });
  return { data: sent, human: `Sent for review. ${sent.url}\n` };
}

async function runStatus({ workspaceRoot, git }: Context): Promise<Outcome> {
  const runner = git ?? defaultGitRunner;
  const repo = await readGitHubRepoName(workspaceRoot, runner);
  const draft = await appHasLocalChanges(workspaceRoot, ["apps", "qlik cloud"], runner);
  let status = draft ? "Draft" : "Published";
  let url: string | undefined;
  if (repo) {
    const token = await cliGitHubToken().catch(() => undefined);
    if (token) {
      const api = gitHubApi(token);
      const branch = (await runner(["branch", "--show-current"], workspaceRoot)).stdout.trim();
      url = branch ? await readOpenReviewUrl(repo, branch, api).catch(() => undefined) : undefined;
      if (url) {
        status = "In review";
      } else if (await readPublishFailure(repo, api).catch(() => undefined)) {
        status = "Failed";
      }
    }
  }
  const data = { status, ...(url ? { url } : {}), ...(repo ? { github: repo } : {}) };
  return { data, human: `${status}${url ? ` ${url}` : ""}\n` };
}

async function runVerifyDataInit({ parsed, cli, workspaceRoot }: Context): Promise<Outcome> {
  if (parsed.force && parsed.merge) {
    throw new UsageError("Cannot combine --force and --merge");
  }
  const tolerancePct = parseNonNegativeNumberFlag(parsed.tolerancePct, "--tolerance-pct");
  const fromWorkspace =
    parsed.fromWorkspace || (parsed.spaces.length === 0 && parsed.apps.length === 0);

  const result = await initVerifyConfig(cli, workspaceRoot, {
    spaceIds: parsed.spaces,
    appIds: parsed.apps,
    fromWorkspace,
    ...(tolerancePct !== undefined ? { tolerancePct } : {}),
    outputPath: parsed.output,
    force: parsed.force,
    merge: parsed.merge,
    sandboxSpaceId: parsed.sandboxSpaceId,
    baselineAppId: parsed.baselineAppId,
  });

  return {
    data: {
      outputPath: result.outputPath,
      absolutePath: result.absolutePath,
      mode: result.mode,
      tolerancePct: result.tolerancePct,
      apps: result.apps,
      totalMeasures: result.totalMeasures,
      totalTables: result.totalTables,
      warnings: result.warnings,
      config: result.config,
    },
    human: formatInitSummary(result),
  };
}

async function writeSummaryOutput(
  workspaceRoot: string,
  markdown: string,
  summaryFile?: string,
): Promise<void> {
  const githubStepSummary = process.env.GITHUB_STEP_SUMMARY?.trim() || undefined;
  const target = summaryFile ?? githubStepSummary;
  if (!target) {
    return;
  }
  const absolutePath = resolve(workspaceRoot, target);
  await mkdir(dirname(absolutePath), { recursive: true });
  if (!summaryFile || (githubStepSummary && absolutePath === resolve(workspaceRoot, githubStepSummary))) {
    await appendFile(absolutePath, `${markdown}\n`, "utf8");
  } else {
    await writeFile(absolutePath, markdown, "utf8");
  }
}

function parseNonNegativeNumberFlag(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new UsageError(`${flag} must be a non-negative number`);
  }
  return value;
}

function parsePositiveNumberFlag(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new UsageError(`${flag} must be a positive number`);
  }
  return value;
}

function parsePositiveIntFlag(raw: string | undefined, flag: string): number | undefined {
  const value = parsePositiveNumberFlag(raw, flag);
  if (value !== undefined && !Number.isInteger(value)) {
    throw new UsageError(`${flag} must be a positive integer`);
  }
  return value;
}

async function assertDataProductsLicensed(cli: CliExecutor): Promise<void> {
  const available = await detectDataProductsCapability(cli);
  if (!available) {
    throw new DataProductsUnlicensedError();
  }
}

function batchResult(title: string, summary: BatchSummary): Outcome {
  return {
    data: summary,
    human: `${formatBatchSummary(title, summary)}\n`,
    exitCode: summary.failed.length > 0 ? 1 : 0,
  };
}
