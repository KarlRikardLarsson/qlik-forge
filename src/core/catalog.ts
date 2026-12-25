import {
  appListArgs,
  contextListArgs,
  contextUseArgs,
  spaceListArgs,
} from "./cli/commands";
import { runChecked } from "./cli/runner";
import { mapParallel } from "./parallel";
import { parseApps } from "./parsers/apps";
import { parseContexts } from "./parsers/contexts";
import { parseSpaces } from "./parsers/spaces";
import { sortByName } from "./sort";
import type { CliExecutor, QlikApp, QlikContext, QlikSpace } from "./types";

export async function listContexts(cli: CliExecutor): Promise<QlikContext[]> {
  return parseContexts((await runChecked(cli, "qlik context ls", contextListArgs(), 20_000)).stdout);
}

export async function useContext(cli: CliExecutor, name: string): Promise<void> {
  await runChecked(cli, "qlik context use", contextUseArgs(name), 15_000);
}

export async function listSpaces(cli: CliExecutor): Promise<QlikSpace[]> {
  const result = await runChecked(cli, "qlik space ls", spaceListArgs(), 120_000);
  return parseSpaces(result.stdout || result.stderr);
}

export async function listApps(cli: CliExecutor, spaceId?: string): Promise<QlikApp[]> {
  const result = await runChecked(cli, "qlik app ls", appListArgs(spaceId), 120_000);
  return parseApps(result.stdout || result.stderr);
}

const PARALLEL_LISTS = 8;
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
  const [spaces, personalApps] = await Promise.all([
    listSpaces(cli),
    listApps(cli, "personal").catch(() => [] as QlikApp[]),
  ]);
  const grouped: Array<QlikSpace & { apps: QlikApp[] }> = [];

  if (personalApps.length > 0) {
    grouped.push({
      id: "personal",
      name: "Personal",
      type: "personal",
      apps: sortByName(personalApps),
    });
  }

  grouped.push(
    ...(await mapParallel(sortSpaces(spaces), PARALLEL_LISTS, async (space) => ({
      ...space,
      apps: sortByName(await listApps(cli, space.id)),
    }))),
  );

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
