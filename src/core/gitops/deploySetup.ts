import { redactSecretsInText } from "../cli/redact";
import {
  defaultSleep,
  grantAccess,
  issueSecret,
  isSharedClient,
  listClients,
  pinContext,
  removeSecret,
  retry,
  RETRIES,
  RETRY_DELAY_MS,
  roleLabels,
  SHARED_CLIENT_NAME,
  type ClientSpace,
  type OauthClient,
  type Sleep,
} from "../cloud/oauthClient";
import { listApps, listContexts, listSpaces } from "../catalog";
import { findTenantMismatch, tenantHost } from "../context/mismatch";
import { normalizeTenantUrl } from "../context/tenant";
import { errorMessage, HypersmithError } from "../errors";
import { discoverDownloadedApps, readForgeManifest } from "../layout/manifest";
import type { CliExecutor } from "../types";
import { deployClientSignIn, type DeployClientSession, type SignInDeployClient } from "./deployClient";
import { findLicenseProblem } from "./deployLicense";
import {
  defaultGitHubCli,
  listGitHubCredentialNames,
  readGitHubRepository,
  readGitHubVariable,
  setGitHubSecret,
  setGitHubVariable,
  type GitHubCli,
  type GitHubRepository,
} from "./github";
import { legacyOauthSecretNames, requiredGitHubSecrets, requiredGitHubVariables } from "./workflow";

/** What the setup will do. Making a plan changes nothing. */
export interface DeploySetupPlan {
  contextName: string;
  tenantUrl: string;
  tenantHost: string;
  repository: GitHubRepository;
  clientName: string;
  /** Set when an earlier setup created the client. */
  existingClient?: OauthClient;
  /** The secrets that only this repository uses. They are deleted once GitHub has a new one. */
  replacedSecrets: string[];
  /** The client that this repository had before it moved to the shared one. */
  previousClient?: string;
  spaces: ClientSpace[];
  /** The spaces to choose from. Only when no apps are downloaded, because the apps decide otherwise. */
  choices: ClientSpace[];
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
  sleep?: Sleep;
  onProgress?: (message: string) => void;
  cancelled?: () => boolean;
}

/** The setup stopped after it had changed something. */
class DeploySetupError extends HypersmithError {
  constructor(cause: string, plan: DeploySetupPlan, clientId: string, done: string[]) {
    super(
      "DEPLOY_SETUP_INCOMPLETE",
      [
        `GitHub setup stopped: ${cause}`,
        done.length > 0 ? `Already created: ${done.join(", ")}.` : "Nothing was changed.",
        "Try GitHub Again continues with the same GitHub client.",
        // An earlier client can already be in use, so do not suggest deleting it.
        ...(plan.existingClient
          ? []
          : [
              `To undo it instead, ask a tenant admin to delete "${plan.clientName}" (${clientId}).`,
            ]),
      ].join(" "),
    );
    this.name = "DeploySetupError";
  }
}

/** The Actions variable that says which of the shared client's secrets belongs to the repository. */
const SECRET_HINT_VARIABLE = "QLIK_OAUTH_SECRET_HINT";

const NO_APPS_WARNING =
  "No apps are downloaded to this folder yet, so the client gets no access to any space. Run this again after you download apps.";

/** The folder or its repository belongs to another tenant. Nothing was changed. */
export class WrongFolderError extends HypersmithError {
  constructor(
    reason: string,
    readonly help = "",
  ) {
    super("WRONG_FOLDER", reason);
    this.name = "WrongFolderError";
  }
}

/** Earlier versions gave every repository a client of its own. */
function repositoryClientName(repository: string): string {
  return `Qlik Forge deploy: ${repository}`;
}

export async function planDeploySetup(
  cli: CliExecutor,
  root: string,
  gh: GitHubCli = defaultGitHubCli,
  contextName?: string,
): Promise<DeploySetupPlan> {
  const wanted = contextName ?? cli.contextName;
  const context = (await listContexts(cli)).find(({ name, current }) => (wanted ? name === wanted : current));
  const host = tenantHost(context);
  if (!context?.server || !host) {
    throw new HypersmithError("NO_TENANT", "Connect to a Qlik Cloud tenant first.");
  }
  const recorded = await findTenantMismatch(root, host);
  if (recorded.length > 0) {
    throw new WrongFolderError(`Its apps were downloaded from ${recorded.join(", ")}, not from ${host}.`);
  }
  const repository = await readGitHubRepository(root, gh);
  const pinned = pinContext(cli, context.name);
  const { isKnown, ...client } = await planClient(pinned, host, repository.name, gh);
  if (
    !isKnown &&
    [...legacyOauthSecretNames(), ...requiredGitHubVariables("oauth")].some(
      (name) => repository.secretNames.includes(name) || (repository.variableNames ?? []).includes(name),
    )
  ) {
    throw new WrongFolderError(
      `${repository.name} already has Qlik secrets that Hypersmith did not create for ${host}, so it probably deploys to another tenant.`,
      `To move this repository to ${host} anyway, first delete its secrets that start with QLIK_ on GitHub.`,
    );
  }
  const access = await planAccess(pinned, root);
  if (access.noneFound) {
    throw new WrongFolderError(`None of the apps in this folder are in ${host}, so they probably come from another tenant.`);
  }

  return {
    contextName: context.name,
    tenantUrl: normalizeTenantUrl(context.server),
    tenantHost: host,
    repository,
    ...client,
    spaces: access.spaces,
    choices: access.choices,
    apps: access.apps,
    warnings: access.warnings,
  };
}

