import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { asRecord, readString } from "../parsers/json";
import { dataDir } from "../layout/paths";
import type { QlikContext } from "../types";
import { tenantHost } from "./mismatch";
import { normalizeContextName, normalizeTenantUrl } from "./tenant";

/** Folder binding. Tenant URL and context name only. Never a key or secret. */
export interface FolderTenantBinding {
  tenantUrl: string;
  context: string;
}

export function tenantBindingPath(workspaceRoot: string): string {
  return join(workspaceRoot, dataDir(workspaceRoot), "tenant.json");
}

export async function readFolderTenant(workspaceRoot: string): Promise<FolderTenantBinding | undefined> {
  try {
    const record = asRecord(JSON.parse(await readFile(tenantBindingPath(workspaceRoot), "utf8")) as unknown);
    const tenantUrl = readString(record, ["tenantUrl"]);
    const context = readString(record, ["context"]);
    if (!tenantUrl || !context) {
      return undefined;
    }
    return { tenantUrl: normalizeTenantUrl(tenantUrl), context: normalizeContextName(context) };
  } catch {
    return undefined;
  }
}

export async function writeFolderTenant(workspaceRoot: string, binding: FolderTenantBinding): Promise<void> {
  const next: FolderTenantBinding = {
    tenantUrl: normalizeTenantUrl(binding.tenantUrl),
    context: normalizeContextName(binding.context),
  };
  const filePath = tenantBindingPath(workspaceRoot);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(next, ["tenantUrl", "context"], 2)}\n`, "utf8");
}

/**
 * The local context for a folder binding. Prefer the saved name. If that name is
 * missing, use a context for the same tenant host.
 */
export function resolveFolderContext(
  binding: FolderTenantBinding,
  contexts: QlikContext[],
): QlikContext | undefined {
  const named = contexts.find((context) => context.name === binding.context);
  if (named) {
    return named;
  }
  let host: string;
  try {
    host = new URL(binding.tenantUrl).host.toLowerCase();
  } catch {
    return undefined;
  }
  return contexts.find((context) => tenantHost(context) === host);
}
