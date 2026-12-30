import { randomBytes } from "node:crypto";
import { access, cp, mkdtemp, readdir, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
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
  appTablesArgs,
} from "../cli/commands";
import { formatRedactedCliInvocation } from "../cli/redact";
import { combinedOutput, runChecked } from "../cli/runner";
import {
  AccessDeniedError,
  CliCommandError,
  errorMessage,
  ReloadFailedError,
  VerifyConfigError,
} from "../errors";
import { discoverDownloadedApps } from "../layout/manifest";
import { FORBIDDEN_SRC_FILES, relativeWorkspacePath, toPosixPath } from "../layout/paths";
import { isAccessDeniedResult } from "../parsers/access";
import { parseApp, parseAppId } from "../parsers/apps";
import { parseDataModelMetadata, type DataModelMetadata } from "../parsers/dataModel";
import { parseEvalOutput, parseEvalRows, type EvalRow, type EvalValue } from "../parsers/eval";
import type { CliExecutor, DownloadedApp } from "../types";
import {
  evaluateAnchorAssertion,
  evaluateDimensionRows,
  evaluateMeasureAssertion,
  evaluateModelHealth,
} from "./checks";
import {
  DEFAULT_DIMENSION_CAP,
  DEFAULT_VERIFY_TIMEOUT_SEC,
  loadVerifyConfig,
  type AnchorAssertionConfig,
  type AppVerifyConfig,
  type LoadedVerifyConfig,
  type MeasureAssertionConfig,
} from "./config";
import { copyScriptDataFiles, type CopiedDataFile, type SkippedDataFile } from "./dataFiles";
import {
  mergeSelections,
  notCheckedReason,
  resolveVerifyContext,
  type VerifyEvalContext,
} from "./context";
import {
  applyDeclaredAnchorChange,
  applyDeclaredMeasureChange,
  loadVerifyChangeDeclaration,
} from "./changes";
import {
  openEngineEvalSession,
  type EngineEvalOptions,
  type EngineEvalSession,
  type EngineVariable,
} from "./engineEval";
import {
  formatVerifySummaryMarkdown,
  type AppVerifyResult,
  type ReloadVerificationResult,
  type VerifyDataReport,
} from "./summary";
import {
  copyVariablesToSandbox,
  expandDollarSignExpressions,
  expressionNeedsVariableValues,
  loadAppVariableDefinitions,
  loadAppVariableValues,
  namedVariableRefs,
  readLocalSrcVariables,
  scriptDependsOnVariables,
  type CopiedVariable,
} from "./variables";

export interface VerifyDataOptions {
  /** Positional app selector (appId, appName, or path) to verify one app. */
  appSelector?: string;
  /** Path to verification config JSON (defaults to hypersmith.verify.json). */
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
  /** Fail the whole command if it is still running after this many seconds. */
  verifyTimeoutSec?: number;
  /** Environment variables source (defaults to process.env). */
  env?: NodeJS.ProcessEnv;
  /** Reload polling options (primarily for tests). */
  reloadOptions?: Pick<ReloadOptions, "pollIntervalMs" | "sleep">;
  onProgress?: (message: string) => void;
  /** Test override for KPI evaluation. */
  evaluateMeasure?: (
    appId: string,
    expression: string,
    options?: EngineEvalOptions,
  ) => Promise<EvalValue>;
  evaluateMeasureRows?: (
    appId: string,
    expression: string,
    options?: EngineEvalOptions,
  ) => Promise<EvalRow[]>;
  /** Pull request base commit. An unchanged verify-changes file is ignored. */
  changesBaseSha?: string;
}

const sandboxesPendingCleanup = new WeakMap<CliExecutor, Set<string>>();

export async function verifySandboxData(
  cli: CliExecutor,
  workspaceRoot: string,
  options: VerifyDataOptions = {},
): Promise<VerifyDataReport> {
  const timeoutSec = options.verifyTimeoutSec ?? DEFAULT_VERIFY_TIMEOUT_SEC;
  return await withVerifyTimeout(runVerifySandboxData(cli, workspaceRoot, options), timeoutSec, async () => {
    if (!options.keepSandbox) {
      await cleanupRememberedSandboxes(cli, options.onProgress);
    }
  });
}

