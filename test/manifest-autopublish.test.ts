import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appPublishCreateArgs, appPublishUpdateArgs } from "../src/core/cli/commands";
import {
  readForgeManifest,
  resolveAutoPublish,
  upsertDownloadedApp,
} from "../src/core/layout/manifest";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "qlik-forge-manifest-"));
  temps.push(dir);
  return dir;
}

describe("manifest autoPublish", () => {
  it("resolves per-app autoPublish over defaults, then false", () => {
    expect(resolveAutoPublish({ autoPublish: true }, { autoPublish: false })).toBe(true);
    expect(resolveAutoPublish({ autoPublish: false }, { autoPublish: true })).toBe(false);
    expect(resolveAutoPublish({}, { autoPublish: true })).toBe(true);
    expect(resolveAutoPublish({}, { autoPublish: false })).toBe(false);
    expect(resolveAutoPublish(undefined, undefined)).toBe(false);
  });

  it("initializes defaults.autoPublish to false when creating a manifest", async () => {
    const root = await tempWorkspace();
    await upsertDownloadedApp(root, {
      appId: "app-1",
      appName: "Sales",
      srcPath: "apps/Sales/src",
      scriptPath: "qlik cloud/Sales.app.qvs",
    });

    const manifest = JSON.parse(
      await readFile(join(root, ".qlik-forge", "manifest.json"), "utf8"),
    ) as { defaults: { autoPublish: boolean } };
    expect(manifest.defaults).toEqual({ autoPublish: false });
  });

  it("preserves autoPublish, publishedAppId, targetSpaceId, and defaults across updates", async () => {
    const root = await tempWorkspace();
    await mkdir(join(root, ".qlik-forge"), { recursive: true });
    await writeFile(
      join(root, ".qlik-forge", "manifest.json"),
      `${JSON.stringify({
        version: 1,
        defaults: { autoPublish: true },
        apps: [
          {
            appId: "app-1",
            appName: "Sales",
            spaceId: "space-1",
            srcPath: "apps/Sales/src",
            scriptPath: "qlik cloud/Sales.app.qvs",
            autoPublish: true,
            publishedAppId: "published-1",
            targetSpaceId: "managed-1",
          },
        ],
      })}\n`,
      "utf8",
    );

    await upsertDownloadedApp(root, {
      appId: "app-1",
      appName: "Sales",
      spaceId: "space-2",
      srcPath: "apps/Sales/src",
      scriptPath: "qlik cloud/Sales.app.qvs",
    });

    const manifest = await readForgeManifest(root);
    expect(manifest.defaults).toEqual({ autoPublish: true });
    expect(manifest.apps[0]).toMatchObject({
      appId: "app-1",
      appName: "Sales",
      spaceId: "space-2",
      autoPublish: true,
      publishedAppId: "published-1",
      targetSpaceId: "managed-1",
    });
  });

  it("builds documented publish create and update commands", () => {
    expect(appPublishCreateArgs("app-1", "managed-1")).toEqual([
      "app",
      "publish",
      "create",
      "app-1",
      "--spaceId",
      "managed-1",
      "--json",
    ]);
    expect(appPublishUpdateArgs("app-1", "published-1")).toEqual([
      "app",
      "publish",
      "update",
      "app-1",
      "--targetId",
      "published-1",
      "--json",
    ]);
  });
});
