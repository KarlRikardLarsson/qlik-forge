import {
  appListArgs,
  contextListArgs,
  contextListPlainArgs,
  contextUseArgs,
  spaceListArgs,
} from "./cli/commands";
import { combinedOutput } from "./cli/runner";
import { CliCommandError } from "./errors";
import { parseApps } from "./parsers/apps";
import { parseContexts, parseCurrentContextName } from "./parsers/contexts";
import { extractJsonPayload } from "./parsers/json";
import { parseSpaces } from "./parsers/spaces";
import { sortByName } from "./sort";
import type { CliExecutor, QlikApp, QlikContext, QlikSpace } from "./types";

export async function listContexts(cli: CliExecutor): Promise<QlikContext[]> {
  const jsonResult = await cli.run(contextListArgs(), { timeoutMs: 20_000 });
  const jsonText = jsonResult.stdout || jsonResult.stderr;
  if (jsonResult.exitCode === 0 && extractJsonPayload(jsonText) !== undefined) {
    const parsed = parseContexts(jsonText);
    if (parsed.length > 0 || jsonText.trim() === "[]") {
      return markCurrentIfNeeded(cli, parsed);
    }
  }

  const plainResult = await cli.run(contextListPlainArgs(), { timeoutMs: 20_000 });
  if (plainResult.exitCode !== 0) {
    throw new CliCommandError(
      "qlik context ls",
      combinedOutput(plainResult) || combinedOutput(jsonResult) || `exit ${plainResult.exitCode}`,
    );
  }
  return markCurrentIfNeeded(cli, parseContexts(plainResult.stdout || plainResult.stderr));
}

async function markCurrentIfNeeded(
  cli: CliExecutor,
  contexts: QlikContext[],
): Promise<QlikContext[]> {
  if (contexts.some((context) => context.current) || contexts.length === 0) {
    return contexts;
  }
  const current = await cli.run(["context", "get"], { timeoutMs: 15_000 });
  if (current.exitCode !== 0) {
    return contexts;
  }
  const name = parseCurrentContextName(current.stdout || current.stderr);
  if (!name) {
    return contexts;
  }
  return contexts.map((context) => ({ ...context, current: context.name === name }));
}

export async function useContext(cli: CliExecutor, name: string): Promise<void> {
  const result = await cli.run(contextUseArgs(name), { timeoutMs: 15_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik context use", combinedOutput(result) || `exit ${result.exitCode}`);
  }
}

export async function listSpaces(cli: CliExecutor): Promise<QlikSpace[]> {
  const result = await cli.run(spaceListArgs(), { timeoutMs: 120_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik space ls", combinedOutput(result) || `exit ${result.exitCode}`);
  }
  return parseSpaces(result.stdout || result.stderr);
}

export async function listApps(cli: CliExecutor, spaceId?: string): Promise<QlikApp[]> {
  const result = await cli.run(appListArgs(spaceId), { timeoutMs: 120_000 });
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app ls", combinedOutput(result) || `exit ${result.exitCode}`);
  }
  return parseApps(result.stdout || result.stderr);
}

const SPACE_TYPE_ORDER = ["personal", "shared", "data", "managed"];

/** Personal, shared, data, then managed spaces, by name within each type. Other types come last. */
function sortSpaces(spaces: QlikSpace[]): QlikSpace[] {
  const rank = (space: QlikSpace): number => {
    const index = SPACE_TYPE_ORDER.indexOf(space.type.toLowerCase());
    return index < 0 ? SPACE_TYPE_ORDER.length : index;
  };
  return sortByName(spaces).sort((left, right) => rank(left) - rank(right));
}

/** Spaces grouped by type, each with its apps by name. */
export async function listSpacesWithApps(
  cli: CliExecutor,
): Promise<Array<QlikSpace & { apps: QlikApp[] }>> {
  const spaces = await listSpaces(cli);
  const personalApps = await listApps(cli, "personal").catch(() => [] as QlikApp[]);
  const grouped: Array<QlikSpace & { apps: QlikApp[] }> = [];

  if (personalApps.length > 0) {
    grouped.push({
      id: "personal",
      name: "Personal",
      type: "personal",
      apps: sortByName(personalApps),
    });
  }

  for (const space of sortSpaces(spaces)) {
    const apps = await listApps(cli, space.id);
    grouped.push({ ...space, apps: sortByName(apps) });
  }

  if (grouped.length === 0) {
    const apps = await listApps(cli);
    if (apps.length > 0) {
      grouped.push({
        id: "all",
        name: "Apps",
        type: "unknown",
        apps: sortByName(apps),
      });
    }
  }

  return grouped;
}
