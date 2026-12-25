import { access } from "node:fs/promises";
import { join } from "node:path";
import { listContexts } from "../catalog";
import {
  appCreatePersonalArgs,
  appGetArgs,
  appScriptSetArgs,
  reloadListLogArgs,
  spaceGetArgs,
} from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import { AccessDeniedError, CliCommandError, SandboxReloadError, SandboxSpaceError } from "../errors";
import { discoverDownloadedApps, updateSandboxApp } from "../layout/manifest";
import { relativeWorkspacePath, toPosixPath } from "../layout/paths";
import { isAccessDeniedResult } from "../parsers/access";
import { parseApp, parseAppId, parseAppSpaceMetadata } from "../parsers/apps";
import { parseSpace } from "../parsers/spaces";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import type { CliExecutor, DownloadedApp, ReloadRecord } from "../types";
import { safeBuild } from "../build/safeBuild";
import { reloadApp, type ReloadOptions } from "../build/reload";

export interface SandboxSelector {
  appId?: string;
  appName?: string;
  path?: string;
}

export interface PersonalSandboxOptions {
  reload?: boolean;
  reloadOptions?: ReloadOptions;
  onProgress?: (message: string) => void;
}

export interface PersonalSandboxResult {
  appId: string;
  appName: string;
  sandboxAppId: string;
  sandboxAppName: string;
  created: boolean;
  reused: boolean;
  scriptPushed: boolean;
  cloudUrl?: string;
  reload?: ReloadRecord;
  reloadLog: string[];
}

export function sandboxAppNameFor(appName: string): string {
  return `[Sandbox] ${appName}`;
}

export async function resolveSandboxApp(
  workspaceRoot: string,
  selector: SandboxSelector | string,
): Promise<DownloadedApp> {
  const apps = await discoverDownloadedApps(workspaceRoot);
  const normalized = typeof selector === "string" ? selectorFromToken(selector) : selector;
  const match = findSandboxMatch(workspaceRoot, apps, normalized);
  if (!match) {
    throw new Error(
      "Could not resolve a downloaded app from .qlik-forge/manifest.json. Unbuild the app first, then retry Test in Personal Sandbox.",
    );
  }
  if (!match.appId) {
    throw new Error(`Downloaded app ${match.appName} has no appId in the manifest or resource-map.json.`);
  }
  return match;
}

export async function testInPersonalSandbox(
  cli: CliExecutor,
  workspaceRoot: string,
  selector: SandboxSelector | string,
  options: PersonalSandboxOptions = {},
): Promise<PersonalSandboxResult> {
  const app = await resolveSandboxApp(workspaceRoot, selector);
  options.onProgress?.(`Preparing personal sandbox for ${app.appName}`);
  const sandbox = await ensurePersonalSandboxApp(cli, workspaceRoot, app, options);

  const srcDirectory = join(workspaceRoot, app.srcPath);
  const scriptPath = join(workspaceRoot, app.scriptPath);
  let scriptPushed = false;
  if (await pathExists(scriptPath)) {
    options.onProgress?.(`Pushing load script to ${sandbox.sandboxAppName}`);
    await setSandboxScript(cli, sandbox.sandboxAppId, scriptPath);
    scriptPushed = true;
  }

  options.onProgress?.(`Building ${app.appName} into ${sandbox.sandboxAppName}`);
  await safeBuild(cli, {
    appId: sandbox.sandboxAppId,
    directory: srcDirectory,
    noReload: true,
  });

  let reload: ReloadRecord | undefined;
  let reloadLog: string[] = [];
  if (options.reload !== false) {
    options.onProgress?.(`Reloading ${sandbox.sandboxAppName}`);
    try {
      reload = await reloadApp(cli, sandbox.sandboxAppId, options.reloadOptions);
    } catch (error) {
      reloadLog = await fetchLatestReloadLog(cli, sandbox.sandboxAppId);
      const status = error instanceof Error ? error.message : String(error);
      throw new SandboxReloadError(sandbox.sandboxAppId, "FAILED", reloadLog, status);
    }
    reloadLog = await fetchLatestReloadLog(cli, sandbox.sandboxAppId);
  }

  return {
    appId: app.appId,
    appName: app.appName,
    sandboxAppId: sandbox.sandboxAppId,
    sandboxAppName: sandbox.sandboxAppName,
    created: sandbox.created,
    reused: !sandbox.created,
    scriptPushed,
    cloudUrl: await resolveCloudUrl(cli, sandbox.sandboxAppId),
    reload,
    reloadLog,
  };
}

