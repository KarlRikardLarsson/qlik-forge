import {
  oauthClientCreateArgs,
  oauthClientListArgs,
  oauthClientSecretCreateArgs,
  oauthClientSecretRemoveArgs,
  spaceAssignmentCreateArgs,
  spaceAssignmentListArgs,
  spaceAssignmentUpdateArgs,
} from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import { CliCommandError, HypersmithError } from "../errors";
import { isAccessDeniedText } from "../parsers/access";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import type { CliExecutor, CliResult } from "../types";

/** One client for each tenant. Its repositories share it, each with a secret of its own. */
export const SHARED_CLIENT_NAME = "Hypersmith";
/** Tenants that were set up before the rename still have a client with this name, and keep it. */
const LEGACY_SHARED_CLIENT_NAME = "Qlik Forge";

export function isSharedClient(name: string): boolean {
  return name === SHARED_CLIENT_NAME || name === LEGACY_SHARED_CLIENT_NAME;
}

/** Qlik Cloud's limit for one client. */
const MAX_SECRETS = 5;
export const RETRIES = 5;
export const RETRY_DELAY_MS = 2_000;

export type Sleep = (ms: number) => Promise<void>;
export const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SPACE_ROLE_LABELS: Record<string, string> = {
  consumer: "Can view",
  dataconsumer: "Can consume data",
  producer: "Can edit",
  codeveloper: "Can edit data in applications",
  publisher: "Can publish",
};

export interface ClientSpace {
  id: string;
  name: string;
  roles: string[];
}

export interface OauthClient {
  id: string;
  name: string;
  secretHints: string[];
}

export interface ClientSecret {
  clientId: string;
  secret: string;
  /** What Qlik Cloud calls the secret. It does not reveal it. */
  hint?: string;
}

export class NotTenantAdminError extends HypersmithError {
  constructor(host: string) {
    super(
      "NOT_TENANT_ADMIN",
      `Only a tenant admin can create OAuth clients in ${host}, and the active login is not one. Nothing was created. If you are an admin, switch to your own login first.`,
    );
    this.name = "NotTenantAdminError";
  }
}

/** The active context can change in a terminal at any time, so every command names its context. */
export function pinContext(cli: CliExecutor, contextName: string): CliExecutor {
  return {
    contextName,
    run: (args, options) => cli.run(withContextFlag(args, contextName), options),
  };
}

/** Local qlik-cli commands stay unbound. A command that already names a context keeps that name. */
export function withContextFlag(args: string[], contextName: string): string[] {
  if (!contextName || args[0] === "context" || args[0] === "version" || args.includes("--context")) {
    return args;
  }
  return [...args, "--context", contextName];
}

export function roleLabels(space: ClientSpace): string {
  return space.roles.map((role) => SPACE_ROLE_LABELS[role] ?? role).join(" and ");
}

export async function listClients(cli: CliExecutor, host: string): Promise<OauthClient[]> {
  const result = await cli.run(oauthClientListArgs());
  assertAdminResult("qlik oauth-client ls", result, host);
  return asArray(extractJsonPayload(result.stdout)).flatMap((entry) => {
    const client = asRecord(entry);
    const id = readString(client, ["clientId"]);
    const name = readString(client, ["clientName"]);
    return id && name ? [{ id, name, secretHints: hints(client) }] : [];
  });
}

/** Creates the client, or one more secret for a client that exists. Its other secrets keep working. */
export async function issueSecret(
  cli: CliExecutor,
  host: string,
  name: string,
  existing: OauthClient | undefined,
): Promise<ClientSecret> {
  if (existing && existing.secretHints.length >= MAX_SECRETS) {
    throw new HypersmithError(
      "TOO_MANY_SECRETS",
      `"${name}" has ${existing.secretHints.length} secrets, and Qlik Cloud allows ${MAX_SECRETS}. Delete one that nobody uses under Administration > OAuth, and try again.`,
    );
  }
  const command = existing ? "qlik oauth-client client-secret create" : "qlik oauth-client create";
  const result = await cli.run(
    existing
      ? oauthClientSecretCreateArgs(existing.id)
      : oauthClientCreateArgs(name, "Created by Hypersmith. GitHub Actions uses it to deploy apps."),
  );
  assertAdminResult(command, result, host);

  const record = asRecord(extractJsonPayload(result.stdout));
  const clientId = existing?.id ?? readString(record, ["clientId"]);
  const secret = readString(record, ["clientSecret"]);
  if (!clientId || !secret) {
    // The output can hold the secret, so it must not be part of the message.
    throw new CliCommandError(
      command,
      `Qlik Cloud did not return a client ID and secret. Look for "${name}" under Administration > OAuth, and run the command again.`,
    );
  }
  return { clientId, secret, hint: readString(record, ["hint"]) ?? hints(record)[0] };
}

/** Whether the secret is gone. */
export async function removeSecret(cli: CliExecutor, clientId: string, hint: string): Promise<boolean> {
  const removed = await cli.run(oauthClientSecretRemoveArgs(clientId, hint)).catch(() => undefined);
  return removed?.exitCode === 0;
}

export async function grantAccess(cli: CliExecutor, space: ClientSpace, userId: string): Promise<void> {
  const listed = await cli.run(spaceAssignmentListArgs(space.id));
  assertResult("qlik space assignment ls", listed);
  const existing = asArray(extractJsonPayload(listed.stdout))
    .map(asRecord)
    .find((entry) => readString(entry, ["assigneeId"]) === userId);
  const id = readString(existing, ["id"]);
  if (!id) {
    assertResult(
      "qlik space assignment create",
      await cli.run(spaceAssignmentCreateArgs(space.id, userId, space.roles)),
    );
    return;
  }
  const current = asArray(existing?.roles).filter(
    (role): role is string => typeof role === "string",
  );
  const roles = [...new Set([...current, ...space.roles])];
  if (roles.length > current.length) {
    assertResult(
      "qlik space assignment update",
      await cli.run(spaceAssignmentUpdateArgs(space.id, id, roles)),
    );
  }
}

export async function retry<T>(
  sleep: Sleep,
  task: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      if (attempt >= RETRIES) {
        throw error;
      }
      await sleep(RETRY_DELAY_MS);
    }
  }
}

function assertAdminResult(command: string, result: CliResult, host: string): void {
  if (result.exitCode !== 0 && isAccessDeniedText(combinedOutput(result))) {
    throw new NotTenantAdminError(host);
  }
  assertResult(command, result);
}

function assertResult(command: string, result: CliResult): void {
  if (result.exitCode !== 0) {
    // stdout can hold a new secret. qlik-cli writes errors to stderr.
    throw new CliCommandError(command, result.stderr.trim() || `exit ${result.exitCode}`);
  }
}

function hints(client: Record<string, unknown> | undefined): string[] {
  return asArray(client?.clientSecrets).flatMap((secret) => readString(asRecord(secret), ["hint"]) ?? []);
}
