import { listContexts, listSpaces } from "../catalog";
import { userListBySubjectArgs } from "../cli/commands";
import { redactSecretsInText } from "../cli/redact";
import { runChecked } from "../cli/runner";
import {
  defaultSleep,
  grantAccess,
  issueSecret,
  listClients,
  pinContext,
  removeSecret,
  retry,
  roleLabels,
  SHARED_CLIENT_NAME,
  type ClientSecret,
  type ClientSpace,
  type OauthClient,
  type Sleep,
} from "../cloud/oauthClient";
import { QlikForgeError } from "../errors";
import { deployClientSignIn, type SignInDeployClient } from "../gitops/deployClient";
import { findLicenseProblem } from "../gitops/deployLicense";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import type { CliExecutor, QlikContext } from "../types";
import { connectTenant } from "./connect";
import { tenantHost } from "./mismatch";
import { defaultContextNameFromTenantUrl, normalizeTenantUrl } from "./tenant";

/** What the team needs in each type of space to download, build, reload, and publish. */
const TEAM_ROLES: Record<string, string[]> = {
  shared: ["producer", "codeveloper"],
  data: ["dataconsumer"],
  managed: ["consumer", "publisher"],
};

export interface TeamLoginPlan {
  /** The admin's context, which creates the client. */
  contextName: string;
  tenantUrl: string;
  tenantHost: string;
  existingClient?: OauthClient;
  /** Every space the client can be added to, with the roles it would get. */
  spaces: ClientSpace[];
}

export interface TeamLoginResult {
  /** The line that colleagues paste. It holds the secret. Undefined when only spaces were added. */
  login?: string;
  /** The context on this computer that now uses the login. */
  contextName?: string;
  /** Things the person has to fix by hand. */
  problems: string[];
}

export interface TeamLoginDeps {
  signIn?: SignInDeployClient;
  sleep?: Sleep;
  onProgress?: (message: string) => void;
}

/** One line, so that it fits in a password manager and in one input box. */
export function formatTeamLogin(tenantUrl: string, { clientId, secret }: ClientSecret): string {
  return [tenantUrl, clientId, secret].join(" ");
}

export function parseTeamLogin(text: string): { tenantUrl: string; clientId: string; clientSecret: string } {
  const [url, clientId, clientSecret, ...rest] = text.trim().split(/\s+/);
  if (!url || !clientId || !clientSecret || rest.length > 0 || !/^https?:\/\//i.test(url)) {
    throw new Error("This is not a team login. It is one line with the tenant's URL, a client ID, and a secret.");
  }
  return { tenantUrl: normalizeTenantUrl(url), clientId, clientSecret };
}

/** Changes nothing. Fails when the context, by default the active one, is not a tenant admin's. */
export async function planTeamLogin(cli: CliExecutor, contextName?: string): Promise<TeamLoginPlan> {
  const context = (await listContexts(cli)).find(({ name, current }) => (contextName ? name === contextName : current));
  const host = tenantHost(context);
  if (!context?.server || !host) {
    throw new QlikForgeError("NO_TENANT", "Connect to a Qlik Cloud tenant as an admin first.");
  }
  const pinned = pinContext(cli, context.name);
  const [clients, spaces] = await Promise.all([listClients(pinned, host), listSpaces(pinned)]);
  return {
    contextName: context.name,
    tenantUrl: normalizeTenantUrl(context.server),
    tenantHost: host,
    existingClient: clients.find(({ name }) => name === SHARED_CLIENT_NAME),
    spaces: spaces.flatMap(({ id, name, type }) => {
      const roles = TEAM_ROLES[type.toLowerCase()];
      return roles && id !== "personal" ? [{ id, name, roles }] : [];
    }),
  };
}

/**
 * Creates the shared client, or a new secret for it, adds it to the spaces, and connects this
 * computer with it. With `spacesOnly`, it only adds the client that exists to more spaces.
 */