async function ensurePersonalSandboxApp(
  cli: CliExecutor,
  workspaceRoot: string,
  app: DownloadedApp,
  options: PersonalSandboxOptions,
): Promise<{ sandboxAppId: string; sandboxAppName: string; created: boolean }> {
  const sandboxAppName = app.sandboxAppName || sandboxAppNameFor(app.appName);
  if (app.sandboxAppId) {
    const existing = await getSandboxApp(cli, app.sandboxAppId);
    if (existing.status === "missing") {
      options.onProgress?.(`Sandbox app ${app.sandboxAppId} was deleted; creating a new personal sandbox`);
      return createAndPersistSandbox(cli, workspaceRoot, app, sandboxAppName);
    }
    await assertPersonalSpace(cli, app.sandboxAppId, existing);
    return { sandboxAppId: app.sandboxAppId, sandboxAppName, created: false };
  }
  options.onProgress?.(`Creating ${sandboxAppName} in the personal space`);
  return createAndPersistSandbox(cli, workspaceRoot, app, sandboxAppName);
}

async function createAndPersistSandbox(
  cli: CliExecutor,
  workspaceRoot: string,
  app: DownloadedApp,
  sandboxAppName: string,
): Promise<{ sandboxAppId: string; sandboxAppName: string; created: boolean }> {
  const created = await cli.run(appCreatePersonalArgs(sandboxAppName), { timeoutMs: 30_000 });
  if (created.exitCode !== 0) {
    throw new CliCommandError("qlik app create", combinedOutput(created) || `exit ${created.exitCode}`);
  }
  const sandboxAppId = parseAppId(created.stdout || created.stderr) ?? parseApp(created.stdout || created.stderr)?.id;
  if (!sandboxAppId) {
    throw new CliCommandError("qlik app create", "Could not parse the new sandbox app id.");
  }
  const verified = await getSandboxApp(cli, sandboxAppId);
  if (verified.status === "found") {
    await assertPersonalSpace(cli, sandboxAppId, verified);
  } else {
    throw new SandboxSpaceError(sandboxAppId, "unverified");
  }
  await updateSandboxApp(workspaceRoot, app, { sandboxAppId, sandboxAppName });
  return { sandboxAppId, sandboxAppName, created: true };
}

interface SandboxAppLookup {
  status: "found";
  spaceId?: string;
  spaceIdPresent: boolean;
  spaceType?: string;
}

async function getSandboxApp(
  cli: CliExecutor,
  sandboxAppId: string,
): Promise<SandboxAppLookup | { status: "missing" }> {
  const result = await cli.run(appGetArgs(sandboxAppId), { timeoutMs: 30_000 });
  if (isAccessDeniedResult(result.stdout, result.stderr, result.exitCode)) {
    throw new AccessDeniedError(sandboxAppId, combinedOutput(result));
  }
  if (result.exitCode !== 0) {
    if (isNotFoundResult(result.stdout, result.stderr)) {
      return { status: "missing" };
    }
    throw new CliCommandError("qlik app get", combinedOutput(result) || `exit ${result.exitCode}`);
  }
  const output = result.stdout || result.stderr;
  const metadata = parseAppSpaceMetadata(output);
  return {
    status: "found",
    spaceId: metadata.spaceId,
    spaceIdPresent: metadata.spaceIdPresent,
    spaceType: metadata.spaceType,
  };
}

