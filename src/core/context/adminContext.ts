import { listContexts } from "../catalog";
import { userMeArgs } from "../cli/commands";
import { listClients, NotTenantAdminError, pinContext } from "../cloud/oauthClient";
import { QlikForgeError } from "../errors";
import { isOauthBotSubject, parseUserMe } from "../parsers/user";
import type { CliExecutor, QlikContext } from "../types";
import { tenantHost } from "./mismatch";

export interface AdminContexts {
  /** The active context. */
  active: string;
  host: string;
  /** The contexts that can create OAuth clients. The active one comes alone, when it can. */
  admins: string[];
  /** Whether the active context is a client's own user, such as the team login's. */
  isClient: boolean;
}

/** Which contexts on this computer can manage OAuth clients in the active tenant. Changes nothing. */
export async function findAdminContexts(cli: CliExecutor): Promise<AdminContexts> {
  const contexts = await listContexts(cli);
  const active = contexts.find((entry) => entry.current);
  const host = tenantHost(active);
  if (!active || !host) {
    throw new QlikForgeError("NO_TENANT", "Connect to a Qlik Cloud tenant first.");
  }
  if (await isAdmin(cli, active, host)) {
    return { active: active.name, host, admins: [active.name], isClient: false };
  }
  const others = contexts.filter((entry) => entry !== active && tenantHost(entry) === host);
  const [user, ...usable] = await Promise.all([
    pinContext(cli, active.name)
      .run(userMeArgs(), { timeoutMs: 20_000 })
      .then(({ stdout }) => parseUserMe(stdout))
      .catch(() => undefined),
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
