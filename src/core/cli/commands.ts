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
  return ["context", "ls", "--json"];
}

export function contextListPlainArgs(): string[] {
  return ["context", "ls"];
}

export function contextUseArgs(name: string): string[] {
  return ["context", "use", name];
}

export function contextRemoveArgs(name: string): string[] {
  return ["context", "rm", name];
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

export function appScriptGetArgs(appId: string): string[] {
  return ["app", "script", "get", "--app", appId];
}

export function appCreatePersonalArgs(name: string): string[] {
  return ["app", "create", "--attributes-name", name, "--json"];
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

export function userMeArgs(): string[] {
  return ["user", "me", "--json"];
}

export function automationListArgs(cursor?: string): string[] {
  const args = ["automation", "ls", "--json", "--limit", LIST_LIMIT];
  if (cursor) {
    args.push("--cursor", cursor);
  }
  return args;
}

export function automationListPlainArgs(): string[] {
  return ["automation", "ls"];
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

export function appPublishCreateArgs(appId: string, spaceId: string): string[] {
  const args = ["app", "publish", "create", appId, "--spaceId", spaceId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function appPublishUpdateArgs(appId: string, publishedAppId: string): string[] {
  const args = ["app", "publish", "update", appId, "--targetId", publishedAppId, "--json"];
  assertNoDataFlagAbsent(args);
  return args;
}

export function licenseOverviewArgs(): string[] {
  return ["license", "overview", "--json"];
}

export function dataProductListProbeArgs(): string[] {
  return ["data-governance", "data-product", "ls", "--json"];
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

export function reloadCreateArgs(appId: string): string[] {
  return ["reload", "create", "--appId", appId, "--json"];
}

export function reloadGetArgs(reloadId: string): string[] {
  return ["reload", "get", reloadId, "--json"];
}

export function reloadListLogArgs(appId: string): string[] {
  return ["reload", "ls", "--appId", appId, "--log", "--limit", "1", "--json"];
}

export function assertNoDataFlagAbsent(args: string[]): void {
  if (args.includes("--no-data")) {
    throw new Error("Refusing to pass --no-data on a write/build/verify command.");
  }
}

export function containsNoDataFlag(args: string[]): boolean {
  return args.includes("--no-data");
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
