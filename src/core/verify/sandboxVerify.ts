import { randomBytes } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { logLines, reloadApp, type ReloadOptions } from "../build/reload";
import { safeBuild } from "../build/safeBuild";
import {
  appCreateArgs,
  appDataMetadataArgs,
  appEvalArgs,
  appMetaArgs,
  appReloadArgs,
  appRemoveArgs,
  appScriptSetArgs,
} from "../cli/commands";
import { combinedOutput, runChecked } from "../cli/runner";
import {
  AccessDeniedError,
  CliCommandError,
  errorMessage,
  ReloadFailedError,
  VerifyConfigError,
} from "../errors";
import { discoverDownloadedApps } from "../layout/manifest";
import { relativeWorkspacePath, toPosixPath } from "../layout/paths";
import { isAccessDeniedResult } from "../parsers/access";
import { parseApp, parseAppId } from "../parsers/apps";
import { parseDataModelMetadata, type DataModelMetadata } from "../parsers/dataModel";
import { parseEvalOutput, type EvalValue } from "../parsers/eval";
import type { CliExecutor, DownloadedApp } from "../types";
import { evaluateMeasureAssertion, evaluateModelHealth } from "./checks";
import { loadVerifyConfig, type AppVerifyConfig, type LoadedVerifyConfig } from "./config";
import { copyScriptDataFiles, type CopiedDataFile, type SkippedDataFile } from "./dataFiles";
import { openEngineEvalSession, type EngineEvalSession } from "./engineEval";
import {
  formatVerifySummaryMarkdown,
  type AppVerifyResult,
  type ReloadVerificationResult,
  type VerifyDataReport,
} from "./summary";
import { expandDollarSignExpressions, loadAppVariableValues } from "./variables";

export interface VerifyDataOptions {
  /** Positional app selector (appId, appName, or path) to verify one app. */
  appSelector?: string;
  /** Path to verification config JSON (defaults to qlik-forge.verify.json). */
  configPath?: string;
  /** Override sandbox space ID (else QLIK_SANDBOX_SPACE_ID, else config, else personal). */
  sandboxSpaceId?: string;
  /** Override baseline app ID (else QLIK_BASELINE_APP_ID, else config). */
  baselineAppId?: string;
  /** Keep the temporary sandbox app after verification instead of deleting it. */
  keepSandbox?: boolean;
  /** Override reload timeout in seconds. */
  reloadTimeoutSec?: number;
  /** Override partial reload mode. */
  partial?: boolean;
  /** Override interactive debug row limit. */
  debugLimit?: number;
  /** Environment variables source (defaults to process.env). */
  env?: NodeJS.ProcessEnv;
  /** Reload polling options (primarily for tests). */
  reloadOptions?: Pick<ReloadOptions, "pollIntervalMs" | "sleep">;
  onProgress?: (message: string) => void;
  /** Test override for KPI evaluation. */
  evaluateMeasure?: (appId: string, expression: string) => Promise<EvalValue>;
}

export async function verifySandboxData(
  cli: CliExecutor,
  workspaceRoot: string,
  options: VerifyDataOptions = {},
): Promise<VerifyDataReport> {
  const loaded = await loadVerifyConfig(workspaceRoot, options.configPath);
  const env = options.env ?? process.env;
  const downloadedApps = await discoverDownloadedApps(workspaceRoot);
  const targets = selectVerifyTargets(loaded, workspaceRoot, downloadedApps, options.appSelector);

  const results: AppVerifyResult[] = [];
  for (const { app, config } of targets) {
    const effective = applyOverrides(config, options, env);
    const appResult = await verifySingleApp(cli, workspaceRoot, app, effective, options);
    results.push(appResult);
  }

  const passed = results.every((result) => result.passed);
  const baseReport = {
    passed,
    configPath: loaded.configPath,
    apps: results,
  };
  return {
    ...baseReport,
    markdown: formatVerifySummaryMarkdown(baseReport),
  };
}

