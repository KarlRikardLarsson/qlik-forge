import { listSpaces } from "./catalog";
import { appItemListArgs } from "./cli/commands";
import { runChecked } from "./cli/runner";
import { errorMessage } from "./errors";
import { readForgeManifest, upsertDownloadedApp } from "./layout/manifest";
import { asArray, asRecord, extractJsonPayload, readString } from "./parsers/json";
import type { CliExecutor, DownloadedApp, PublishedCopiesReport } from "./types";

interface PublishedCopy {
  appId: string;
  name: string;
  originAppId: string;
  spaceId: string;
  spaceName: string;
}

/**
 * Finds where downloaded apps are published, and saves it in the manifest. It only fills in empty settings,
 * never turns on `autoPublish`, and never chooses between several copies. A failed lookup does not fail the download.
 */
export async function recordPublishedCopies(
  cli: CliExecutor,
  workspaceRoot: string,
  appIds: string[],
): Promise<PublishedCopiesReport> {
  const report: PublishedCopiesReport = { saved: [], warnings: [] };
  try {
    const apps = (await readForgeManifest(workspaceRoot)).apps.filter(({ appId }) => appIds.includes(appId));
    if (apps.every((app) => app.publishedAppId && app.targetSpaceId)) {
      return report;
    }
    const copies = await listPublishedCopies(cli);
    for (const app of apps) {
      const candidates = copies.filter(
        (copy) =>
          copy.originAppId === app.appId &&
          (!app.publishedAppId || copy.appId === app.publishedAppId) &&
          (!app.targetSpaceId || copy.spaceId === app.targetSpaceId),
      );
      const [copy] = candidates;
      if (!copy || (app.publishedAppId && app.targetSpaceId)) {
        continue;
      }
      if (candidates.length > 1) {
        report.warnings.push(describeSeveral(app, candidates));
        continue;
      }
      await upsertDownloadedApp(workspaceRoot, { ...app, publishedAppId: copy.appId, targetSpaceId: copy.spaceId });
      report.saved.push(`${app.appName} in ${copy.spaceName}`);
    }
  } catch (error) {
    report.warnings.push(`Could not look up where the apps are published: ${errorMessage(error)}`);
  }
  return report;
}

/** Every app in a managed space that says which app it was published from. */
async function listPublishedCopies(cli: CliExecutor): Promise<PublishedCopy[]> {
  const [items, spaces] = await Promise.all([
    runChecked(cli, "qlik item ls", appItemListArgs(), 120_000),
    listSpaces(cli),
  ]);
  const managed = new Map(
    spaces.filter(({ type }) => type.toLowerCase() === "managed").map(({ id, name }) => [id, name]),
  );
  return asArray(extractJsonPayload(items.stdout)).flatMap((entry) => {
    const item = asRecord(entry);
    const attributes = asRecord(item?.resourceAttributes);
    const appId = readString(item, ["resourceId"]);
    const originAppId = readString(attributes, ["originAppId"]);
    const spaceId = readString(item, ["spaceId"]) ?? readString(attributes, ["spaceId"]);
    const spaceName = spaceId && managed.get(spaceId);
    return appId && originAppId && spaceId && spaceName
      ? [{ appId, name: readString(item, ["name"]) ?? appId, originAppId, spaceId, spaceName }]
      : [];
  });
}

function describeSeveral(app: DownloadedApp, copies: PublishedCopy[]): string {
  const list = copies.map(({ appId, name, spaceName }) => `${name} in ${spaceName} (${appId})`).join(", ");
  return `${app.appName} has ${copies.length} published copies, so none was saved: ${list}. Set publishedAppId in .hypersmith/manifest.json to the one that a deploy should update`;
}

/** One line for each thing to tell the person. */
export function describePublishedCopies({ saved, warnings }: PublishedCopiesReport): string[] {
  return [...(saved.length > 0 ? [`Saved where apps are published: ${saved.join(", ")}`] : []), ...warnings];
}
