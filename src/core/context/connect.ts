import { contextCreateArgs, contextRemoveArgs, contextUpdateArgs, contextUseArgs, userMeArgs } from "../cli/commands";
import { redactSecretsInText } from "../cli/redact";
import { combinedOutput, runChecked } from "../cli/runner";
import { withQlikSecretConfig } from "../cli/secretConfig";
import { CliCommandError } from "../errors";
import { parseUserMe } from "../parsers/user";
import type { CliExecutor, QlikUser } from "../types";
import { readStoredApiKey } from "./apiKey";
import { normalizeContextName, normalizeTenantUrl } from "./tenant";

export type TenantAuthMethod = "api-key" | "oauth";

export interface ConnectTenantRequest {
  name: string;
  tenantUrl: string;
  authMethod: TenantAuthMethod;
  apiKey?: string;
  clientId?: string;
  clientSecret?: string;
  /** Replaces the context that already has this name. */
  replace?: boolean;
}

export interface ConnectTenantResult {
  name: string;
  tenantUrl: string;
  user: QlikUser;
}

export async function connectTenant(
  cli: CliExecutor,
  request: ConnectTenantRequest,
): Promise<ConnectTenantResult> {
  const name = normalizeContextName(request.name);
  const tenantUrl = normalizeTenantUrl(request.tenantUrl);
  const secrets = credentialSecrets(request);

  if (request.replace) {
    return replaceTenant(cli, { ...request, name, tenantUrl }, secrets);
  }
  return createAndVerify(cli, { ...request, name, tenantUrl }, secrets);
}

export async function removeContext(cli: CliExecutor, name: string): Promise<void> {
  const contextName = normalizeContextName(name);
  await runChecked(cli, "qlik context rm", contextRemoveArgs(contextName), 15_000);
}

export function formatConnectedUser(user: QlikUser): string {
  if (user.name && user.subject) {
    return `${user.name} (${user.subject})`;
  }
  return user.name || user.subject || user.id;
}

async function createAndVerify(
  cli: CliExecutor,
  request: ConnectTenantRequest,
  secrets: string[],
): Promise<ConnectTenantResult> {
  const created = await withQlikSecretConfig(credentialFields(request), (configPath) =>
    cli.run(contextCreateArgs(request.name, request.tenantUrl, configPath), { timeoutMs: 30_000 }),
  );
  if (created.exitCode !== 0) {
    throw new CliCommandError(
      "qlik context create",
      redactSecretsInText(combinedOutput(created) || `exit ${created.exitCode}`, secrets),
    );
  }
  return activateAndVerify(cli, request.name, request.tenantUrl, secrets);
}

/**
 * Checks the new credentials on a temporary context, then updates the existing
 * one. A bad key never removes the context the person is already using.
 */
async function replaceTenant(
  cli: CliExecutor,
  request: ConnectTenantRequest,
  secrets: string[],
): Promise<ConnectTenantResult> {
  const previousKey = request.authMethod === "api-key" ? await readStoredApiKey(request.name) : undefined;
  const allSecrets = previousKey ? [...secrets, previousKey] : secrets;
  const probe = probeContextName(request.name);
  await cli.run(contextRemoveArgs(probe), { timeoutMs: 15_000 }).catch(() => undefined);

  const created = await withQlikSecretConfig(credentialFields(request), (configPath) =>
    cli.run(contextCreateArgs(probe, request.tenantUrl, configPath), { timeoutMs: 30_000 }),
  );
  if (created.exitCode !== 0) {
    throw new CliCommandError(
      "qlik context create",
      redactSecretsInText(combinedOutput(created) || `exit ${created.exitCode}`, allSecrets),
    );
  }

  try {
    await verifyContext(cli, probe, allSecrets);
    const updated = await withQlikSecretConfig(credentialFields(request), (configPath) =>
      cli.run(contextUpdateArgs(request.name, request.tenantUrl, configPath), { timeoutMs: 30_000 }),
    );
    if (updated.exitCode !== 0) {
      throw new CliCommandError(
        "qlik context update",
        redactSecretsInText(combinedOutput(updated) || `exit ${updated.exitCode}`, allSecrets),
      );
    }
    try {
      return await activateAndVerify(cli, request.name, request.tenantUrl, allSecrets);
    } catch (error) {
      if (previousKey) {
        await withQlikSecretConfig({ "api-key": previousKey }, (configPath) =>
          cli.run(contextUpdateArgs(request.name, request.tenantUrl, configPath), { timeoutMs: 30_000 }),
        ).catch(() => undefined);
        await cli.run(contextUseArgs(request.name), { timeoutMs: 15_000 }).catch(() => undefined);
      }
      throw error;
    }
  } finally {
    await cli.run(contextRemoveArgs(probe), { timeoutMs: 15_000 }).catch(() => undefined);
  }
}

async function activateAndVerify(
  cli: CliExecutor,
  name: string,
  tenantUrl: string,
  secrets: string[],
): Promise<ConnectTenantResult> {
  const used = await cli.run(contextUseArgs(name), { timeoutMs: 15_000 });
  if (used.exitCode !== 0) {
    throw new CliCommandError(
      "qlik context use",
      redactSecretsInText(combinedOutput(used) || `exit ${used.exitCode}`, secrets),
    );
  }
  const user = await verifyContext(cli, undefined, secrets);
  return { name, tenantUrl, user };
}

async function verifyContext(
  cli: CliExecutor,
  context: string | undefined,
  secrets: string[],
): Promise<QlikUser> {
  const verified = await cli.run(userMeArgs(context), { timeoutMs: 20_000 });
  if (verified.exitCode !== 0) {
    throw new CliCommandError(
      "qlik user me",
      redactSecretsInText(combinedOutput(verified) || `exit ${verified.exitCode}`, secrets),
    );
  }
  const user = parseUserMe(verified.stdout || verified.stderr);
  if (!user) {
    throw new CliCommandError("qlik user me", "Could not read the connected user.");
  }
  return user;
}

function probeContextName(name: string): string {
  return `${name}-renew`;
}

function credentialSecrets(request: ConnectTenantRequest): string[] {
  if (request.authMethod === "api-key") {
    const apiKey = request.apiKey?.trim() ?? "";
    if (!apiKey) {
      throw new Error("API key is required.");
    }
    return [apiKey];
  }
  const clientId = request.clientId?.trim() ?? "";
  const clientSecret = request.clientSecret?.trim() ?? "";
  if (!clientId || !clientSecret) {
    throw new Error("OAuth client ID and client secret are required.");
  }
  return [clientSecret];
}

function credentialFields(request: ConnectTenantRequest): Record<string, string> {
  if (request.authMethod === "api-key") {
    return { "api-key": request.apiKey?.trim() ?? "" };
  }
  return {
    "oauth-client-id": request.clientId?.trim() ?? "",
    "oauth-client-secret": request.clientSecret?.trim() ?? "",
  };
}