interface ResolvedTarget {
  app: DownloadedApp;
  config: AppVerifyConfig;
}

function selectVerifyTargets(
  loaded: LoadedVerifyConfig,
  workspaceRoot: string,
  downloadedApps: DownloadedApp[],
  cliSelector?: string,
): ResolvedTarget[] {
  if (cliSelector) {
    const matchedConfig =
      loaded.apps.find((entry) => entry.app && matchesAppToken(workspaceRoot, downloadedApps, entry.app, cliSelector)) ??
      (loaded.apps.length === 1 ? loaded.apps[0] : undefined);
    if (!matchedConfig) {
      throw new VerifyConfigError(
        loaded.configPath,
        `No verification config entry matches "${cliSelector}".`,
      );
    }
    const app = resolveLocalApp(workspaceRoot, downloadedApps, cliSelector, loaded.configPath);
    return [{ app, config: matchedConfig }];
  }

  return loaded.apps.map((entry) => ({
    app: resolveLocalApp(workspaceRoot, downloadedApps, entry.app, loaded.configPath),
    config: entry,
  }));
}

function matchesAppToken(
  workspaceRoot: string,
  downloadedApps: DownloadedApp[],
  configured: string,
  selector: string,
): boolean {
  if (configured === selector) {
    return true;
  }
  const fromConfig = findLocalApp(workspaceRoot, downloadedApps, configured);
  const fromSelector = findLocalApp(workspaceRoot, downloadedApps, selector);
  return Boolean(fromConfig && fromSelector && fromConfig.srcPath === fromSelector.srcPath);
}

function resolveLocalApp(
  workspaceRoot: string,
  downloadedApps: DownloadedApp[],
  selector: string | undefined,
  configPath: string,
): DownloadedApp {
  if (!selector) {
    if (downloadedApps.length === 1) {
      return downloadedApps[0]!;
    }
    if (downloadedApps.length === 0) {
      throw new VerifyConfigError(
        configPath,
        "No downloaded apps found in workspace. Unbuild an app first or ensure apps/<App>/src exists.",
      );
    }
    throw new VerifyConfigError(
      configPath,
      `Multiple apps exist in workspace (${downloadedApps.map((a) => a.appName).join(", ")}). Specify "app" in ${configPath} or pass an app name/id on the command line.`,
    );
  }

  const found = findLocalApp(workspaceRoot, downloadedApps, selector);
  if (!found) {
    throw new VerifyConfigError(
      configPath,
      `Could not find local app matching "${selector}" in .qlik-forge/manifest.json or apps/.`,
    );
  }
  return found;
}

