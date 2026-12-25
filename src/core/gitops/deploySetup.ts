import {
  oauthClientCreateArgs,
  oauthClientListArgs,
  oauthClientSecretCreateArgs,
  oauthClientSecretRemoveArgs,
  spaceAssignmentCreateArgs,
  spaceAssignmentListArgs,
  spaceAssignmentUpdateArgs,
} from "../cli/commands";
import { redactSecretsInText } from "../cli/redact";
import { combinedOutput } from "../cli/runner";
import { listApps, listContexts, listSpaces } from "../catalog";
import { tenantHost } from "../context/mismatch";
import { normalizeTenantUrl } from "../context/tenant";
import { CliCommandError, QlikForgeError } from "../errors";
import { discoverDownloadedApps, readForgeManifest } from "../layout/manifest";
import { isAccessDeniedText } from "../parsers/access";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import type { CliExecutor, CliResult } from "../types";
import { deployClientSignIn, type DeployClientSession, type SignInDeployClient } from "./deployClient";
import { findLicenseProblem } from "./deployLicense";
import {
  defaultGitHubCli,
  readGitHubRepository,
  setGitHubSecret,
  type GitHubCli,
  type GitHubRepository,
} from "./github";
import { requiredGitHubSecrets } from "./workflow";

const RETRIES = 5;
const RETRY_DELAY_MS = 2_000;

export const SPACE_ROLE_LABELS: Record<string, string> = {
  producer: "Can edit",
  codeveloper: "Can edit data in applications",
  publisher: "Can publish",
};

export interface DeploySpace {
  id: string;
  name: string;
  roles: string[];
}

/** What the setup will do. Making a plan changes nothing. */
export interface DeploySetupPlan {
  contextName: string;
  tenantUrl: string;
  tenantHost: string;
  repository: GitHubRepository;
  clientName: string;
  /** Set when an earlier run created the client. */
  existingClient?: { id: string; secretHints: string[] };
  spaces: DeploySpace[];
  /** Apps the client must be able to open. */
  apps: Array<{ id: string; name: string }>;
  warnings: string[];
}

export interface DeploySetupResult {
  clientId: string;
  /** Things the person has to fix by hand. */
  problems: string[];
}

export interface DeploySetupDeps {
  gh?: GitHubCli;
  signIn?: SignInDeployClient;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (message: string) => void;
}

export class NotTenantAdminError extends QlikForgeError {
  constructor(host: string) {
    super(
      "NOT_TENANT_ADMIN",
      `Only a tenant admin can create OAuth clients in ${host}. Nothing was created.`,
    );
    this.name = "NotTenantAdminError";
  }
}

/** The setup stopped after it had changed something. */
export class DeploySetupError extends QlikForgeError {
  constructor(cause: string, plan: DeploySetupPlan, clientId: string, done: string[]) {
    super(
      "DEPLOY_SETUP_INCOMPLETE",
      [
        `The GitHub setup stopped: ${cause}`,
        done.length > 0 ? `Done so far: ${done.join(", ")}.` : "Nothing was changed.",
        "Run the command again to continue with the same OAuth client.",
        // An earlier client can already be in use, so do not suggest deleting it.
        ...(plan.existingClient
          ? []
          : [
              `To undo it instead, delete "${plan.clientName}" (${clientId}) in Qlik Cloud under Administration > OAuth.`,
            ]),
      ].join(" "),
    );
    this.name = "DeploySetupError";
  }
}

/** The active context can change in a terminal at any time, so every command names its context. */
export function pinContext(cli: CliExecutor, contextName: string): CliExecutor {
  return { run: (args, options) => cli.run([...args, "--context", contextName], options) };
}

export function deployClientName(repository: string): string {
  return `Qlik Forge deploy: ${repository}`;
}

export async function planDeploySetup(
  cli: CliExecutor,
  root: string,
  gh: GitHubCli = defaultGitHubCli,
): Promise<DeploySetupPlan> {
  const context = (await listContexts(cli)).find((entry) => entry.current);
  const host = tenantHost(context);
  if (!context?.server || !host) {
    throw new QlikForgeError("NO_TENANT", "Connect to a Qlik Cloud tenant first.");
  }
  const repository = await readGitHubRepository(root, gh);
  const pinned = pinContext(cli, context.name);
  const clientName = deployClientName(repository.name);

  return {
    contextName: context.name,
    tenantUrl: normalizeTenantUrl(context.server),
    tenantHost: host,
    repository,
    clientName,
    existingClient: await findClient(pinned, clientName, host),
    ...(await planAccess(pinned, root)),
  };
}

