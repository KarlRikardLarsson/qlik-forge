import {
  contextCreateApiKeyArgs,
  contextCreateOauthArgs,
  contextRemoveArgs,
  contextUpdateApiKeyArgs,
  contextUpdateOauthArgs,
  contextUseArgs,
  userMeArgs,
} from "../cli/commands";
import { redactSecretsInText, secretValuesFromArgs } from "../cli/redact";
import { combinedOutput, runChecked } from "../cli/runner";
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
  if (request.replace) {
    return replaceTenant(cli, { ...request, name, tenantUrl });
  }
  return createAndVerify(cli, { ...request, name, tenantUrl });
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
): Promise<ConnectTenantResult> {
  const createArgs = buildCreateArgs(request.name, request.tenantUrl, request);
  const secrets = secretValuesFromArgs(createArgs);
  const created = await cli.run(createArgs, { timeoutMs: 30_000 });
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
): Promise<ConnectTenantResult> {
  const previousKey = request.authMethod === "api-key" ? await readStoredApiKey(request.name) : undefined;
  const probe = probeContextName(request.name);
  await cli.run(contextRemoveArgs(probe), { timeoutMs: 15_000 }).catch(() => undefined);
  const createArgs = buildCreateArgs(probe, request.tenantUrl, request);
  const secrets = [
    ...secretValuesFromArgs(createArgs),
    ...(previousKey ? [previousKey] : []),
  ];

  const created = await cli.run(createArgs, { timeoutMs: 30_000 });
  if (created.exitCode !== 0) {
    throw new CliCommandError(
      "qlik context create",
      redactSecretsInText(combinedOutput(created) || `exit ${created.exitCode}`, secrets),
    );
  }

  try {
    await verifyContext(cli, probe, secrets);
    const updateArgs = buildUpdateArgs(request.name, request.tenantUrl, request);
    const updated = await cli.run(updateArgs, { timeoutMs: 30_000 });
    if (updated.exitCode !== 0) {
      throw new CliCommandError(
        "qlik context update",
        redactSecretsInText(combinedOutput(updated) || `exit ${updated.exitCode}`, secrets),
      );
    }
    try {
      return await activateAndVerify(cli, request.name, request.tenantUrl, secrets);
    } catch (error) {
      if (previousKey) {
        await cli
          .run(contextUpdateApiKeyArgs(request.name, request.tenantUrl, previousKey), { timeoutMs: 30_000 })
          .catch(() => undefined);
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

function buildCreateArgs(
  name: string,
  tenantUrl: string,
  request: ConnectTenantRequest,
): string[] {
  if (request.authMethod === "api-key") {
    const apiKey = request.apiKey?.trim() ?? "";
    if (!apiKey) {
      throw new Error("API key is required.");
    }
    return contextCreateApiKeyArgs(name, tenantUrl, apiKey);
  }

  const clientId = request.clientId?.trim() ?? "";
  const clientSecret = request.clientSecret?.trim() ?? "";
  if (!clientId || !clientSecret) {
    throw new Error("OAuth client ID and client secret are required.");
  }
  return contextCreateOauthArgs(name, tenantUrl, clientId, clientSecret);
}

function buildUpdateArgs(
  name: string,
  tenantUrl: string,
  request: ConnectTenantRequest,
): string[] {
  if (request.authMethod === "api-key") {
    const apiKey = request.apiKey?.trim() ?? "";
    if (!apiKey) {
      throw new Error("API key is required.");
    }
    return contextUpdateApiKeyArgs(name, tenantUrl, apiKey);
  }

  const clientId = request.clientId?.trim() ?? "";
  const clientSecret = request.clientSecret?.trim() ?? "";
  if (!clientId || !clientSecret) {
    throw new Error("OAuth client ID and client secret are required.");
  }
  return contextUpdateOauthArgs(name, tenantUrl, clientId, clientSecret);
}