function findLocalApp(
  workspaceRoot: string,
  apps: DownloadedApp[],
  selector: string,
): DownloadedApp | undefined {
  const byId = apps.find((app) => app.appId && app.appId === selector);
  if (byId) {
    return byId;
  }
  const normalized = toPosixPath(
    selector.startsWith(workspaceRoot) ? relativeWorkspacePath(workspaceRoot, selector) : selector,
  ).replace(/^\.\//, "");
  const byPath = apps.find(
    (app) =>
      normalized === app.srcPath ||
      normalized === app.scriptPath ||
      normalized.endsWith(`/${app.srcPath}`) ||
      normalized.endsWith(`/${app.scriptPath}`),
  );
  if (byPath) {
    return byPath;
  }
  const byName = apps.filter((app) => app.appName === selector);
  if (byName.length > 1) {
    throw new Error(
      `More than one local app is named "${selector}". Pass its appId: ${byName.map((a) => a.appId || a.srcPath).join(", ")}`,
    );
  }
  return byName[0];
}

function applyOverrides(
  config: AppVerifyConfig,
  options: VerifyDataOptions,
  env: NodeJS.ProcessEnv,
): AppVerifyConfig {
  const envSpace = env.QLIK_SANDBOX_SPACE_ID?.trim() || undefined;
  const envBaseline = env.QLIK_BASELINE_APP_ID?.trim() || undefined;
  return {
    ...config,
    sandboxSpaceId: options.sandboxSpaceId ?? envSpace ?? config.sandboxSpaceId,
    baselineAppId: options.baselineAppId ?? envBaseline ?? config.baselineAppId,
    reloadTimeoutSec: options.reloadTimeoutSec ?? config.reloadTimeoutSec,
    partial: options.partial ?? config.partial,
    debugLimit: options.debugLimit ?? config.debugLimit,
  };
}

async function verifySingleApp(
  cli: CliExecutor,
  workspaceRoot: string,
  app: DownloadedApp,
  config: AppVerifyConfig,
  options: VerifyDataOptions,
): Promise<AppVerifyResult> {
  const sandboxAppName = makeTempSandboxName(app.appName);
  options.onProgress?.(`Creating temporary sandbox app ${sandboxAppName}`);
  const created = await runChecked(
    cli,
    "qlik app create",
    appCreateArgs(sandboxAppName, config.sandboxSpaceId),
    30_000,
  );
  const sandboxAppId =
    parseAppId(created.stdout || created.stderr) ?? parseApp(created.stdout || created.stderr)?.id;
  if (!sandboxAppId) {
    throw new CliCommandError("qlik app create", "Could not parse the temporary sandbox app id.");
  }

  let scriptPushed = false;
  let objectsBuilt = false;
  let reload: ReloadVerificationResult = {
    passed: false,
    status: "NOT_STARTED",
    mode: config.debugLimit ? "interactive-debug" : "cloud",
    log: [],
  };
  let modelHealth: AppVerifyResult["modelHealth"];
  const measures: AppVerifyResult["measures"] = [];
  const failures: string[] = [];
  let sandboxCleanedUp = false;
  let cleanupError: string | undefined;
  const sandboxKept = Boolean(options.keepSandbox);
  let dataFilesCopied: CopiedDataFile[] = [];
  let dataFilesSkipped: SkippedDataFile[] = [];
  let evaluationErrorCount = 0;
  const engineSessions: EngineEvalSession[] = [];

  try {
    const scriptPath = join(workspaceRoot, app.scriptPath);
    let scriptText = "";
    if (await pathExists(scriptPath)) {
      scriptText = await readFile(scriptPath, "utf8");
      if (!scriptText.trim()) {
        throw new CliCommandError("qlik app script set", `Refusing to push empty load script: ${app.scriptPath}`);
      }
      options.onProgress?.(`Pushing load script to ${sandboxAppName}`);
      await pushSandboxScript(cli, sandboxAppId, scriptPath);
      scriptPushed = true;
    }

    const srcDirectory = join(workspaceRoot, app.srcPath);
    if (await pathExists(srcDirectory)) {
      options.onProgress?.(`Building app objects into ${sandboxAppName}`);
      await safeBuild(cli, {
        appId: sandboxAppId,
        directory: srcDirectory,
      });
      objectsBuilt = true;
    }

    if (scriptText) {
      options.onProgress?.(`Copying DataFiles referenced by ${app.appName}`);
      const dataFiles = await copyScriptDataFiles(cli, {
        script: scriptText,
        baselineAppId: config.baselineAppId ?? app.appId,
        sandboxSpaceId: config.sandboxSpaceId,
        onProgress: options.onProgress,
      });
      dataFilesCopied = dataFiles.copied;
      dataFilesSkipped = dataFiles.skipped;
    }

    options.onProgress?.(`Reloading ${sandboxAppName}`);
    reload = await runSandboxReload(cli, sandboxAppId, config, options.reloadOptions);
    if (!reload.passed) {
      failures.push(
        `Reload ended with status ${reload.status}${reload.errorMessage ? `: ${reload.errorMessage}` : "."}`,
      );
    } else {
      options.onProgress?.(`Checking data model health for ${sandboxAppName}`);
      const metadata = await fetchDataModelMetadata(cli, sandboxAppId);
      modelHealth = evaluateModelHealth(metadata, config.modelHealth);
      for (const check of modelHealth.checks) {
        if (!check.passed) {
          failures.push(`Model health [${check.id}]: ${check.details}`);
        }
      }

      if (config.measures.length > 0) {
        options.onProgress?.(`Evaluating ${config.measures.length} measure(s)`);
        const sandboxEngine = options.evaluateMeasure
          ? undefined
          : await openEngineEvalSession(sandboxAppId, options.env ?? process.env);
        const baselineEngine =
          !options.evaluateMeasure && config.baselineAppId
            ? await openEngineEvalSession(config.baselineAppId, options.env ?? process.env)
            : undefined;
        if (sandboxEngine) engineSessions.push(sandboxEngine);
        if (baselineEngine) engineSessions.push(baselineEngine);

        for (const measureConfig of config.measures) {
          const sandboxEval = await evalMeasure(
            cli,
            sandboxAppId,
            measureConfig.expression,
            options,
            sandboxEngine,
          );
          const baselineEval = config.baselineAppId
            ? await evalMeasure(cli, config.baselineAppId, measureConfig.expression, options, baselineEngine)
            : undefined;
          const result = evaluateMeasureAssertion(measureConfig, sandboxEval, baselineEval);
          measures.push(result);
          if (result.status === "EVAL_ERROR") {
            evaluationErrorCount += 1;
          }
          for (const reason of result.failures) {
            failures.push(`Measure "${result.name}": ${reason}`);
          }
        }
      }
    }
  } finally {
    await Promise.all(engineSessions.map((session) => session.close().catch(() => undefined)));
    if (!sandboxKept) {
      options.onProgress?.(`Cleaning up temporary sandbox app ${sandboxAppId}`);
      try {
        const removed = await cli.run(appRemoveArgs(sandboxAppId), { timeoutMs: 30_000 });
        if (removed.exitCode === 0) {
          sandboxCleanedUp = true;
        } else {
          cleanupError = combinedOutput(removed) || `exit ${removed.exitCode}`;
        }
      } catch (error) {
        cleanupError = errorMessage(error);
      }
    }
  }

  if (!sandboxKept && !sandboxCleanedUp && cleanupError) {
    failures.push(`Failed to delete temporary sandbox app ${sandboxAppId}: ${cleanupError}`);
  }

  return {
    appName: app.appName,
    ...(app.appId ? { appId: app.appId } : {}),
    sandboxAppId,
    sandboxAppName,
    ...(config.sandboxSpaceId ? { sandboxSpaceId: config.sandboxSpaceId } : {}),
    ...(config.baselineAppId ? { baselineAppId: config.baselineAppId } : {}),
    sandboxCleanedUp,
    sandboxKept,
    ...(cleanupError ? { cleanupError } : {}),
    scriptPushed,
    objectsBuilt,
    passed: failures.length === 0,
    reload,
    ...(modelHealth ? { modelHealth } : {}),
    measures,
    ...(dataFilesCopied.length > 0 ? { dataFilesCopied } : {}),
    ...(dataFilesSkipped.length > 0 ? { dataFilesSkipped } : {}),
    ...(evaluationErrorCount > 0 ? { evaluationErrorCount } : {}),
    failures,
  };
}

function makeTempSandboxName(appName: string): string {
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const suffix = randomBytes(2).toString("hex");
  return `[Verify] ${appName} (${stamp}-${suffix})`;
}

async function pushSandboxScript(cli: CliExecutor, appId: string, scriptPath: string): Promise<void> {
  const result = await cli.run(appScriptSetArgs(appId, scriptPath), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(result.stdout, result.stderr, result.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(result));
  }
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app script set", combinedOutput(result) || `exit ${result.exitCode}`);
  }
}