async function assertPersonalSpace(
  cli: CliExecutor,
  sandboxAppId: string,
  lookup: SandboxAppLookup,
): Promise<void> {
  const spaceType = lookup.spaceType?.toLowerCase();
  if (spaceType && spaceType !== "personal") {
    throw new SandboxSpaceError(sandboxAppId, lookup.spaceId || spaceType);
  }

  const spaceId = lookup.spaceId?.trim() ?? "";
  if (spaceId && spaceId.toLowerCase() !== "personal") {
    const spaceTypeFromTenant = await readSpaceType(cli, spaceId);
    if (spaceTypeFromTenant !== "personal") {
      throw new SandboxSpaceError(sandboxAppId, spaceId);
    }
    return;
  }

  if (spaceType === "personal") {
    return;
  }
  if (lookup.spaceIdPresent && (!spaceId || spaceId.toLowerCase() === "personal")) {
    return;
  }
  throw new SandboxSpaceError(sandboxAppId, "unverified");
}

async function readSpaceType(cli: CliExecutor, spaceId: string): Promise<string | undefined> {
  const result = await cli.run(spaceGetArgs(spaceId), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    return undefined;
  }
  return parseSpace(result.stdout || result.stderr)?.type?.toLowerCase();
}

async function setSandboxScript(cli: CliExecutor, sandboxAppId: string, scriptPath: string): Promise<void> {
  const result = await cli.run(appScriptSetArgs(sandboxAppId, scriptPath), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(result.stdout, result.stderr, result.exitCode)) {
    throw new AccessDeniedError(sandboxAppId, combinedOutput(result));
  }
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app script set", combinedOutput(result) || `exit ${result.exitCode}`);
  }
}

export async function fetchLatestReloadLog(cli: CliExecutor, appId: string): Promise<string[]> {
  const result = await cli.run(reloadListLogArgs(appId), { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    return [];
  }
  const json = extractJsonPayload(result.stdout || result.stderr);
  const first = asArray(json)[0] ?? asRecord(json);
  const log = readString(asRecord(first), ["log", "Log"]) ?? "";
  return log
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}

async function resolveCloudUrl(cli: CliExecutor, sandboxAppId: string): Promise<string | undefined> {
  try {
    const contexts = await listContexts(cli);
    const current = contexts.find((context) => context.current) ?? contexts[0];
    const server = current?.server?.replace(/\/+$/, "");
    if (!server) {
      return undefined;
    }
    return `${server}/sense/app/${sandboxAppId}`;
  } catch {
    return undefined;
  }
}

function selectorFromToken(token: string): SandboxSelector {
  const posix = toPosixPath(token);
  if (posix.includes("/") || posix.endsWith(".app.qvs") || posix.endsWith("/src")) {
    return { path: token };
  }
  return { appId: token, appName: token, path: token };
}

function findSandboxMatch(
  workspaceRoot: string,
  apps: DownloadedApp[],
  selector: SandboxSelector,
): DownloadedApp | undefined {
  const byId = apps.find(
    (app) =>
      selector.appId && (app.appId === selector.appId || app.sandboxAppId === selector.appId),
  );
  if (byId) {
    return byId;
  }
  const byPath = apps.find((app) => matchesPath(workspaceRoot, app, selector.path));
  if (byPath) {
    return byPath;
  }
  const byName = apps.filter(
    (app) =>
      selector.appName &&
      (app.appName === selector.appName || app.sandboxAppName === selector.appName),
  );
  if (byName.length > 1) {
    throw new Error(
      `More than one downloaded app is named ${selector.appName}. Use the app id: ${byName.map((app) => app.appId).join(", ")}`,
    );
  }
  return byName[0];
}

function matchesPath(workspaceRoot: string, app: DownloadedApp, path?: string): boolean {
  if (!path) {
    return false;
  }
  const relative = toPosixPath(
    path.startsWith(workspaceRoot) ? relativeWorkspacePath(workspaceRoot, path) : path,
  ).replace(/^\.\//, "");
  return (
    relative === app.srcPath ||
    relative === app.scriptPath ||
    relative.endsWith(`/${app.srcPath}`) ||
    relative.endsWith(`/${app.scriptPath}`)
  );
}

function isNotFoundResult(stdout: string, stderr: string): boolean {
  return /\b404\b|not found|does not exist|no app/i.test(`${stdout}\n${stderr}`);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