async function runVerifySandboxData(
  cli: CliExecutor,
  workspaceRoot: string,
  options: VerifyDataOptions,
): Promise<VerifyDataReport> {
  const tracedCli = withCliProgress(cli, options.onProgress);
  const loaded = await loadVerifyConfig(workspaceRoot, options.configPath);
  const envForDeclaration = options.env ?? process.env;
  const declaration = await loadVerifyChangeDeclaration(workspaceRoot, {
    baseSha: options.changesBaseSha ?? envForDeclaration.VERIFY_CHANGES_BASE_SHA,
    declarationId:
      envForDeclaration.VERIFY_CHANGES_ID ??
      envForDeclaration.GITHUB_PR_NUMBER ??
      envForDeclaration.VERIFY_CHANGES_PR,
  });
  if (declaration?.ignoredReason) {
    options.onProgress?.(declaration.ignoredReason);
  } else if (declaration) {
    options.onProgress?.(
      `Declared changes from ${declaration.sourcePath}: ${declaration.measures.length} measure(s), ${declaration.anchors.length} anchor(s).`,
    );
  }
  const declaredMeasures = new Set(declaration?.ignoredReason ? [] : (declaration?.measures ?? []));
  const declaredAnchors = new Set(declaration?.ignoredReason ? [] : (declaration?.anchors ?? []));
  const env = options.env ?? process.env;
  const downloadedApps = await discoverDownloadedApps(workspaceRoot);
  const targets = selectVerifyTargets(loaded, workspaceRoot, downloadedApps, options.appSelector);

  const results: AppVerifyResult[] = [];
  for (const { app, config } of targets) {
    const effective = applyOverrides(config, options, env);
    const appResult = await verifySingleApp(
      tracedCli,
      workspaceRoot,
      app,
      effective,
      options,
      declaredMeasures,
      declaredAnchors,
      declaration,
    );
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

function withCliProgress(
  cli: CliExecutor,
  onProgress?: (message: string) => void,
): CliExecutor {
  if (!onProgress) {
    return cli;
  }
  return {
    run: async (args, runOptions) => {
      onProgress(formatRedactedCliInvocation(args));
      return cli.run(args, runOptions);
    },
  };
}

async function withVerifyTimeout<T>(
  work: Promise<T>,
  timeoutSec: number,
  onTimeout?: () => Promise<void>,
): Promise<T> {
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
    return work;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(
            new Error(
              `verify-data timed out after ${timeoutSec}s while waiting for Qlik Engine or qlik-cli.`,
            ),
          );
        }, timeoutSec * 1000);
      }),
    ]);
  } catch (error) {
    if (timedOut && onTimeout) {
      await onTimeout().catch(() => undefined);
    }
    throw error;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function rememberSandbox(cli: CliExecutor, appId: string): void {
  let pending = sandboxesPendingCleanup.get(cli);
  if (!pending) {
    pending = new Set();
    sandboxesPendingCleanup.set(cli, pending);
  }
  pending.add(appId);
}

function forgetSandbox(cli: CliExecutor, appId: string): void {
  sandboxesPendingCleanup.get(cli)?.delete(appId);
}

async function cleanupRememberedSandboxes(
  cli: CliExecutor,
  onProgress?: (message: string) => void,
): Promise<void> {
  const pending = [...(sandboxesPendingCleanup.get(cli) ?? [])];
  for (const appId of pending) {
    onProgress?.(`Cleaning up temporary sandbox app ${appId}`);
    try {
      await cli.run(appRemoveArgs(appId), { timeoutMs: 30_000 });
    } catch {
      // The workflow always() step is the last resort if this delete cannot finish.
    }
    forgetSandbox(cli, appId);
  }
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
      `Could not find local app matching "${selector}" in manifest.json or apps/.`,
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
  declaredMeasures: ReadonlySet<string> = new Set(),
  declaredAnchors: ReadonlySet<string> = new Set(),
  declaration?: { sourcePath: string; ignoredReason?: string; measures: string[]; anchors: string[] },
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
  rememberSandbox(cli, sandboxAppId);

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
  const anchors: NonNullable<AppVerifyResult["anchors"]> = [];
  const failures: string[] = [];
  let copiedVariables: CopiedVariable[] = [];
  let sandboxCleanedUp = false;
  let cleanupError: string | undefined;
  const sandboxKept = Boolean(options.keepSandbox);
  let dataFilesCopied: CopiedDataFile[] = [];
  let dataFilesSkipped: SkippedDataFile[] = [];
  let evaluationErrorCount = 0;
  let evalContext: VerifyEvalContext | undefined;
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
    const localVariables = (await pathExists(srcDirectory))
      ? await readLocalSrcVariables(srcDirectory)
      : [];
    if (await pathExists(srcDirectory)) {
      options.onProgress?.(`Building app objects into ${sandboxAppName}`);
      await buildSandboxObjects(cli, sandboxAppId, srcDirectory, options);
      objectsBuilt = true;
    }

    const baselineVariables =
      localVariables.length === 0 && config.baselineAppId
        ? await loadAppVariableDefinitions(cli, config.baselineAppId)
        : [];
    const variablesToCopy = localVariables.length > 0 ? localVariables : baselineVariables;
    const variableSource: CopiedVariable["source"] = localVariables.length > 0 ? "src" : "baseline";
    if (variablesToCopy.length > 0 && scriptDependsOnVariables(scriptText, variablesToCopy)) {
      options.onProgress?.(`Copying ${variablesToCopy.length} app variable(s) into ${sandboxAppName} before reload`);
      const names = await copyVariablesToSandbox(cli, sandboxAppId, variablesToCopy);
      copiedVariables = names.map((name) => ({ name, source: variableSource }));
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
      let metadata: DataModelMetadata;
      try {
        metadata = await fetchDataModelMetadata(
          cli,
          sandboxAppId,
          options.env ?? process.env,
          undefined,
          options.onProgress,
        );
        modelHealth = evaluateModelHealth(metadata, config.modelHealth);
        for (const check of modelHealth.checks) {
          if (!check.passed) {
            failures.push(`Model health [${check.id}]: ${check.details}`);
          }
        }
      } catch (error) {
        if (error instanceof AccessDeniedError) {
          throw error;
        }
        metadata = { tables: [], fields: [] };
        failures.push(`Model health: ${errorMessage(error)}`);
      }

      if (variablesToCopy.length > 0 && copiedVariables.length === 0) {
        options.onProgress?.(`Copying ${variablesToCopy.length} app variable(s) into ${sandboxAppName}`);
        const names = await copyVariablesToSandbox(cli, sandboxAppId, variablesToCopy);
        copiedVariables = names.map((name) => ({ name, source: variableSource }));
      } else if (variablesToCopy.length > 0) {
        // Reload recreates script SET/LET variables; copy again so UI variables stay available for KPI eval.
        const names = await copyVariablesToSandbox(cli, sandboxAppId, variablesToCopy);
        copiedVariables = names.map((name) => ({ name, source: variableSource }));
      }

      const sandboxEngine =
        options.evaluateMeasure || options.evaluateMeasureRows
          ? undefined
          : await openEngineSessionWithData(sandboxAppId, options.env ?? process.env, options.onProgress);
      const baselineEngine =
        !options.evaluateMeasure && !options.evaluateMeasureRows && config.baselineAppId
          ? await openEngineSessionWithData(config.baselineAppId, options.env ?? process.env, options.onProgress)
          : undefined;
      if (sandboxEngine) engineSessions.push(sandboxEngine);
      if (baselineEngine) engineSessions.push(baselineEngine);

      const baselineMetadata = config.baselineAppId
        ? await fetchDataModelMetadata(
            cli,
            config.baselineAppId,
            options.env ?? process.env,
            baselineEngine,
            options.onProgress,
          ).catch((error) => {
            if (error instanceof AccessDeniedError) {
              throw error;
            }
            return undefined;
          })
        : undefined;

      if (config.anchors.length > 0) {
        options.onProgress?.(`Checking ${config.anchors.length} anchor(s)`);
        for (const anchor of config.anchors) {
          const evaluated = await evaluateAnchor(
            cli,
            sandboxAppId,
            metadata,
            baselineMetadata,
            anchor,
            config,
            options,
            sandboxEngine,
            baselineEngine,
          );
          const result = applyDeclaredAnchorChange(evaluated, declaredAnchors);
          anchors.push(result);
          if (result.status === "EVAL_ERROR") {
            evaluationErrorCount += 1;
          }
          if (result.status === "EXPECTED_CHANGE") {
            continue;
          }
          for (const reason of result.failures) {
            failures.push(`Anchor "${result.name}": ${reason}`);
          }
        }
      }

      if (config.measures.length > 0) {
        options.onProgress?.(`Evaluating ${config.measures.length} measure(s)`);
        evalContext = await resolveVerifyContext({
          cli,
          appId: config.baselineAppId ?? sandboxAppId,
          metadata: baselineMetadata ?? metadata,
          configuredSelections: config.defaultSelections,
          configuredBookmark: config.defaultBookmark,
          engine: baselineEngine ?? sandboxEngine,
        });
        options.onProgress?.(`KPI context: ${evalContext.description}`);
        if (sandboxEngine) {
          await sandboxEngine.setContext({
            ...(evalContext.bookmarkId ? { bookmarkId: evalContext.bookmarkId } : {}),
            ...(Object.keys(evalContext.selections).length > 0 ? { selections: evalContext.selections } : {}),
          });
        }
        if (baselineEngine) {
          await baselineEngine.setContext({
            ...(evalContext.bookmarkId ? { bookmarkId: evalContext.bookmarkId } : {}),
            ...(Object.keys(evalContext.selections).length > 0 ? { selections: evalContext.selections } : {}),
          });
        }
        const contextFailure = await confirmAndLogEvalContext({
          evalContext,
          measures: config.measures,
          sandboxEngine,
          baselineEngine,
          onProgress: options.onProgress,
          diagnostics: verifyDiagnosticsEnabled(options.env ?? process.env),
        });
        if (contextFailure) {
          failures.push(contextFailure);
        }
        for (const measureConfig of config.measures) {
          const evaluated = await evaluateConfiguredMeasure(
            cli,
            sandboxAppId,
            measureConfig,
            config,
            options,
            sandboxEngine,
            baselineEngine,
            evalContext,
          );
          const result = applyDeclaredMeasureChange(evaluated, declaredMeasures);
          measures.push(result);
          if (result.status === "EVAL_ERROR") {
            evaluationErrorCount += 1;
          }
          if (result.status === "EXPECTED_CHANGE") {
            continue;
          }
          if (result.status === "NOT_CHECKED" && !config.failOnNotChecked) {
            continue;
          }
          for (const reason of result.failures) {
            failures.push(`Measure "${result.name}": ${reason}`);
          }
        }
      }

      const knownMeasures = new Set(config.measures.map((measure) => measure.name));
      const knownAnchors = new Set(config.anchors.map((anchor) => anchor.name));
      for (const name of declaredMeasures) {
        if (!knownMeasures.has(name)) {
          failures.push(`Declared measure "${name}" is not in the verification config.`);
        }
      }
      for (const name of declaredAnchors) {
        if (!knownAnchors.has(name)) {
          failures.push(`Declared anchor "${name}" is not in the verification config.`);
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
    if (sandboxKept || sandboxCleanedUp) {
      forgetSandbox(cli, sandboxAppId);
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
    ...(anchors.length > 0 ? { anchors } : {}),
    ...(copiedVariables.length > 0 ? { copiedVariables } : {}),
    ...(dataFilesCopied.length > 0 ? { dataFilesCopied } : {}),
    ...(dataFilesSkipped.length > 0 ? { dataFilesSkipped } : {}),
    ...(evaluationErrorCount > 0 ? { evaluationErrorCount } : {}),
    notCheckedCount: measures.filter((measure) => measure.status === "NOT_CHECKED").length,
    checkedMeasureCount: measures.filter((measure) => measure.status !== "NOT_CHECKED").length,
    ...(evalContext ? { evalContext: evalContext.description } : {}),
    ...(declaration && !declaration.ignoredReason
      ? {
          declaredChanges: {
            sourcePath: declaration.sourcePath,
            measures: declaration.measures,
            anchors: declaration.anchors,
          },
        }
      : {}),
    ...(declaration?.ignoredReason ? { declaredChangesIgnored: declaration.ignoredReason } : {}),
    failures,
  };
}

async function confirmAndLogEvalContext(options: {
  evalContext: VerifyEvalContext;
  measures: Array<{ name?: string; expression: string }>;
  sandboxEngine?: EngineEvalSession;
  baselineEngine?: EngineEvalSession;
  onProgress?: (message: string) => void;
  diagnostics?: boolean;
}): Promise<string | undefined> {
  const engines = [
    options.sandboxEngine ? { label: "sandbox", engine: options.sandboxEngine } : undefined,
    options.baselineEngine ? { label: "baseline", engine: options.baselineEngine } : undefined,
  ].filter((entry): entry is { label: string; engine: EngineEvalSession } => Boolean(entry));
  if (engines.length === 0) {
    return undefined;
  }

  const variableNames = [
    ...new Set(options.measures.flatMap((measure) => namedVariableRefs(measure.expression))),
  ];
  let failure: string | undefined;
  for (const { label, engine } of engines) {
    if (Object.keys(options.evalContext.selections).length > 0 && engine.listCurrentSelections) {
      const current: Record<string, string[]> = await engine.listCurrentSelections().catch(() => ({}));
      const currentText = Object.entries(current)
        .map(([field, values]) => `${field}=${values.join("|") || "(none)"}`)
        .join(", ");
      options.onProgress?.(
        `KPI context selections (${label}): ${currentText || "none"}`,
      );
      for (const [field, requested] of Object.entries(options.evalContext.selections)) {
        const selected = current[field] ?? [];
        const missing = requested.filter(
          (value) => !selected.some((actual) => actual === value || actual === String(Number(value))),
        );
        if (missing.length > 0) {
          return `KPI context did not apply on the ${label} app: ${field}=${requested.join("|")} was requested, but the current selection is ${selected.join("|") || "empty"}.`;
        }
      }
    }

    const allVariables =
      options.diagnostics && engine.listVariables
        ? await engine.listVariables().catch(() => [] as EngineVariable[])
        : [];
    if (allVariables.length > 0) {
      options.onProgress?.(`KPI context all variables (${label}): ${allVariables.length} variable(s)`);
      for (const variable of allVariables) {
        const definition = (variable.definition ?? "").replace(/\s+/g, " ").trim() || "(no definition)";
        const value = variable.value === undefined || variable.value === "" ? "(empty)" : variable.value;
        options.onProgress?.(
          `KPI context variable (${label}): ${variable.name}=${value} | ${definition}`,
        );
      }
    }

    const resolved: Record<string, string> = {};
    const definitions: Record<string, string> = {};
    const pending = [...variableNames];
    for (const variable of allVariables) {
      if (variable.value !== undefined) {
        resolved[variable.name] = variable.value;
      }
      if (variable.definition) {
        definitions[variable.name] = variable.definition;
      }
    }
    for (let index = 0; index < pending.length; index += 1) {
      const name = pending[index]!;
      if (resolved[name] === undefined) {
        const value = await engine.getVariableValue(name).catch(() => undefined);
        resolved[name] = value ?? "";
      }
      if (engine.getVariableDefinition && definitions[name] === undefined) {
        const definition = await engine.getVariableDefinition(name).catch(() => undefined);
        if (definition) {
          definitions[name] = definition;
        }
      }
      const value = resolved[name] ?? "";
      if (isDroppedFilterValue(value)) {
        for (const nested of namedVariableRefs(definitions[name] ?? "")) {
          if (!pending.includes(nested)) {
            pending.push(nested);
          }
        }
      }
      if (value && /^[A-Za-z_][\w]*$/.test(value) && !pending.includes(value)) {
        pending.push(value);
      }
    }
    if (variableNames.length > 0) {
      const rendered = Object.entries(resolved)
        .filter(([name]) => variableNames.includes(name) || pending.includes(name))
        .map(([name, value]) => `${name}=${value === "" ? "(empty)" : value}`)
        .join(", ");
      options.onProgress?.(`KPI context variables (${label}): ${rendered}`);
    }
    if (Object.keys(definitions).length > 0 && allVariables.length === 0) {
      const rendered = Object.entries(definitions)
        .map(([name, definition]) => `${name}: ${definition.replace(/\s+/g, " ").trim()}`)
        .join(" | ");
      options.onProgress?.(`KPI context variable definitions (${label}): ${rendered}`);
    }
    if (Object.keys(options.evalContext.selections).length > 0) {
      const onlyValues: string[] = [];
      for (const field of Object.keys(options.evalContext.selections)) {
        const only = await engine
          .evalMeasure(`Only([${field.replace(/]/g, "]]")}])`)
          .catch(() => undefined);
        const text = only?.text ?? (only?.numeric !== null && only?.numeric !== undefined ? String(only.numeric) : "");
        onlyValues.push(`${field}=${text || "(empty)"}`);
      }
      options.onProgress?.(`KPI context Only() (${label}): ${onlyValues.join(", ")}`);
    }
    if (engine.listBookmarks) {
      const bookmarks = await engine.listBookmarks().catch(() => []);
      const rendered =
        bookmarks.length === 0
          ? "none"
          : bookmarks.map((bookmark) => `${bookmark.title}${bookmark.isDefault ? " (default)" : ""}`).join(", ");
      options.onProgress?.(`KPI context bookmarks (${label}): ${rendered}`);
    }
    const dropped = variableNames
      .flatMap((name) => collectDroppedFilterNames(name, resolved, definitions))
      .filter((name, index, names) => names.indexOf(name) === index);
    if (dropped.length > 0 && !failure) {
      failure = `KPI context dropped expression filters on the ${label} app: ${dropped.join(", ")} expanded to ${dropped
        .map((name) => `${name}=${resolved[name] || "(empty)"}`)
        .join(", ")} after ${options.evalContext.description}.`;
    }
    if (options.diagnostics && label === "sandbox") {
      await probeAlternativeContexts({
        engine,
        evalContext: options.evalContext,
        measures: options.measures,
        variables: allVariables,
        onProgress: options.onProgress,
      });
    }
  }
  return failure;
}

function collectDroppedFilterNames(
  name: string,
  resolved: Record<string, string>,
  definitions: Record<string, string>,
  seen: Set<string> = new Set(),
): string[] {
  if (seen.has(name)) {
    return [];
  }
  seen.add(name);
  const dropped: string[] = [];
  const value = resolved[name];
  const droppedHere = value !== undefined && isDroppedFilterValue(value);
  if (droppedHere) {
    dropped.push(name);
  }
  // A usable value means unused branches in the definition are not in force.
  // Follow only an identifier alias, such as vD_SelectedRange evaluating to vD_CM.
  if (!droppedHere) {
    if (value && resolved[value] !== undefined) {
      dropped.push(...collectDroppedFilterNames(value, resolved, definitions, seen));
    }
    return dropped;
  }
  for (const nested of namedVariableRefs(definitions[name] ?? "")) {
    dropped.push(...collectDroppedFilterNames(nested, resolved, definitions, seen));
  }
  if (value && resolved[value] !== undefined) {
    dropped.push(...collectDroppedFilterNames(value, resolved, definitions, seen));
  }
  return dropped;
}

function verifyDiagnosticsEnabled(env: NodeJS.ProcessEnv): boolean {
  const raw = env.HYPERSMITH_VERIFY_DIAGNOSTICS ?? env.QLIK_FORGE_VERIFY_DIAGNOSTICS ?? "";
  return /^(1|true|yes)$/i.test(raw.trim());
}

async function probeAlternativeContexts(options: {
  engine: EngineEvalSession;
  evalContext: VerifyEvalContext;
  measures: Array<{ name?: string; expression: string }>;
  variables: EngineVariable[];
  onProgress?: (message: string) => void;
}): Promise<void> {
  const configured = options.evalContext.selections;
  const fields = Object.keys(configured);
  if (fields.length === 0) {
    return;
  }
  const rangeField = fields.find((field) => /range/i.test(field));
  const yearField = fields.find((field) => /year/i.test(field));
  const monthField = fields.find((field) => /month/i.test(field));
  const rangeValues = rangeField
    ? [
        ...new Set([
          ...(configured[rangeField] ?? []),
          ...(await options.engine.listFieldValues(rangeField).catch(() => [])),
        ]),
      ]
    : [];
  const candidates: Array<{ label: string; selections: Record<string, string[]> }> = [];
  for (const value of rangeValues) {
    candidates.push({
      label: `${rangeField}=${value} with configured year/month`,
      selections: { ...configured, [rangeField!]: [value] },
    });
  }
  if (yearField || monthField) {
    const withoutMonth = { ...configured };
    if (monthField) {
      delete withoutMonth[monthField];
    }
    candidates.push({ label: "configured range without month", selections: withoutMonth });
    const withoutYear = { ...configured };
    if (yearField) {
      delete withoutYear[yearField];
    }
    candidates.push({ label: "configured range without year", selections: withoutYear });
    const withoutYearMonth = { ...configured };
    if (yearField) {
      delete withoutYearMonth[yearField];
    }
    if (monthField) {
      delete withoutYearMonth[monthField];
    }
    candidates.push({ label: "configured range without year and month", selections: withoutYearMonth });
  }
  candidates.push({ label: "no selections", selections: {} });

  const probeVariables = [
    ...new Set(
      options.variables
        .map((variable) => variable.name)
        .filter((name) => /^vD_/i.test(name) || /SelectedRange|SelectedScale/i.test(name)),
    ),
  ];
  const probeMeasures = options.measures.filter((measure) =>
    /^(Net Sales|AC|Balance Check)$/i.test(measure.name ?? ""),
  );
  const measuresToProbe = probeMeasures.length > 0 ? probeMeasures : options.measures.slice(0, 2);

  try {
    for (const candidate of candidates) {
      await options.engine.setContext({
        ...(options.evalContext.bookmarkId ? { bookmarkId: options.evalContext.bookmarkId } : {}),
        selections: candidate.selections,
      });
      const parts = [
        Object.entries(candidate.selections)
          .map(([field, values]) => `${field}=${values.join("|")}`)
          .join(", ") || "none",
      ];
      for (const name of probeVariables) {
        const value = await options.engine.getVariableValue(name).catch(() => undefined);
        parts.push(`${name}=${value === undefined || value === "" ? "(empty)" : value}`);
      }
      for (const measure of measuresToProbe) {
        const evaluated = await options.engine.evalMeasure(measure.expression).catch(() => undefined);
        const text =
          evaluated?.text ??
          (evaluated?.numeric !== null && evaluated?.numeric !== undefined ? String(evaluated.numeric) : "(error)");
        parts.push(`${measure.name ?? "measure"}=${text}`);
      }
      options.onProgress?.(`KPI context candidate (${candidate.label}): ${parts.join(" | ")}`);
    }
  } finally {
    await options.engine.setContext({
      ...(options.evalContext.bookmarkId ? { bookmarkId: options.evalContext.bookmarkId } : {}),
      ...(Object.keys(configured).length > 0 ? { selections: configured } : {}),
    });
  }
}

function isDroppedFilterValue(value: string): boolean {
  const trimmed = value.trim();
  return trimmed === "" || trimmed === "-" || trimmed === "NaN" || !/[A-Za-z0-9]/.test(trimmed);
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

async function openEngineSessionWithData(
  appId: string,
  env: NodeJS.ProcessEnv,
  onProgress?: (message: string) => void,
): Promise<EngineEvalSession | undefined> {
  const session = await openEngineEvalSession(appId, env, { onProgress });
  if (!session) {
    return undefined;
  }
  try {
    const metadata = await session.getDataModelMetadata();
    if (metadata.tables.length > 0) {
      return session;
    }
  } catch {
    // Published apps can refuse GetTablesAndKeys; keep the session for KPI eval.
    return session;
  }
  await session.close().catch(() => undefined);
  return undefined;
}

async function fetchDataModelMetadata(
  cli: CliExecutor,
  appId: string,
  env: NodeJS.ProcessEnv = process.env,
  existingEngine?: EngineEvalSession,
  onProgress?: (message: string) => void,
): Promise<DataModelMetadata> {
  let engineMetadata: DataModelMetadata | undefined;
  if (existingEngine) {
    try {
      const parsed = await existingEngine.getDataModelMetadata();
      if (parsed.tables.length > 0) {
        engineMetadata = parsed;
      }
    } catch {
      // Fall through to CLI metadata commands.
    }
  }
  const cliMetadata = await fetchCliDataModelMetadata(cli, appId, env, onProgress, Boolean(engineMetadata));
  if (engineMetadata && cliMetadata) {
    return mergeDataModelMetadata(engineMetadata, cliMetadata);
  }
  if (engineMetadata) {
    return engineMetadata;
  }
  if (cliMetadata) {
    return cliMetadata;
  }
  throw new CliCommandError("qlik app data metadata", `No table metadata returned for app ${appId}.`);
}

async function fetchCliDataModelMetadata(
  cli: CliExecutor,
  appId: string,
  env: NodeJS.ProcessEnv,
  onProgress: ((message: string) => void) | undefined,
  allowMissing: boolean,
): Promise<DataModelMetadata | undefined> {
  let restResult = await cli.run(appDataMetadataArgs(appId), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(restResult.stdout, restResult.stderr, restResult.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(restResult));
  }
  if (restResult.exitCode === 0) {
    const parsed = parseDataModelMetadata(restResult.stdout || restResult.stderr);
    if (parsed && parsed.tables.length > 0) {
      return parsed;
    }
  } else if (/\b404\b/.test(combinedOutput(restResult))) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await delay(1_000);
      restResult = await cli.run(appDataMetadataArgs(appId), { timeoutMs: 60_000 });
      if (isAccessDeniedResult(restResult.stdout, restResult.stderr, restResult.exitCode)) {
        throw new AccessDeniedError(appId, combinedOutput(restResult));
      }
      if (restResult.exitCode === 0) {
        const parsed = parseDataModelMetadata(restResult.stdout || restResult.stderr);
        if (parsed && parsed.tables.length > 0) {
          return parsed;
        }
        break;
      }
    }
  }

  // Fallback to Engine `qlik app meta` when REST data metadata is empty or unavailable.
  const metaResult = await cli.run(appMetaArgs(appId), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(metaResult.stdout, metaResult.stderr, metaResult.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(metaResult));
  }
  const metaParsed =
    metaResult.exitCode === 0 ? parseDataModelMetadata(metaResult.stdout || metaResult.stderr) : undefined;
  if (metaParsed && metaParsed.tables.length > 0) {
    return metaParsed;
  }

  // Published apps can 404 REST metadata and `qlik app meta`; `qlik app tables` still lists rows.
  const tablesResult = await cli.run(appTablesArgs(appId), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(tablesResult.stdout, tablesResult.stderr, tablesResult.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(tablesResult));
  }
  const tablesParsed =
    tablesResult.exitCode === 0 ? parseDataModelMetadata(tablesResult.stdout || tablesResult.stderr) : undefined;
  if (tablesParsed && tablesParsed.tables.length > 0) {
    return tablesParsed;
  }

  let engineError: string | undefined;
  const engine = await openEngineEvalSession(appId, env, { onProgress });
  if (engine) {
    try {
      const engineMetadata = await engine.getDataModelMetadata();
      if (engineMetadata.tables.length > 0) {
        return engineMetadata;
      }
      engineError = "Engine GetTablesAndKeys returned no tables.";
    } catch (error) {
      engineError = errorMessage(error);
    } finally {
      await engine.close().catch(() => undefined);
    }
  } else {
    engineError = "Engine websocket was not available.";
  }

  if (metaParsed) {
    return metaParsed;
  }
  if (tablesParsed) {
    return tablesParsed;
  }
  if (restResult.exitCode === 0) {
    return parseDataModelMetadata(restResult.stdout || restResult.stderr) ?? { tables: [], fields: [] };
  }

  if (allowMissing) {
    return undefined;
  }

  throw new CliCommandError(
    "qlik app data metadata",
    [
      `REST: ${combinedOutput(restResult) || `exit ${restResult.exitCode}`}`,
      `meta: ${combinedOutput(metaResult) || `exit ${metaResult.exitCode}`}`,
      `tables: ${combinedOutput(tablesResult) || `exit ${tablesResult.exitCode}`}`,
      engineError ? `engine: ${engineError}` : undefined,
    ]
      .filter(Boolean)
      .join("; "),
  );
}

function mergeDataModelMetadata(primary: DataModelMetadata, secondary: DataModelMetadata): DataModelMetadata {
  const tables = [...primary.tables];
  for (const table of secondary.tables) {
    const index = tables.findIndex((entry) => entry.name === table.name);
    if (index < 0) {
      tables.push(table);
      continue;
    }
    if (tables[index]!.rowCount <= 0 && table.rowCount > 0) {
      tables[index] = table;
    }
  }
  const fields = [...primary.fields];
  for (const field of secondary.fields) {
    if (!fields.some((entry) => entry.name === field.name)) {
      fields.push(field);
    }
  }
  return { tables, fields };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function noOfRowsExpression(table: string): string {
  return `NoOfRows('${table.replace(/'/g, "''")}')`;
}

async function buildSandboxObjects(
  cli: CliExecutor,
  appId: string,
  srcDirectory: string,
  options: VerifyDataOptions,
): Promise<void> {
  const entries = await readdir(srcDirectory).catch(() => [] as string[]);
  const hasForbidden = entries.some((name) =>
    (FORBIDDEN_SRC_FILES as readonly string[]).includes(name.toLowerCase()),
  );
  if (!hasForbidden) {
    await retryTransientSandboxBuild(() => safeBuild(cli, { appId, directory: srcDirectory }), options);
    return;
  }
  const staged = await mkdtemp(join(tmpdir(), "hypersmith-verify-src-"));
  try {
    await cp(srcDirectory, staged, { recursive: true });
    for (const name of FORBIDDEN_SRC_FILES) {
      await unlink(join(staged, name)).catch(() => undefined);
    }
    await retryTransientSandboxBuild(() => safeBuild(cli, { appId, directory: staged }), options);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

async function retryTransientSandboxBuild(
  build: () => Promise<unknown>,
  options: VerifyDataOptions,
): Promise<void> {
  const sleep = options.reloadOptions?.sleep ?? delay;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await build();
      return;
    } catch (error) {
      if (attempt >= 3 || !isTransientBuildError(error)) {
        throw error;
      }
      options.onProgress?.(
        `qlik app build failed with a transient Engine websocket error; retrying (${attempt}/3)`,
      );
      await sleep(1_000 * attempt);
    }
  }
}

function isTransientBuildError(error: unknown): boolean {
  return /websocket|protocol error|close 1002|ECONNRESET|socket hang up|timed out/i.test(errorMessage(error));
}

async function evaluateAnchor(
  cli: CliExecutor,
  sandboxAppId: string,
  sandboxMetadata: DataModelMetadata,
  baselineMetadata: DataModelMetadata | undefined,
  anchor: AnchorAssertionConfig,
  config: AppVerifyConfig,
  options: VerifyDataOptions,
  sandboxEngine?: EngineEvalSession,
  baselineEngine?: EngineEvalSession,
): Promise<ReturnType<typeof evaluateAnchorAssertion>> {
  if (anchor.kind === "rowCount") {
    const sandboxEval = await readTableRowCount(
      cli,
      sandboxAppId,
      anchor.table,
      sandboxMetadata,
      options,
      sandboxEngine,
    );
    const baselineEval = config.baselineAppId
      ? await readTableRowCount(
          cli,
          config.baselineAppId,
          anchor.table,
          baselineMetadata,
          options,
          baselineEngine,
        )
      : undefined;
    return evaluateAnchorAssertion(anchor, sandboxEval, baselineEval);
  }
  const expression = anchor.expression ?? `Sum([${anchor.field}])`;
  const sandboxEval = await evalMeasure(cli, sandboxAppId, expression, options, sandboxEngine);
  const baselineEval = config.baselineAppId
    ? await evalMeasure(cli, config.baselineAppId, expression, options, baselineEngine)
    : undefined;
  return evaluateAnchorAssertion(anchor, sandboxEval, baselineEval);
}

async function readTableRowCount(
  cli: CliExecutor,
  appId: string,
  table: string | undefined,
  metadata: DataModelMetadata | undefined,
  options: VerifyDataOptions,
  engine?: EngineEvalSession,
): Promise<EvalValue> {
  if (!table) {
    return { numeric: null, evaluationError: "Row-count anchor is missing a table name." };
  }
  const fromMetadata = metadata?.tables.find((entry) => entry.name === table)?.rowCount;
  if (fromMetadata !== undefined) {
    return { numeric: fromMetadata, text: String(fromMetadata) };
  }
  return evalMeasure(cli, appId, noOfRowsExpression(table), options, engine);
}

async function evaluateConfiguredMeasure(
  cli: CliExecutor,
  sandboxAppId: string,
  measureConfig: MeasureAssertionConfig,
  config: AppVerifyConfig,
  options: VerifyDataOptions,
  sandboxEngine?: EngineEvalSession,
  baselineEngine?: EngineEvalSession,
  evalContext?: VerifyEvalContext,
): Promise<ReturnType<typeof evaluateMeasureAssertion>> {
  const selections = mergeSelections(evalContext?.selections, measureConfig.selections);
  const evalOptions: EngineEvalOptions = {
    ...(measureConfig.dimension ? { dimension: measureConfig.dimension } : {}),
    ...(selections ? { selections } : {}),
    dimensionCap: measureConfig.dimensionCap ?? DEFAULT_DIMENSION_CAP,
  };
  const reason = evalContext ? notCheckedReason(evalContext, measureConfig.name) : undefined;
  if (measureConfig.dimension) {
    const sandboxRows = await evalMeasureRows(
      cli,
      sandboxAppId,
      measureConfig.expression,
      options,
      sandboxEngine,
      evalOptions,
    );
    const baselineRows = config.baselineAppId
      ? await evalMeasureRows(
          cli,
          config.baselineAppId,
          measureConfig.expression,
          options,
          baselineEngine,
          evalOptions,
        )
      : undefined;
    return evaluateDimensionRows(measureConfig, sandboxRows, baselineRows, {
      failOnNotChecked: config.failOnNotChecked,
      cap: evalOptions.dimensionCap ?? DEFAULT_DIMENSION_CAP,
      ...(reason ? { notCheckedReason: reason } : {}),
    });
  }
  const sandboxEval = await evalMeasure(
    cli,
    sandboxAppId,
    measureConfig.expression,
    options,
    sandboxEngine,
    evalOptions,
  );
  const baselineEval = config.baselineAppId
    ? await evalMeasure(cli, config.baselineAppId, measureConfig.expression, options, baselineEngine, evalOptions)
    : undefined;
  const scalar = evaluateMeasureAssertion(measureConfig, sandboxEval, baselineEval, {
    failOnNotChecked: config.failOnNotChecked,
    ...(reason ? { notCheckedReason: reason } : {}),
  });
  const rowDimension = config.rowContextDimension ?? rowContextDimension(measureConfig.expression);
  if (
    scalar.status === "NOT_CHECKED" &&
    rowDimension &&
    (sandboxEngine || baselineEngine || options.evaluateMeasureRows)
  ) {
    const rowOptions = { ...evalOptions, dimension: rowDimension };
    const sandboxRows = await evalMeasureRows(
      cli,
      sandboxAppId,
      measureConfig.expression,
      options,
      sandboxEngine,
      rowOptions,
    );
    const baselineRows = config.baselineAppId
      ? await evalMeasureRows(
          cli,
          config.baselineAppId,
          measureConfig.expression,
          options,
          baselineEngine,
          rowOptions,
        )
      : undefined;
    return evaluateDimensionRows({ ...measureConfig, dimension: rowDimension }, sandboxRows, baselineRows, {
      failOnNotChecked: config.failOnNotChecked,
      cap: rowOptions.dimensionCap ?? DEFAULT_DIMENSION_CAP,
      ...(reason ? { notCheckedReason: reason } : {}),
    });
  }
  return scalar;
}

function rowContextDimension(expression: string): string | undefined {
  if (/\[Structure Line Unique\]/i.test(expression) || /\[Structure Line\]/i.test(expression)) {
    return "Structure Line";
  }
  return undefined;
}

async function evalMeasureRows(
  cli: CliExecutor,
  appId: string,
  expression: string,
  options: VerifyDataOptions,
  engine: EngineEvalSession | undefined,
  evalOptions: EngineEvalOptions,
): Promise<EvalRow[]> {
  if (options.evaluateMeasureRows) {
    try {
      return await options.evaluateMeasureRows(appId, expression, evalOptions);
    } catch (error) {
      return [{ value: { numeric: null, evaluationError: errorMessage(error) } }];
    }
  }
  if (options.evaluateMeasure) {
    const value = await evalMeasure(cli, appId, expression, options, engine, evalOptions);
    return [{ value }];
  }
  if (engine) {
    try {
      return await engine.evalMeasureRows(expression, evalOptions);
    } catch (error) {
      return [{ value: { numeric: null, evaluationError: errorMessage(error) } }];
    }
  }
  if (evalOptions.dimension) {
    let resolved = expression;
    if (expressionNeedsVariableValues(expression)) {
      const values = await loadVariableValuesForEval(cli, appId, expression, engine);
      resolved = expandDollarSignExpressions(expression, values);
    }
    const result = await runAppEval(cli, appId, resolved, evalOptions);
    if (result.exitCode !== 0) {
      return [{ value: { numeric: null, evaluationError: combinedOutput(result) || `exit ${result.exitCode}` } }];
    }
    return parseEvalRows(result.stdout || result.stderr, { dimension: true });
  }
  const value = await evalMeasure(cli, appId, expression, options, engine, evalOptions);
  return [{ value }];
}

async function evalMeasure(
  cli: CliExecutor,
  appId: string,
  expression: string,
  options: VerifyDataOptions,
  engine?: EngineEvalSession,
  evalOptions?: EngineEvalOptions,
): Promise<EvalValue> {
  if (options.evaluateMeasure) {
    try {
      return await options.evaluateMeasure(appId, expression, evalOptions);
    } catch (error) {
      return { numeric: null, evaluationError: errorMessage(error) };
    }
  }

  if (engine) {
    try {
      // The Engine session already has the bookmark or island selections.
      // Keep whatever GetHyperCubeData returned, including a null cell.
      return await engine.evalMeasure(expression, evalOptions);
    } catch (error) {
      return { numeric: null, evaluationError: errorMessage(error) };
    }
  }

  let resolved = expression;
  if (expressionNeedsVariableValues(expression)) {
    const values = await loadVariableValuesForEval(cli, appId, expression, engine);
    resolved = expandDollarSignExpressions(expression, values);
  }

  const cliExpression = expressionNeedsVariableValues(resolved) ? expression : resolved;

  const result = await runAppEval(cli, appId, cliExpression, evalOptions);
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
  return parseEvalOutput(result.stdout || result.stderr, cliExpression);
}

async function runAppEval(
  cli: CliExecutor,
  appId: string,
  expression: string,
  evalOptions?: EngineEvalOptions,
): Promise<Awaited<ReturnType<CliExecutor["run"]>>> {
  const withSelections = appEvalArgs(appId, expression, {
    ...(evalOptions?.dimension ? { dimension: evalOptions.dimension } : {}),
    ...(evalOptions?.selections ? { selections: evalOptions.selections } : {}),
  });
  const result = await cli.run(withSelections, { timeoutMs: 60_000 });
  if (
    evalOptions?.selections &&
    result.exitCode !== 0 &&
    /unknown flag:\s*--selections/i.test(combinedOutput(result))
  ) {
    return cli.run(
      appEvalArgs(appId, expression, {
        ...(evalOptions.dimension ? { dimension: evalOptions.dimension } : {}),
      }),
      { timeoutMs: 60_000 },
    );
  }
  return result;
}

async function loadVariableValuesForEval(
  cli: CliExecutor,
  appId: string,
  expression: string,
  engine?: EngineEvalSession,
): Promise<Record<string, string>> {
  const values = engine ? {} : { ...(await loadAppVariableValues(cli, appId)) };
  const names = new Set(namedVariableRefs(expression));
  for (const value of Object.values(values)) {
    if (/^[A-Za-z_][\w]*$/.test(value)) {
      names.add(value);
    }
  }
  for (const name of names) {
    const text = await evaluateVariableValue(cli, appId, name, engine);
    if (text !== undefined && text !== "") {
      values[name] = text;
      if (/^[A-Za-z_][\w]*$/.test(text) && (values[text] === undefined || values[text] === "")) {
        names.add(text);
      }
    }
  }
  return values;
}

async function evaluateVariableValue(
  cli: CliExecutor,
  appId: string,
  name: string,
  engine?: EngineEvalSession,
): Promise<string | undefined> {
  const expression = `=$(${name})`;
  if (engine) {
    const fromLayout = await engine.getVariableValue(name).catch(() => undefined);
    if (fromLayout !== undefined && fromLayout !== "" && fromLayout !== "-" && fromLayout !== "NaN") {
      return fromLayout;
    }
    const engineValue = await engine.evalMeasure(expression).catch(() => undefined);
    return variableValueFromEval(engineValue);
  }
  const result = await cli.run(appEvalArgs(appId, expression), { timeoutMs: 60_000 });
  if (result.exitCode !== 0) {
    return undefined;
  }
  return variableValueFromEval(parseEvalOutput(result.stdout || result.stderr, expression));
}

function variableValueFromEval(value: EvalValue | undefined): string | undefined {
  if (!value || value.evaluationError) {
    return undefined;
  }
  if (value.text && value.text !== "-" && value.text !== "NaN") {
    return value.text;
  }
  if (value.numeric !== null && Number.isFinite(value.numeric)) {
    return String(value.numeric);
  }
  return undefined;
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