/** The plan with the spaces that the person chose, for a folder without apps. */
export function withSpaces(plan: DeploySetupPlan, spaces: ClientSpace[]): DeploySetupPlan {
  return { ...plan, spaces, warnings: plan.warnings.filter((warning) => warning !== NO_APPS_WARNING || spaces.length === 0) };
}

/** The same plan with the client that the tenant has now, for another attempt after a failed one. */
export async function withCurrentClient(
  cli: CliExecutor,
  plan: DeploySetupPlan,
  gh: GitHubCli = defaultGitHubCli,
): Promise<DeploySetupPlan> {
  const pinned = pinContext(cli, plan.contextName);
  const { isKnown: _isKnown, ...client } = await planClient(pinned, plan.tenantHost, plan.repository.name, gh);
  return { ...plan, ...client };
}

/** The client that this repository or tenant already uses comes first, so nobody gets a second one. */
function findSharedClient(clients: OauthClient[]): OauthClient | undefined {
  return clients.find(({ name }) => name === SHARED_CLIENT_NAME) ?? clients.find(({ name }) => isSharedClient(name));
}

async function planClient(
  cli: CliExecutor,
  host: string,
  repository: string,
  gh: GitHubCli,
): Promise<
  Pick<DeploySetupPlan, "clientName" | "existingClient" | "replacedSecrets" | "previousClient"> & {
    /** Whether an earlier setup connected the repository to this tenant. */
    isKnown: boolean;
  }