async function runSandboxReload(
  cli: CliExecutor,
  appId: string,
  config: AppVerifyConfig,
  reloadOptions?: Pick<ReloadOptions, "pollIntervalMs" | "sleep">,
): Promise<ReloadVerificationResult> {
  const timeoutMs = config.reloadTimeoutSec * 1000;

  if (config.debugLimit !== undefined) {
    const result = await cli.run(
      appReloadArgs(appId, { limit: config.debugLimit, partial: config.partial }),
      { timeoutMs },
    );
    const log = logLines(combinedOutput(result));
    if (result.exitCode !== 0) {
      return {
        passed: false,
        status: "FAILED",
        mode: "interactive-debug",
        errorMessage: log.at(-1) ?? `exit ${result.exitCode}`,
        log,
      };
    }
    return {
      passed: true,
      status: "SUCCEEDED",
      mode: "interactive-debug",
      log,
    };
  }

  try {
    const record = await reloadApp(cli, appId, {
      timeoutMs,
      partial: config.partial,
      pollIntervalMs: reloadOptions?.pollIntervalMs,
      sleep: reloadOptions?.sleep,
    });
    return {
      passed: true,
      status: record.status,
      mode: "cloud",
      log: logLines(record.log),
    };
  } catch (error) {
    if (error instanceof ReloadFailedError) {
      return {
        passed: false,
        status: error.record.status,
        mode: "cloud",
        errorMessage: error.record.errorMessage,
        log: error.logLines,
      };
    }
    throw error;
  }
}