export async function runTeamLogin(
  cli: CliExecutor,
  plan: TeamLoginPlan,
  spaces: ClientSpace[],
  { spacesOnly = false, ...deps }: TeamLoginDeps & { spacesOnly?: boolean } = {},
): Promise<TeamLoginResult> {
  const pinned = pinContext(cli, plan.contextName);
  const progress = deps.onProgress ?? (() => undefined);
  const problems: string[] = [];

  if (spacesOnly && plan.existingClient) {
    progress("Adding the client to spaces");
    const user = await findBotUser(pinned, plan.existingClient.id);
    problems.push(...(await addToSpaces(pinned, spaces, user)));
    return { problems };
  }

  progress(plan.existingClient ? "Creating a new secret" : "Creating the OAuth client");
  const client = await issueSecret(pinned, plan.tenantHost, SHARED_CLIENT_NAME, plan.existingClient);
  let session;
  try {
    // A new client can take a few seconds to work.
    session = await retry(deps.sleep ?? defaultSleep, () =>
      (deps.signIn ?? deployClientSignIn())(plan.tenantUrl, client.clientId, client.secret),
    );
  } catch (error) {
    if (client.hint) {
      await removeSecret(pinned, client.clientId, client.hint);
    }
    throw new QlikForgeError(
      "TEAM_LOGIN_FAILED",
      `${redactSecretsInText(errorText(error), [client.secret])}. Run the command again to continue with the client "${SHARED_CLIENT_NAME}".`,
    );
  }

  progress("Adding the client to spaces");
  problems.push(...(await addToSpaces(pinned, spaces, session.userId)));
  progress("Checking the client's license");
  const license = await findLicenseProblem(pinned, session.subject, SHARED_CLIENT_NAME);
  if (license) {
    problems.push(license);
  }

  progress("Connecting this computer");
  const login = formatTeamLogin(plan.tenantUrl, client);
  const target = teamContext(await listContexts(cli), plan);
  try {
    await connectTenant(cli, {
      ...target,
      tenantUrl: plan.tenantUrl,
      authMethod: "oauth",
      clientId: client.clientId,
      clientSecret: client.secret,
    });
    return { login, contextName: target.name, problems };
  } catch (error) {
    problems.push(`This computer is not connected with the team login: ${errorText(error)}`);
    return { login, problems };
  }
}

/** The name of the team's context, which an earlier one for the same tenant makes room for. */
export function teamContext(
  contexts: QlikContext[],
  { tenantUrl, tenantHost: host }: Pick<TeamLoginPlan, "tenantUrl" | "tenantHost">,
): { name: string; replace: boolean } {
  const base = `${defaultContextNameFromTenantUrl(tenantUrl)}-team`;
  for (let next = 1; ; next += 1) {
    const name = next === 1 ? base : `${base}-${next}`;
    const taken = contexts.find((context) => context.name === name);
    if (!taken || tenantHost(taken) === host) {
      return { name, replace: Boolean(taken) };
    }
  }
}

async function addToSpaces(cli: CliExecutor, spaces: ClientSpace[], userId: string): Promise<string[]> {
  const problems: string[] = [];
  for (const space of spaces) {
    try {
      await grantAccess(cli, space, userId);
    } catch (error) {
      problems.push(
        `Add "${SHARED_CLIENT_NAME}" to the space ${space.name} with ${roleLabels(space)}. Qlik Cloud refused it here: ${errorText(error)}`,
      );
    }
  }
  return problems;
}

async function findBotUser(cli: CliExecutor, clientId: string): Promise<string> {
  const { stdout } = await runChecked(cli, "qlik user ls", userListBySubjectArgs(clientId), 30_000);
  const id = asArray(extractJsonPayload(stdout))
    .map(asRecord)
    .flatMap((user) => (readString(user, ["subject"])?.endsWith(clientId) ? (readString(user, ["id"]) ?? []) : []))[0];
  if (!id) {
    throw new QlikForgeError(
      "NO_BOT_USER",
      `"${SHARED_CLIENT_NAME}" has no user in this tenant yet. Run the command again and create a new secret, which signs it in.`,
    );
  }
  return id;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
