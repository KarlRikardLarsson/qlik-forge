import { access } from "node:fs/promises";
import { join } from "node:path";
import { listApps, listContexts } from "../catalog";
import {
  appCreatePersonalArgs,
  appGetArgs,
  appScriptSetArgs,
  spaceGetArgs,
  userMeArgs,
} from "../cli/commands";
import { combinedOutput, runChecked } from "../cli/runner";
import { AccessDeniedError, CliCommandError, ReloadFailedError, SandboxReloadError, SandboxSpaceError } from "../errors";
import { discoverDownloadedApps, updateSandboxApp } from "../layout/manifest";
import { relativeWorkspacePath, toPosixPath } from "../layout/paths";
import { isAccessDeniedResult } from "../parsers/access";
import { parseApp, parseAppId, parseAppSpaceMetadata } from "../parsers/apps";
import { asRecord, extractJsonPayload, readString } from "../parsers/json";
import { parseSpace } from "../parsers/spaces";
import { parseUserMe } from "../parsers/user";
import type { CliExecutor, DownloadedApp, ReloadRecord } from "../types";
import { safeBuild } from "../build/safeBuild";
import { logLines, reloadApp, type ReloadOptions } from "../build/reload";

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

function sandboxAppNameFor(appName: string): string {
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
  });

  let reload: ReloadRecord | undefined;
  let reloadLog: string[] = [];
  if (options.reload !== false) {
    options.onProgress?.(`Reloading ${sandbox.sandboxAppName}`);
    try {
      reload = await reloadApp(cli, sandbox.sandboxAppId, options.reloadOptions);
    } catch (error) {
      throw error instanceof ReloadFailedError ? new SandboxReloadError(error) : error;
    }
    reloadLog = logLines(reload.log);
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
    const existing = await getSandboxApp(cli, app.sandboxAppId).catch((error: unknown) => {
      if (error instanceof AccessDeniedError) {
        return { status: "missing" as const };
      }
      throw error;
    });
    if (existing.status === "found" && (await isOwn(cli, existing))) {
      await assertPersonalSpace(cli, app.sandboxAppId, existing);
      return { sandboxAppId: app.sandboxAppId, sandboxAppName, created: false };
    }
    // The manifest is shared in git, so the sandbox can be a colleague's or an earlier login's.
    const recorded = (await discoverDownloadedApps(workspaceRoot)).map(({ sandboxAppId }) => sandboxAppId);
    const own = (await listApps(cli, "personal")).find(({ id, name }) => name === sandboxAppName && !recorded.includes(id));
    if (own) {
      await updateSandboxApp(workspaceRoot, app, { sandboxAppId: own.id, sandboxAppName });
      return { sandboxAppId: own.id, sandboxAppName, created: false };
    }
    options.onProgress?.(`Sandbox app ${app.sandboxAppId} is not in your personal space; creating a new one`);
    return createAndPersistSandbox(cli, workspaceRoot, app, sandboxAppName);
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
  const created = await runChecked(cli, "qlik app create", appCreatePersonalArgs(sandboxAppName), 30_000);
  const sandboxAppId = parseAppId(created.stdout || created.stderr) ?? parseApp(created.stdout || created.stderr)?.id;
  if (!sandboxAppId) {
    throw new CliCommandError("qlik app create", "Could not parse the new sandbox app id.");
  }
  // Saved before the checks, so that a retry after a failure reuses this app instead of creating another.
  await updateSandboxApp(workspaceRoot, app, { sandboxAppId, sandboxAppName });
  const verified = await getSandboxApp(cli, sandboxAppId);
  if (verified.status === "missing") {
    throw new SandboxSpaceError(sandboxAppId, "unverified");
  }
  await assertPersonalSpace(cli, sandboxAppId, verified, { justCreated: true });
  return { sandboxAppId, sandboxAppName, created: true };
}

interface SandboxAppLookup {
  status: "found";
  /** The output describes the requested app. */
  recognized: boolean;
  ownerId?: string;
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
    recognized: parseAppId(output) === sandboxAppId,
    ownerId: readString(asRecord(asRecord(extractJsonPayload(output))?.attributes), ["ownerId"]),
    spaceId: metadata.spaceId,
    spaceIdPresent: metadata.spaceIdPresent,
    spaceType: metadata.spaceType,
  };
}

/** Whether the active login owns the app. Assumes so when Qlik Cloud does not name an owner. */
async function isOwn(cli: CliExecutor, { ownerId }: SandboxAppLookup): Promise<boolean> {
  if (!ownerId) {
    return true;
  }
  const { stdout, exitCode } = await cli.run(userMeArgs(), { timeoutMs: 20_000 });
  const user = exitCode === 0 ? parseUserMe(stdout) : undefined;
  return !user || user.id === ownerId;
}

async function assertPersonalSpace(
  cli: CliExecutor,
  sandboxAppId: string,
  lookup: SandboxAppLookup,
  options: { justCreated?: boolean } = {},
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

  // Qlik Cloud leaves the space out for an app in the personal space. That alone is not proof, so an
  // existing app must also be in the personal app list. An app that was just created without a space
  // is personal, and may not be in the list yet.
  if (options.justCreated && lookup.recognized) {
    return;
  }
  const personalApps = await listApps(cli, "personal");
  if (personalApps.some((app) => app.id === sandboxAppId)) {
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