async function fetchDataModelMetadata(
  cli: CliExecutor,
  appId: string,
): Promise<DataModelMetadata> {
  const restResult = await cli.run(appDataMetadataArgs(appId), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(restResult.stdout, restResult.stderr, restResult.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(restResult));
  }
  if (restResult.exitCode === 0) {
    const parsed = parseDataModelMetadata(restResult.stdout || restResult.stderr);
    if (parsed && parsed.tables.length > 0) {
      return parsed;
    }
  }

  // Fallback to Engine `qlik app meta` when REST data metadata is empty or unavailable.
  const metaResult = await cli.run(appMetaArgs(appId), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(metaResult.stdout, metaResult.stderr, metaResult.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(metaResult));
  }
  if (metaResult.exitCode === 0) {
    const parsed = parseDataModelMetadata(metaResult.stdout || metaResult.stderr);
    if (parsed) {
      return parsed;
    }
  }

  if (restResult.exitCode === 0) {
    return parseDataModelMetadata(restResult.stdout || restResult.stderr) ?? { tables: [], fields: [] };
  }

  throw new CliCommandError(
    "qlik app data metadata",
    combinedOutput(restResult) || combinedOutput(metaResult) || `exit ${restResult.exitCode}`,
  );
}

async function evalMeasure(
  cli: CliExecutor,
  appId: string,
  expression: string,
  options: VerifyDataOptions,
  engine?: EngineEvalSession,
): Promise<EvalValue> {
  if (options.evaluateMeasure) {
    try {
      return await options.evaluateMeasure(appId, expression);
    } catch (error) {
      return { numeric: null, evaluationError: errorMessage(error) };
    }
  }

  if (engine) {
    try {
      return await engine.evalMeasure(expression);
    } catch (error) {
      return { numeric: null, evaluationError: errorMessage(error) };
    }
  }

  let resolved = expression;
  if (expression.includes("$(")) {
    const values = await loadAppVariableValues(cli, appId);
    resolved = expandDollarSignExpressions(expression, values);
  }

  const result = await cli.run(appEvalArgs(appId, resolved), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(result.stdout, result.stderr, result.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(result));
  }
  const output = combinedOutput(result);
  if (result.exitCode !== 0 || /panic:|index out of range/i.test(output)) {
    return {
      numeric: null,
      evaluationError: `qlik app eval failed: ${summarizeEvalCrash(output) || `exit ${result.exitCode}`}`,
    };
  }
  return parseEvalOutput(result.stdout || result.stderr, resolved);
}

function summarizeEvalCrash(output: string): string {
  const panic = output.match(/panic:[^\n]+/);
  if (panic) {
    return panic[0]!;
  }
  return output.split(/\r?\n/).find((line) => line.trim()) ?? output;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
