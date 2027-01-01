import { existsSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { asRecord, readString } from "../parsers/json";
import { dataDir } from "../layout/paths";
import { readForgeManifest, writeForgeManifest } from "../layout/manifest";
import type { QlikContext } from "../types";
import { tenantHost } from "./mismatch";
import { normalizeTenantUrl } from "./tenant";

/** Folder binding. Tenant URL and context name only. Never a key or secret. */
export interface FolderTenantBinding {
  tenantUrl: string;
  context: string;
}

/** The 0.29.0 file. Read once, copied into the manifest, then deleted. */
export function tenantBindingPath(workspaceRoot: string): string {
  return join(workspaceRoot, dataDir(workspaceRoot), "tenant.json");
}

export async function readFolderTenant(workspaceRoot: string): Promise<FolderTenantBinding | undefined> {
  await migrateLegacyTenantFile(workspaceRoot);
  const tenant = (await readForgeManifest(workspaceRoot)).tenant;
  if (!tenant?.url) {
    return undefined;
  }
  try {
    return { tenantUrl: normalizeTenantUrl(tenant.url), context: tenant.context.trim() };
  } catch {
    return undefined;
  }
}

export async function writeFolderTenant(workspaceRoot: string, binding: FolderTenantBinding): Promise<void> {
  const tenant = {
    url: normalizeTenantUrl(binding.tenantUrl),
    context: binding.context.trim(),
  };
  const manifest = await readForgeManifest(workspaceRoot);
  await writeForgeManifest(workspaceRoot, { ...manifest, tenant });
  await removeLegacyTenantFile(workspaceRoot);
  const { refreshAgentsIfInstalled } = await import("../agents/setup.js");
  await refreshAgentsIfInstalled(workspaceRoot);
}

/**
 * Copies `.hypersmith/tenant.json` into the manifest once. A broken file, a missing
 * context, or a write error leaves the folder usable.
 */
async function migrateLegacyTenantFile(workspaceRoot: string): Promise<void> {
  const legacy = tenantBindingPath(workspaceRoot);
  if (!existsSync(legacy)) {
    return;
  }
  try {
    const record = asRecord(JSON.parse(await readFile(legacy, "utf8")) as unknown);
    const rawUrl = readString(record, ["tenantUrl", "url"]);
    const context = readString(record, ["context"]) ?? "";
    const manifest = await readForgeManifest(workspaceRoot);
    if (rawUrl && !manifest.tenant?.url) {
      await writeForgeManifest(workspaceRoot, {
        ...manifest,
        tenant: { url: normalizeTenantUrl(rawUrl), context },
      });
    }
    if (rawUrl || manifest.tenant?.url) {
      await unlink(legacy);
    }
  } catch {
    // A bad legacy file must not stop downloads, builds, or the command line.
  }
}

async function removeLegacyTenantFile(workspaceRoot: string): Promise<void> {
  try {
    await unlink(tenantBindingPath(workspaceRoot));
  } catch {
    // Already gone.
  }
}

/**
 * The local context for a folder binding. The tenant URL decides. The saved
 * context name is used only when that login belongs to the same tenant.
 */
export function resolveFolderContext(
  binding: FolderTenantBinding,
  contexts: QlikContext[],
): QlikContext | undefined {
  let host: string;
  try {
    host = new URL(binding.tenantUrl).host.toLowerCase();
  } catch {
    return undefined;
  }
  const named = contexts.find((context) => context.name === binding.context);
  if (named && tenantHost(named) === host) {
    return named;
  }
  return contexts.find((context) => tenantHost(context) === host);
}
