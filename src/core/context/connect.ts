import {
  contextCreateApiKeyArgs,
  contextCreateOauthArgs,
  contextRemoveArgs,
  contextUseArgs,
  userMeArgs,
} from "../cli/commands";
import { redactSecretsInText, secretValuesFromArgs } from "../cli/redact";
import { combinedOutput } from "../cli/runner";
import { CliCommandError } from "../errors";
import { parseUserMe } from "../parsers/user";
import type { CliExecutor, QlikUser } from "../types";
import { normalizeContextName, normalizeTenantUrl } from "./tenant";

export type TenantAuthMethod = "api-key" | "oauth";

export interface ConnectTenantRequest {
  name: string;
  tenantUrl: string;
  authMethod: TenantAuthMethod;
  apiKey?: string;
  clientId?: string;
  clientSecret?: string;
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
  const createArgs = buildCreateArgs(name, tenantUrl, request);
  const secrets = secretValuesFromArgs(createArgs);

  const created = await cli.run(createArgs, { timeoutMs: 30_000 });
  if (created.exitCode !== 0) {
    throw new CliCommandError(
      "qlik context create",
      redactSecretsInText(combinedOutput(created) || `exit ${created.exitCode}`, secrets),
    );
  }

  const used = await cli.run(contextUseArgs(name), { timeoutMs: 15_000 });
  if (used.exitCode !== 0) {
    throw new CliCommandError(
      "qlik context use",
      redactSecretsInText(combinedOutput(used) || `exit ${used.exitCode}`, secrets),
    );
  }

  const verified = await cli.run(userMeArgs(), { timeoutMs: 20_000 });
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

  return { name, tenantUrl, user };
}

export async function removeContext(cli: CliExecutor, name: string): Promise<void> {
  const contextName = normalizeContextName(name);
  const result = await cli.run(contextRemoveArgs(contextName), { timeoutMs: 15_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError(
      "qlik context rm",
      combinedOutput(result) || `exit ${result.exitCode}`,
    );
  }
}

export function formatConnectedUser(user: QlikUser): string {
  if (user.name && user.subject) {
    return `${user.name} (${user.subject})`;
  }
  return user.name || user.subject || user.id;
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