> {
  const clients = await listClients(cli, host);
  const [savedClient, savedHint] = (await readGitHubVariable(gh, repository, SECRET_HINT_VARIABLE))?.split(" ") ?? [];
  const shared = findSharedClient(clients);
  const own = clients.find(({ name }) => name === repositoryClientName(repository));
  const existingClient = shared ?? own;
  return {
    clientName: existingClient?.name ?? SHARED_CLIENT_NAME,
    existingClient,
    replacedSecrets: shared
      ? shared.secretHints.filter((hint) => savedClient === shared.id && hint === savedHint)
      : (own?.secretHints ?? []),
    previousClient: shared && own?.name,
    // The variable is newer than the clients of one repository, so it decides when it is there.
    isKnown: savedClient ? clients.some(({ id }) => id === savedClient) : Boolean(own),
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
  const sleep = deps.sleep ?? defaultSleep;
  const progress = deps.onProgress ?? (() => undefined);
  const stopIfCancelled = (): void => {
    if (deps.cancelled?.()) {
      throw new HypersmithError("DEPLOY_SETUP_CANCELLED", "GitHub setup was cancelled.");
    }
  };

  stopIfCancelled();
  progress(plan.existingClient ? "Creating a new secret for the GitHub client" : "Creating the GitHub client");
  const client = await issueSecret(pinned, plan.tenantHost, plan.clientName, plan.existingClient);
  const done = plan.existingClient ? [] : [`created the GitHub client "${plan.clientName}"`];

  try {
    stopIfCancelled();
    progress("Checking that the client can sign in");
    // A new client can take a few seconds to work.
    const session = await retry(sleep, () => signIn(plan.tenantUrl, client.clientId, client.secret));

    stopIfCancelled();
    progress("Giving the client access to spaces");
    const problems: string[] = [];
    for (const space of plan.spaces) {
      try {
        await grantAccess(pinned, space, session.userId);
        done.push(`gave it access to ${space.name}`);
      } catch (error) {
        problems.push(
          `Add "${plan.clientName}" to the space ${space.name} with ${roleLabels(space)}. Qlik Cloud refused it here: ${errorMessage(error)}`,
        );
      }
    }
    problems.push(...(await findClosedApps(session, plan, sleep)));

    stopIfCancelled();
    progress("Checking the client's license");
    const license = await findLicenseProblem(pinned, session.subject, plan.clientName);
    if (license) {
      problems.push(license);
    }

    // First, so that a setup that stops here can tell the next one which tenant it was for.
    if (client.hint) {
      const saved = await setGitHubVariable(
        gh,
        plan.repository.name,
        SECRET_HINT_VARIABLE,
        `${client.clientId} ${client.hint}`,
      );
      if (!saved) {
        problems.push(
          `GitHub did not save ${SECRET_HINT_VARIABLE}, so the next setup cannot tell which secret of "${plan.clientName}" to delete. The one it uses now is ${client.hint}.`,
        );
      }
    }

    stopIfCancelled();
    progress(`Saving credentials in ${plan.repository.name}`);
    const variables = [plan.tenantUrl, client.clientId];
    for (const [index, name] of requiredGitHubVariables("oauth").entries()) {
      const saved = await setGitHubVariable(gh, plan.repository.name, name, variables[index]!);
      if (!saved) {
        throw new HypersmithError("GITHUB_VARIABLE_FAILED", `GitHub did not save the variable ${name}.`);
      }
      done.push(`saved ${name}`);
    }
    await setGitHubSecret(gh, plan.repository.name, requiredGitHubSecrets("oauth")[0]!, client.secret);
    done.push(`saved ${requiredGitHubSecrets("oauth")[0]}`);

    stopIfCancelled();
    progress("Checking that GitHub can sign in with the client");
    await retry(sleep, () => signIn(plan.tenantUrl, client.clientId, client.secret));
    problems.push(...(await missingGitHubCredentials(gh, plan.repository.name)));

    // GitHub now has the new secret, so nothing uses its earlier one.
    for (const hint of plan.replacedSecrets) {
      if (!(await removeSecret(pinned, client.clientId, hint))) {
        problems.push(
          `Delete the old secret (${hint}) of "${plan.clientName}" in Qlik Cloud under Administration > OAuth.`,
        );
      }
    }
    if (plan.previousClient) {
      problems.push(
        `GitHub no longer uses "${plan.previousClient}". Delete it in Qlik Cloud under Administration > OAuth, and its user under Users, to free its license.`,
      );
    }
    return { clientId: client.clientId, problems };
  } catch (error) {
    // Without this, repeated attempts would reach the limit of five secrets for each client.
    if (client.hint) {
      await removeSecret(pinned, client.clientId, client.hint);
    }
    throw new DeploySetupError(
      redactSecretsInText(errorMessage(error), [client.secret]),
      plan,
      client.clientId,
      done,
    );
  }
}

/** The spaces the workflow writes to, and the roles it needs there. */
async function planAccess(
  cli: CliExecutor,
  root: string,
): Promise<Pick<DeploySetupPlan, "spaces" | "choices" | "apps" | "warnings"> & { noneFound: boolean }> {
  const { defaults } = await readForgeManifest(root);
  const local = (await discoverDownloadedApps(root)).filter((app) => app.appId);
  if (local.length === 0) {
    const roles: Record<string, string[]> = {
      shared: defaults.deployScript === false ? ["producer"] : ["producer", "codeveloper"],
      managed: ["publisher"],
    };
    return {
      spaces: [],
      choices: (await listSpaces(cli)).flatMap(({ id, name, type }) =>
        roles[type.toLowerCase()] ? [{ id, name, roles: roles[type.toLowerCase()]! }] : [],
      ),
      apps: [],
      warnings: [NO_APPS_WARNING],
      noneFound: false,
    };
  }

  const spaces = new Map((await listSpaces(cli)).map((space) => [space.id, space]));
  const cloudApps = new Map((await listApps(cli)).map((app) => [app.id, app]));
  const granted = new Map<string, ClientSpace>();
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
    if ((app.deployScript ?? defaults.deployScript) !== false) {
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
  return {
    spaces: [...granted.values()],
    choices: [],
    apps,
    warnings,
    noneFound: !local.some(({ appId }) => cloudApps.has(appId)),
  };
}

async function missingGitHubCredentials(gh: GitHubCli, repository: string): Promise<string[]> {
  try {
    const stored = await listGitHubCredentialNames(gh, repository);
    return [
      ...requiredGitHubVariables("oauth").filter((name) => !stored.variableNames.includes(name)),
      ...requiredGitHubSecrets("oauth").filter((name) => !stored.secretNames.includes(name)),
    ].map((name) => `GitHub is missing ${name}. Run Create GitHub Integration again.`);
  } catch (error) {
    return [`Could not check GitHub credentials: ${errorMessage(error)}`];
  }
}

/** Writes credentials an admin created, then checks that the client can sign in. */
export async function savePastedGitHubCredentials(
  tenantUrl: string,
  repository: string,
  clientId: string,
  clientSecret: string,
  deps: DeploySetupDeps = {},
): Promise<string[]> {
  const gh = deps.gh ?? defaultGitHubCli;
  const signIn = deps.signIn ?? deployClientSignIn();
  const sleep = deps.sleep ?? defaultSleep;
  await setGitHubVariable(gh, repository, "QLIK_TENANT_URL", tenantUrl);
  await setGitHubVariable(gh, repository, "QLIK_OAUTH_CLIENT_ID", clientId);
  await setGitHubSecret(gh, repository, "QLIK_OAUTH_CLIENT_SECRET", clientSecret);
  await retry(sleep, () => signIn(tenantUrl, clientId, clientSecret));
  return missingGitHubCredentials(gh, repository);
}

async function findClosedApps(
  session: DeployClientSession,
  plan: DeploySetupPlan,
  sleep: Sleep,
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
