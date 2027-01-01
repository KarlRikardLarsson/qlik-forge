import { listContexts } from "../catalog";
import { readForgeManifest } from "../layout/manifest";
import { HypersmithError } from "../errors";
import type { CliExecutor, QlikContext } from "../types";

/** The host identifies a tenant. Context names are local, so two computers can use different ones. */
export function tenantHost(context: QlikContext | undefined): string | undefined {
  if (!context?.server) {
    return undefined;
  }
  try {
    return new URL(context.server).host.toLowerCase();
  } catch {
    return undefined;
  }
}

/** Undefined when qlik-cli cannot tell, which must not stop a download. */
export async function activeTenantHost(cli: CliExecutor): Promise<string | undefined> {
  const contexts = await listContexts(cli).catch(() => []);
  const active = cli.contextName
    ? contexts.find((context) => context.name === cli.contextName)
    : contexts.find((context) => context.current);
  return tenantHost(active);
}

/**
 * The tenants a folder's apps came from, when the active tenant is not one of them.
 * Empty when they match, or when an older download did not record its tenant.
 */
export async function findTenantMismatch(
  root: string,
  activeHost: string | undefined,
  appId?: string,
): Promise<string[]> {
  if (!activeHost) {
    return [];
  }
  const { apps } = await readForgeManifest(root);
  const target = apps.find((app) => app.appId === appId);
  const recorded = (target ? [target] : apps).flatMap((app) => app.tenant ?? []);
  return recorded.includes(activeHost) ? [] : [...new Set(recorded)];
}

export class TenantMismatchError extends HypersmithError {
  constructor(recorded: string[], activeHost: string) {
    super(
      "TENANT_MISMATCH",
      `The apps in this folder were downloaded from ${recorded.join(", ")}, but the active tenant is ${activeHost}. Nothing was changed. Switch to the right context, or run the command in the right folder.`,
    );
    this.name = "TenantMismatchError";
  }
}

/** For callers that cannot ask a person, such as the command line. */
export async function assertFolderTenant(
  cli: CliExecutor,
  root: string,
  appId: string,
): Promise<void> {
  const activeHost = await activeTenantHost(cli);
  const recorded = await findTenantMismatch(root, activeHost, appId);
  if (activeHost && recorded.length > 0) {
    throw new TenantMismatchError(recorded, activeHost);
  }
}
