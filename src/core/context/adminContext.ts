import { listContexts } from "../catalog";
import { userMeArgs } from "../cli/commands";
import { listClients, NotTenantAdminError, pinContext } from "../cloud/oauthClient";
import { HypersmithError } from "../errors";
import { isOauthBotSubject, parseUserMe } from "../parsers/user";
import type { CliExecutor, QlikContext, QlikUser } from "../types";
import { tenantHost } from "./mismatch";

export interface AdminContexts {
  /** The active context. */
  active: string;
  host: string;
  /** The contexts that can create OAuth clients. The active one comes alone, when it can. */
  admins: string[];
  /** Whether the active context is an OAuth client's bot user. */
  isClient: boolean;
}

/** Which contexts on this computer can manage OAuth clients in the active tenant. Changes nothing. */
export async function findAdminContexts(cli: CliExecutor, activeName = cli.contextName): Promise<AdminContexts> {
  const contexts = await listContexts(cli);
  const active = activeName
    ? contexts.find((entry) => entry.name === activeName)
    : contexts.find((entry) => entry.current);
  const host = tenantHost(active);
  if (!active || !host) {
    throw new HypersmithError("NO_TENANT", "Connect to a Qlik Cloud tenant first.");
  }
  if (await isAdmin(cli, active, host)) {
    return { active: active.name, host, admins: [active.name], isClient: false };
  }
  const others = contexts.filter((entry) => entry !== active && tenantHost(entry) === host);
  const [user, ...usable] = await Promise.all([
    readUser(cli, active.name),
    // A context with an expired key is of no use here, and no reason to stop.
    ...others.map((entry) => isAdmin(cli, entry, host).catch(() => false)),
  ]);
  return {
    active: active.name,
    host,
    admins: others.filter((_, index) => usable[index]).map(({ name }) => name),
    isClient: isOauthBotSubject(user?.subject),
  };
}

export interface ActiveLogin {
  name: string;
  server: string;
  /** Whether it is an OAuth client's bot user, whose personal space nobody can open. */
  isClient: boolean;
  /** Contexts for the same tenant that are a person's. Empty when the active one is. */
  personal: string[];
}

/** Whose login is active, and which others on this computer are a person's. Changes nothing. */
export async function findPersonalContexts(cli: CliExecutor, activeName = cli.contextName): Promise<ActiveLogin> {
  const contexts = await listContexts(cli);
  const active = activeName
    ? contexts.find((entry) => entry.name === activeName)
    : contexts.find((entry) => entry.current);
  const host = tenantHost(active);
  if (!active?.server || !host) {
    throw new HypersmithError("NO_TENANT", "Connect to a Qlik Cloud tenant first.");
  }
  const login = { name: active.name, server: active.server };
  if (!isOauthBotSubject((await readUser(cli, active.name))?.subject)) {
    return { ...login, isClient: false, personal: [] };
  }
  const others = contexts.filter((entry) => entry !== active && tenantHost(entry) === host);
  const users = await Promise.all(others.map(({ name }) => readUser(cli, name)));
  const personal = others.filter((_, index) => users[index] && !isOauthBotSubject(users[index].subject));
  return { ...login, isClient: true, personal: personal.map(({ name }) => name) };
}

/** Undefined when the context does not work, such as one with an expired key. */
async function readUser(cli: CliExecutor, contextName: string): Promise<QlikUser | undefined> {
  try {
    const { stdout, exitCode } = await pinContext(cli, contextName).run(userMeArgs(), { timeoutMs: 20_000 });
    return exitCode === 0 ? parseUserMe(stdout) : undefined;
  } catch {
    return undefined;
  }
}

async function isAdmin(cli: CliExecutor, { name }: QlikContext, host: string): Promise<boolean> {
  try {
    await listClients(pinContext(cli, name), host);
    return true;
  } catch (error) {
    if (error instanceof NotTenantAdminError) {
      return false;
    }
    throw error;
  }
}
