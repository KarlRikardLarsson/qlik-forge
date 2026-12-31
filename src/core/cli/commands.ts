/**
 * Argument builders for qlik-cli.
 * `--no-data` is allowed only for read/unbuild/access-check operations.
 * Build, push, and verify must never receive `--no-data`.
 */

/**
 * qlik-cli treats --limit as the total to return and pages in the background.
 * Without a high value, lists are silently cut off at one API page.
 */
export const LIST_LIMIT = "10000";

export function contextListArgs(): string[] {
  return ["context", "ls"];
}

export function contextUseArgs(name: string): string[] {
  return ["context", "use", name];
}

export function contextRemoveArgs(name: string): string[] {
  return ["context", "rm", name];
}

export function contextUpdateApiKeyArgs(name: string, server: string, apiKey: string): string[] {
  return [
    "context",
    "update",
    name,
    "--server",
    server,
    "--server-type",
    "cloud",
    "--api-key",
    apiKey,
  ];
}

export function contextUpdateOauthArgs(
  name: string,
  server: string,
  clientId: string,
  clientSecret: string,
): string[] {
  return [
    "context",
    "update",
    name,
    "--server",
    server,
    "--server-type",
    "cloud",
    "--oauth-client-id",
    clientId,
    "--oauth-client-secret",
    clientSecret,
  ];
}

export function contextCreateApiKeyArgs(
  name: string,
  server: string,
  apiKey: string,
): string[] {
  return [
    "context",
    "create",
    name,
    "--server",
    server,
    "--server-type",
    "cloud",
    "--api-key",
    apiKey,
  ];
}

export function contextCreateOauthArgs(
  name: string,
  server: string,
  clientId: string,
  clientSecret: string,
): string[] {
  return [
    "context",
    "create",
    name,
    "--server",
    server,
    "--server-type",
    "cloud",
    "--oauth-client-id",
    clientId,
    "--oauth-client-secret",
    clientSecret,
  ];
}

export function spaceListArgs(): string[] {
  return ["space", "ls", "--json", "--limit", LIST_LIMIT];
}

export function spaceGetArgs(spaceId: string): string[] {
  return ["space", "get", spaceId, "--json"];
}

export function spaceAssignmentListArgs(spaceId: string): string[] {
  return ["space", "assignment", "ls", "--spaceId", spaceId, "--json", "--limit", LIST_LIMIT];
}

export function spaceAssignmentCreateArgs(
  spaceId: string,
  userId: string,
  roles: string[],
): string[] {
  return [
    "space",
    "assignment",
    "create",
    "--spaceId",
    spaceId,
    "--type",
    "user",
    "--assigneeId",
    userId,
    "--roles",
    roles.join(","),
    "--json",
  ];
}

export function spaceAssignmentUpdateArgs(
  spaceId: string,
  assignmentId: string,
  roles: string[],
): string[] {
  return [
    "space",
    "assignment",
    "update",
    assignmentId,
    "--spaceId",
    spaceId,
    "--roles",
    roles.join(","),
    "--json",
  ];
}

export function oauthClientListArgs(): string[] {
  return ["oauth-client", "ls", "--json", "--limit", LIST_LIMIT];
}

/** A machine-to-machine client. Its space roles decide what it can reach with this scope. */
export function oauthClientCreateArgs(name: string, description: string): string[] {
  return [
    "oauth-client",
    "create",
    "--appType",
    "web",
    "--clientName",
    name,
    "--description",
    description,
    "--allowedGrantTypes",
    "client_credentials",
    "--allowedScopes",
    "user_default",
    "--connectionConfig-consentMethod",
    "trusted",
    "--json",
  ];
}

export function oauthClientSecretCreateArgs(clientId: string): string[] {
  return ["oauth-client", "client-secret", "create", "--oauth-clientId", clientId, "--json"];
}

export function oauthClientSecretRemoveArgs(clientId: string, hint: string): string[] {
  return ["oauth-client", "client-secret", "rm", hint, "--oauth-clientId", clientId];
}

/** Users whose subject contains the text. The bot user of an OAuth client has the client's ID in it. */
export function userListBySubjectArgs(text: string): string[] {
  return ["user", "ls", "--filter", `subject co "${text}"`, "--json"];
}

export function appListArgs(spaceId?: string): string[] {
  const args = ["app", "ls", "--json", "--limit", LIST_LIMIT];
  if (spaceId) {
    args.push("--spaceId", spaceId);
  }
  return args;
}

export function appListByNameArgs(name: string): string[] {
  return ["app", "ls", "--name", name, "--json", "--limit", LIST_LIMIT];
}

export function appGetArgs(appId: string): string[] {
  return ["app", "get", appId, "--json"];
}

