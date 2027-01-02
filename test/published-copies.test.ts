import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { downloadAppsInSpace, formatBatchSummary, updateAllDownloadedApps } from "../src/core/batch/apps";
import { readForgeManifest, upsertDownloadedApp } from "../src/core/layout/manifest";
import { recordPublishedCopies } from "../src/core/publishedCopies";
import type { CliResult, DownloadedApp } from "../src/core/types";
import { FakeCli } from "./helpers/fakeCli";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hypersmith-published-"));
});

afterEach(() => rm(root, { recursive: true, force: true }));

const item = (id: string, spaceId: string, originAppId?: string) => ({
  id: `item-${id}`,
  resourceId: id,
  name: id,
  spaceId,
  resourceType: "app",
  resourceAttributes: { originAppId: originAppId ?? "" },
});

const ITEMS = [
  item("sales", "dev"),
  item("db", "dev"),
  item("sales-prod", "prod", "sales"),
  item("sales-copy", "dev", "sales"),
];

function tenant(items: unknown[] = ITEMS, lookup?: Partial<CliResult>): FakeCli {
  return new FakeCli((args) => {
    const command = args.slice(0, 2).join(" ");
    if (command === "item ls") {
      return lookup ?? { stdout: JSON.stringify(items) };
    }
    if (command === "space ls") {
      return {
        stdout: JSON.stringify([
          { id: "dev", name: "Development", type: "shared" },
          { id: "prod", name: "Production", type: "managed" },
          { id: "test", name: "Test", type: "managed" },
        ]),
      };
    }
    if (command === "app ls") {
      return { stdout: JSON.stringify(ITEMS.slice(0, 2)) };
    }
    return { stdout: args[1] === "script" ? "// script\n" : "[]" };
  });
}

const add = (app: Partial<DownloadedApp> = {}) =>
  upsertDownloadedApp(root, {
    appId: "sales",
    appName: "Sales",
    srcPath: "apps/Sales/src",
    scriptPath: "qlik cloud/Sales.app.qvs",
    ...app,
  });

const saved = async (appId = "sales") => {
  const app = (await readForgeManifest(root)).apps.find((entry) => entry.appId === appId);
  return [app?.publishedAppId, app?.targetSpaceId, app?.autoPublish];
};

describe("published copies", () => {
  it("are saved when a space is downloaded, without turning on autoPublish", async () => {
    const summary = await downloadAppsInSpace(tenant(), "dev", { workspaceRoot: root, requireCleanGit: false });
    expect(await saved()).toEqual(["sales-prod", "prod", undefined]);
    expect(await saved("db")).toEqual([undefined, undefined, undefined]);
    expect(formatBatchSummary("Download", summary)).toContain("Saved where apps are published: sales in Production");
  });

  it("are saved by Update All, also for an app with uncommitted changes", async () => {
    await add();
    const summary = await updateAllDownloadedApps(tenant(), {
      workspaceRoot: root,
      requireCleanGit: true,
      git: async (args) => ({
        stdout: args[0] === "rev-parse" ? "true\n" : " M measures.json\n",
        stderr: "",
        exitCode: 0,
      }),
    });
    expect(summary.skipped).toHaveLength(1);
    expect(await saved()).toEqual(["sales-prod", "prod", undefined]);
  });

  it("are listed and not chosen when there are several", async () => {
    await add();
    const before = await readFile(join(root, ".hypersmith/manifest.json"), "utf8");
    const report = await recordPublishedCopies(tenant([...ITEMS, item("sales-test", "test", "sales")]), root, ["sales"]);
    expect(report.saved).toEqual([]);
    expect(report.warnings[0]).toMatch(/2 published copies.*Production \(sales-prod\).*Test \(sales-test\)/);
    expect(await readFile(join(root, ".hypersmith/manifest.json"), "utf8")).toBe(before);
  });

  it("respect the space or the copy that the person set", async () => {
    const cli = tenant([...ITEMS, item("sales-test", "test", "sales")]);
    await add({ targetSpaceId: "test" });
    await recordPublishedCopies(cli, root, ["sales"]);
    expect(await saved()).toEqual(["sales-test", "test", undefined]);

    await add({ appId: "other", targetSpaceId: "elsewhere" });
    await add({ appId: "set", publishedAppId: "mine" });
    await recordPublishedCopies(
      tenant([item("o", "prod", "other"), item("s", "prod", "set")]),
      root,
      ["other", "set"],
    );
    expect(await saved("other")).toEqual([undefined, "elsewhere", undefined]);
    expect(await saved("set")).toEqual(["mine", undefined, undefined]);
  });

  it("do not fail the download when the lookup fails", async () => {
    const cli = tenant([], { exitCode: 1, stderr: "403 Forbidden" });
    const summary = await downloadAppsInSpace(cli, "dev", { workspaceRoot: root, requireCleanGit: false });
    expect(summary.succeeded).toHaveLength(2);
    expect(summary.publishedCopies?.warnings[0]).toContain("403 Forbidden");
  });
});