export async function runDeploySetup(
  cli: CliExecutor,
  plan: DeploySetupPlan,
  deps: DeploySetupDeps = {},
): Promise<DeploySetupResult> {
  const pinned = pinContext(cli, plan.contextName);
  const gh = deps.gh ?? defaultGitHubCli;
  const signIn = deps.signIn ?? deployClientSignIn();
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const progress = deps.onProgress ?? (() => undefined);

  progress(plan.existingClient ? "Creating a new secret for the OAuth client" : "Creating the OAuth client");
  const client = await issueSecret(pinned, plan);
  const done = plan.existingClient ? [] : [`created the OAuth client "${plan.clientName}"`];

  try {
    progress("Checking that the client can sign in");
    // A new client can take a few seconds to work.
    const session = await retry(sleep, () => signIn(plan.tenantUrl, client.id, client.secret));

    progress("Giving the client access to spaces");
    const problems: string[] = [];
    for (const space of plan.spaces) {
      try {
        await grantAccess(pinned, space, session.userId);
        done.push(`gave it access to ${space.name}`);
      } catch (error) {
        problems.push(
          `Add "${plan.clientName}" to the space ${space.name} with ${roleLabels(space)}. Qlik Cloud refused it here: ${errorText(error)}`,
        );
      }
    }
    problems.push(...(await findClosedApps(session, plan, sleep)));

    progress("Checking the client's license");
    const license = await findLicenseProblem(pinned, session.subject, plan.clientName);
    if (license) {
      problems.push(license);
    }

    progress(`Saving secrets in ${plan.repository.name}`);
    const values = [plan.tenantUrl, client.id, client.secret];
    for (const [index, name] of requiredGitHubSecrets("oauth").entries()) {
      await setGitHubSecret(gh, plan.repository.name, name, values[index]!);
      done.push(`saved ${name}`);
    }

    // GitHub now has the new secret, so nothing uses the earlier ones.
    for (const hint of plan.existingClient?.secretHints ?? []) {
      const removed = await pinned
        .run(oauthClientSecretRemoveArgs(client.id, hint))
        .catch(() => undefined);
      if (removed?.exitCode !== 0) {
        problems.push(
          `Delete the old secret (${hint}) of "${plan.clientName}" in Qlik Cloud under Administration > OAuth.`,
        );
      }
    }
    return { clientId: client.id, problems };
  } catch (error) {
    // Without this, repeated attempts would reach the limit of five secrets for each client.
    if (client.hint) {
      await pinned.run(oauthClientSecretRemoveArgs(client.id, client.hint)).catch(() => undefined);
    }
    throw new DeploySetupError(
      redactSecretsInText(errorText(error), [client.secret]),
      plan,
      client.id,
      done,
    );
  }
}

export function roleLabels(space: DeploySpace): string {
  return space.roles.map((role) => SPACE_ROLE_LABELS[role] ?? role).join(" and ");
}

async function findClient(
  cli: CliExecutor,
  clientName: string,
  host: string,
): Promise<DeploySetupPlan["existingClient"]> {
  const result = await cli.run(oauthClientListArgs());
  assertAdminResult("qlik oauth-client ls", result, host);
  const client = asArray(extractJsonPayload(result.stdout))
    .map(asRecord)
    .find((entry) => readString(entry, ["clientName"]) === clientName);
  const id = readString(client, ["clientId"]);
  return id
    ? {
        id,
        secretHints: asArray(client?.clientSecrets).flatMap(
          (secret) => readString(asRecord(secret), ["hint"]) ?? [],
        ),
      }
    : undefined;
}

/** The spaces the workflow writes to, and the roles it needs there. */
async function planAccess(
  cli: CliExecutor,
  root: string,
): Promise<Pick<DeploySetupPlan, "spaces" | "apps" | "warnings">> {
  const { defaults } = await readForgeManifest(root);
  const local = (await discoverDownloadedApps(root)).filter((app) => app.appId);
  if (local.length === 0) {
    return {
      spaces: [],
      apps: [],
      warnings: [
        "No apps are downloaded to this folder yet, so the client gets no access to any space. Run this again after you download apps.",
      ],
    };
  }

  const spaces = new Map((await listSpaces(cli)).map((space) => [space.id, space]));
  const cloudApps = new Map((await listApps(cli)).map((app) => [app.id, app]));
  const granted = new Map<string, DeploySpace>();
  const grant = (spaceId: string, role: string): void => {
    const space = granted.get(spaceId) ?? {
      id: spaceId,
      name: spaces.get(spaceId)?.name ?? spaceId,
      roles: [],
    };
    if (!space.roles.includes(role)) {
      space.roles.push(role);
    }
    granted.set(spaceId, space);
  };

  const apps: DeploySetupPlan["apps"] = [];
  const warnings: string[] = [];
  for (const app of local) {
    const cloudApp = cloudApps.get(app.appId);
    if (!cloudApp) {
      warnings.push(`${app.appName} was not found in this tenant.`);
      continue;
    }
    if (!cloudApp.spaceId || cloudApp.spaceId === "personal") {
      warnings.push(
        `${app.appName} is in a personal space, which GitHub cannot reach. Move it to a shared space to deploy it.`,
      );
      continue;
    }
    if (spaces.get(cloudApp.spaceId)?.type.toLowerCase() === "managed") {
      warnings.push(`${app.appName} is a published app. Download the development app to deploy it.`);
      continue;
    }

    apps.push({ id: app.appId, name: app.appName });
    grant(cloudApp.spaceId, "producer");
    if (app.deployScript ?? defaults.deployScript) {
      // "Can edit" does not cover the load script of an app that someone else owns.
      grant(cloudApp.spaceId, "codeveloper");
    }
    if (app.autoPublish ?? defaults.autoPublish) {
      const target = app.publishedAppId
        ? cloudApps.get(app.publishedAppId)?.spaceId
        : app.targetSpaceId;
      if (target) {
        grant(target, "publisher");
      } else {
        warnings.push(`The managed space that ${app.appName} is published to was not found.`);
      }
    }
  }
  return { spaces: [...granted.values()], apps, warnings };
}