export function appObjectListArgs(appId: string): string[] {
  return ["app", "object", "ls", "--app", appId, "--no-data", "--json"];
}

export function appObjectLayoutArgs(objectId: string, appId: string): string[] {
  return ["app", "object", "layout", objectId, "--app", appId, "--no-data", "--json"];
}

export function appObjectListWithDataArgs(appId: string): string[] {
  const args = ["app", "object", "ls", "--app", appId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appObjectPropertiesArgs(objectId: string, appId: string): string[] {
  const args = ["app", "object", "properties", objectId, "--app", appId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appMeasureListArgs(appId: string): string[] {
  return ["app", "measure", "ls", "--app", appId, "--no-data", "--json"];
}

export function appMeasurePropertiesArgs(measureId: string, appId: string): string[] {
  return ["app", "measure", "properties", measureId, "--app", appId, "--no-data", "--json"];
}

export function appScriptGetArgs(appId: string): string[] {
  return ["app", "script", "get", "--app", appId];
}

export function appCreateArgs(name: string, spaceId?: string): string[] {
  const args = ["app", "create", "--attributes-name", name];
  if (spaceId && spaceId.toLowerCase() !== "personal") {
    args.push("--attributes-spaceId", spaceId);
  }
  args.push("--json");
  return args;
}

export function appCreatePersonalArgs(name: string): string[] {
  return appCreateArgs(name);
}

export function appRemoveArgs(appId: string): string[] {
  return ["app", "rm", appId];
}

export function appDataMetadataArgs(appId: string): string[] {
  const args = ["app", "data", "metadata", "--appId", appId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appMetaArgs(appId: string): string[] {
  const args = ["app", "meta", "--app", appId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appTablesArgs(appId: string): string[] {
  const args = ["app", "tables", "--app", appId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appBookmarkListArgs(appId: string): string[] {
  const args = ["app", "bookmark", "ls", "--app", appId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appValuesArgs(field: string, appId: string): string[] {
  const args = ["app", "values", field, "--app", appId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appEvalArgs(
  appId: string,
  expression: string,
  options: { dimension?: string; selections?: Record<string, string[]> } = {},
): string[] {
  const args = ["app", "eval", expression, "--app", appId, "--json"];
  if (options.dimension) {
    args.push("--dimension", options.dimension);
  }
  if (options.selections && Object.keys(options.selections).length > 0) {
    args.push("--selections", JSON.stringify(options.selections));
  }
  assertNoDataFlagAbsent(args);
  return args;
}

export function appVariableListArgs(appId: string): string[] {
  const args = ["app", "variable", "ls", "--app", appId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appVariableLayoutArgs(name: string, appId: string): string[] {
  const args = ["app", "variable", "layout", name, "--app", appId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appVariablePropertiesArgs(name: string, appId: string): string[] {
  const args = ["app", "variable", "properties", name, "--app", appId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appVariableSetArgs(filePath: string, appId: string): string[] {
  const args = ["app", "variable", "set", filePath, "--app", appId];
  assertNoDataFlagAbsent(args);
  return args;
}

export function dataFileConnectionListArgs(spaceId?: string): string[] {
  const args = ["data-file", "connection", "ls", "--json"];
  if (spaceId) {
    args.push("--spaceId", spaceId);
  } else {
    args.push("--personal");
  }
  return args;
}

export function dataFileListArgs(options: {
  name?: string;
  connectionId?: string;
  includeAllSpaces?: boolean;
}): string[] {
  const args = ["data-file", "ls", "--json", "--limit", LIST_LIMIT];
  if (options.includeAllSpaces) {
    args.push("--includeAllSpaces");
  }
  if (options.connectionId) {
    args.push("--connectionId", options.connectionId);
  }
  if (options.name) {
    args.push("--name", options.name);
  }
  return args;
}

export function dataFileCreateCopyArgs(name: string, sourceId: string, connectionId?: string): string[] {
  const args = ["data-file", "create", "--name", name, "--sourceId", sourceId];
  if (connectionId) {
    args.push("--connectionId", connectionId);
  }
  return args;
}

export interface AppReloadFlags {
  limit?: number;
  partial?: boolean;
}

export function appReloadArgs(appId: string, flags: AppReloadFlags = {}): string[] {
  const args = ["app", "reload", "--app", appId];
  if (flags.limit !== undefined) {
    args.push("--limit", String(flags.limit));
  }
  if (flags.partial) {
    args.push("--partial");
  }
  assertNoDataFlagAbsent(args);
  return args;
}

export function appScriptSetArgs(appId: string, scriptPath: string): string[] {
  const args = ["app", "script", "set", scriptPath, "--app", appId];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appUnbuildArgs(appId: string, directory: string): string[] {
  return ["app", "unbuild", "--app", appId, "--dir", directory, "--no-data"];
}

export interface AppBuildFiles {
  objects?: string;
  /** Selected object files. Safe Build stages them so no other object is pushed. */
  objectFiles?: string[];
  dimensions?: string;
  measures?: string;
  bookmarks?: string;
}

const FORBIDDEN_BUILD_FLAGS = [
  "--config",
  "--script",
  "--variables",
  "--connections",
  "--app-properties",
  "--no-data",
] as const;

export function appBuildArgs(appId: string, files: AppBuildFiles = {}): string[] {
  const args = ["app", "build", "--app", appId, "--no-reload"];
  if (files.objects) {
    args.push("--objects", files.objects);
  }
  if (files.dimensions) {
    args.push("--dimensions", files.dimensions);
  }
  if (files.measures) {
    args.push("--measures", files.measures);
  }
  if (files.bookmarks) {
    args.push("--bookmarks", files.bookmarks);
  }
  assertSafeBuildArgs(args);
  return args;
}

export function userMeArgs(context?: string): string[] {
  return context ? ["user", "me", "--json", "--context", context] : ["user", "me", "--json"];
}

export function automationListArgs(cursor?: string): string[] {
  const args = ["automation", "ls", "--json", "--limit", LIST_LIMIT];
  if (cursor) {
    args.push("--cursor", cursor);
  }
  return args;
}

export function automationGetArgs(automationId: string): string[] {
  return ["automation", "get", automationId, "--json"];
}

export function workflowsAutomationListArgs(cursor?: string): string[] {
  const args = ["workflows", "automation", "ls", "--json", "--limit", LIST_LIMIT];
  if (cursor) {
    args.push("--cursor", cursor);
  }
  return args;
}

export function workflowsAutomationGetArgs(automationId: string): string[] {
  return ["workflows", "automation", "get", automationId, "--json"];
}

export function appObjectPublishArgs(objectId: string, appId: string): string[] {
  const args = ["app", "object", "publish", objectId, "--app", appId];
  assertNoDataFlagAbsent(args);
  return args;
}

export function licenseOverviewArgs(): string[] {
  return ["license", "overview", "--json"];
}

export function licenseAssignmentListArgs(): string[] {
  return ["license", "assignment", "ls", "--json", "--limit", LIST_LIMIT];
}

/** Whether Qlik Cloud gives new users a license automatically. */
export function licenseSettingsArgs(): string[] {
  return ["license", "settings", "ls", "--json"];
}

export function dataProductItemListArgs(): string[] {
  return ["item", "ls", "--resourceType", "dataproduct", "--json", "--limit", LIST_LIMIT];
}

export function dataProductGetArgs(dataProductId: string): string[] {
  return ["data-governance", "data-product", "get", dataProductId, "--json"];
}

export function dataProductExportDocumentationArgs(dataProductId: string): string[] {
  return ["data-governance", "data-product", "export-documentation", dataProductId];
}

export function rawGetArgs(path: string): string[] {
  return ["raw", "get", path, "--json"];
}

export function dataProductRawListPath(): string {
  return "data-governance/data-products";
}

export function dataProductRawGetPath(dataProductId: string): string {
  return `data-governance/data-products/${dataProductId}`;
}

export function dataProductRawExportPath(dataProductId: string): string {
  return `data-governance/data-products/${dataProductId}/actions/export-documentation`;
}

export function reloadCreateArgs(appId: string, options: { partial?: boolean } = {}): string[] {
  const args = ["reload", "create", "--appId", appId];
  if (options.partial) {
    args.push("--partial");
  }
  args.push("--json");
  return args;
}

export function reloadGetArgs(reloadId: string): string[] {
  return ["reload", "get", reloadId, "--json"];
}

/** The full script log, as text. `reload get` only returns a short summary of it. */
export function reloadLogArgs(appId: string, reloadId: string): string[] {
  return ["raw", "get", `v1/apps/${appId}/reloads/logs/${reloadId}`];
}

export function assertNoDataFlagAbsent(args: string[]): void {
  if (args.includes("--no-data")) {
    throw new Error("Refusing to pass --no-data on a write/build/verify command.");
  }
}

export function assertSafeBuildArgs(args: string[]): void {
  for (const flag of FORBIDDEN_BUILD_FLAGS) {
    if (args.includes(flag)) {
      throw new Error(`Refusing to pass ${flag} on Safe Build.`);
    }
  }
  if (!args.includes("--no-reload")) {
    throw new Error("Safe Build must pass --no-reload.");
  }
}