async function issueSecret(
  cli: CliExecutor,
  plan: DeploySetupPlan,
): Promise<{ id: string; secret: string; hint?: string }> {
  const { existingClient } = plan;
  const command = existingClient ? "qlik oauth-client client-secret create" : "qlik oauth-client create";
  const result = await cli.run(
    existingClient
      ? oauthClientSecretCreateArgs(existingClient.id)
      : oauthClientCreateArgs(
          plan.clientName,
          `Created by Qlik Forge. GitHub Actions in ${plan.repository.name} uses it to deploy apps.`,
        ),
  );
  assertAdminResult(command, result, plan.tenantHost);

  const record = asRecord(extractJsonPayload(result.stdout));
  const id = existingClient?.id ?? readString(record, ["clientId"]);
  const secret = readString(record, ["clientSecret"]);
  if (!id || !secret) {
    // The output can hold the secret, so it must not be part of the message.
    throw new CliCommandError(
      command,
      `Qlik Cloud did not return a client ID and secret. Look for "${plan.clientName}" under Administration > OAuth, and run the command again.`,
    );
  }
  return { id, secret, hint: readString(record, ["hint"]) };
}

async function grantAccess(cli: CliExecutor, space: DeploySpace, userId: string): Promise<void> {
  const listed = await cli.run(spaceAssignmentListArgs(space.id));
  assertResult("qlik space assignment ls", listed);
  const existing = asArray(extractJsonPayload(listed.stdout))
    .map(asRecord)
    .find((entry) => readString(entry, ["assigneeId"]) === userId);
  const id = readString(existing, ["id"]);
  if (!id) {
    assertResult(
      "qlik space assignment create",
      await cli.run(spaceAssignmentCreateArgs(space.id, userId, space.roles)),
    );
    return;
  }
  const current = asArray(existing?.roles).filter(
    (role): role is string => typeof role === "string",
  );
  const roles = [...new Set([...current, ...space.roles])];
  if (roles.length > current.length) {
    assertResult(
      "qlik space assignment update",
      await cli.run(spaceAssignmentUpdateArgs(space.id, id, roles)),
    );
  }
}

async function findClosedApps(
  session: DeployClientSession,
  plan: DeploySetupPlan,
  sleep: (ms: number) => Promise<void>,
): Promise<string[]> {
  let closed = plan.apps;
  for (let attempt = 0; closed.length > 0 && attempt < RETRIES; attempt += 1) {
    if (attempt > 0) {
      await sleep(RETRY_DELAY_MS);
    }
    const next: typeof closed = [];
    for (const app of closed) {
      if (!(await session.canOpenApp(app.id).catch(() => false))) {
        next.push(app);
      }
    }
    closed = next;
  }
  return closed.map(
    (app) => `"${plan.clientName}" cannot open ${app.name}. Check its role in the space of that app.`,
  );
}

async function retry<T>(
  sleep: (ms: number) => Promise<void>,
  task: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      if (attempt >= RETRIES) {
        throw error;
      }
      await sleep(RETRY_DELAY_MS);
    }
  }
}

function assertAdminResult(command: string, result: CliResult, host: string): void {
  if (result.exitCode !== 0 && isAccessDeniedText(combinedOutput(result))) {
    throw new NotTenantAdminError(host);
  }
  assertResult(command, result);
}

function assertResult(command: string, result: CliResult): void {
  if (result.exitCode !== 0) {
    // stdout can hold a new secret. qlik-cli writes errors to stderr.
    throw new CliCommandError(command, result.stderr.trim() || `exit ${result.exitCode}`);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
