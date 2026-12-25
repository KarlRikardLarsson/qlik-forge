import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadAppBatch, updateAllDownloadedApps } from "../src/core/batch/apps";
import { downloadAllAutomations, downloadAutomation } from "../src/core/automations/download";
import { parseAutomations } from "../src/core/parsers/automations";
import { parseUserMe, isOauthBotSubject } from "../src/core/parsers/user";
import { classifyPrivateSheet, sortPrivateSheets } from "../src/core/unbuild/privateSheets";
import { discoverDownloadedApps, readForgeManifest } from "../src/core/layout/manifest";
import { sanitizeAppFolderName } from "../src/core/layout/paths";
import { FakeCli } from "./helpers/fakeCli";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "qlik-forge-ws-"));
  temps.push(dir);
  return dir;
}

describe("layout helpers", () => {
  it("keeps spaces in app folder names", () => {
    expect(sanitizeAppFolderName("Sales Overview")).toBe("Sales Overview");
    expect(sanitizeAppFolderName("Sales/Overview")).toBe("Sales-Overview");
  });

  it("parses user me and oauth bot subjects", () => {
    expect(parseUserMe('{"id":"u1","subject":"qlikbot\\\\client-1"}')).toMatchObject({
      id: "u1",
      subject: "qlikbot\\client-1",
    });
    expect(isOauthBotSubject("qlikbot\\client-1")).toBe(true);
    expect(isOauthBotSubject("qlikbot\\ client-1")).toBe(true);
    expect(isOauthBotSubject("directory\\person")).toBe(false);
  });

  it("classifies private sheets by owner and auth type", () => {
    const other = {
      qInfo: { qType: "sheet" },
      qMeta: { published: false, owner: { id: "other-user" } },
    };
    const own = {
      qInfo: { qType: "sheet" },
      qMeta: { published: false, owner: { id: "user-1" } },
    };
    const published = {
      qInfo: { qType: "sheet" },
      qMeta: { published: true, owner: { id: "other-user" } },
    };
    const apiUser = { id: "user-1", subject: "directory\\person" };
    const bot = { id: "bot-1", subject: "qlikbot\\client-1" };

    expect(classifyPrivateSheet(published, apiUser)).toBe("src");
    expect(classifyPrivateSheet(other, apiUser)).toBe("other-private");
    expect(classifyPrivateSheet(own, apiUser)).toBe("src");
    expect(classifyPrivateSheet({ ...own, qMeta: { published: false, owner: { id: "bot-1" } } }, bot)).toBe(
      "cli-private",
    );
  });

  it("moves private sheets into the matching folders", async () => {
    const root = await tempRoot();
    const objectsDir = join(root, "objects");
    const otherDir = join(root, "other-private");
    const cliDir = join(root, "cli-private");
    await mkdir(objectsDir, { recursive: true });
    await mkdir(cliDir);
    await writeFile(
      join(objectsDir, "sheet-other.json"),
      JSON.stringify({
        qInfo: { qType: "sheet" },
        qMeta: { published: false, owner: { id: "other-user" } },
      }),
    );
    await writeFile(
      join(objectsDir, "sheet-own.json"),
      JSON.stringify({
        qInfo: { qType: "sheet" },
        qMeta: { published: false, owner: { id: "user-1" } },
      }),
    );

    const moves = await sortPrivateSheets({
      objectsDir,
      otherPrivateDir: otherDir,
      cliPrivateDir: cliDir,
      user: { id: "user-1", subject: "directory\\person" },
    });

    expect(moves).toEqual([{ fileName: "sheet-other.json", destination: "other-private" }]);
    expect(await readFile(join(otherDir, "sheet-other.json"), "utf8")).toContain("other-user");
    expect(await readFile(join(objectsDir, "sheet-own.json"), "utf8")).toContain("user-1");
    // The empty folder an earlier download left is gone.
    await expect(readdir(cliDir)).rejects.toThrow("ENOENT");
  });
});

describe("manifest and resource-map", () => {
  it("reads resource-map.json without rewriting Qlik Code fields", async () => {
    const root = await tempRoot();
    const original = {
      version: 1,
      bindings: [
        {
          localPath: "qlik cloud/Finance.app.qvs",
          resourceType: "app",
          appId: "app-9",
          appName: "Finance",
          spaceId: "space-9",
          boundAt: "2026-01-01",
        },
      ],
      qcs: [{ appId: "app-9", edit: true }],
    };
    await writeFile(join(root, "resource-map.json"), `${JSON.stringify(original, null, 2)}\n`);
    await mkdir(join(root, "apps", "Finance", "src"), { recursive: true });
    await writeFile(join(root, "apps", "Finance", "src", "config.yml"), "objects: objects/*.json\n");

    const discovered = await discoverDownloadedApps(root);
    expect(discovered).toEqual([
      {
        appId: "app-9",
        appName: "Finance",
        spaceId: "space-9",
        srcPath: "apps/Finance/src",
        scriptPath: "qlik cloud/Finance.app.qvs",
      },
    ]);
    expect(JSON.parse(await readFile(join(root, "resource-map.json"), "utf8"))).toEqual(original);
  });
});

describe("automations", () => {
  it("parses JSON and table automation lists", () => {
    expect(
      parseAutomations(
        JSON.stringify({
          data: [{ id: "11111111-1111-1111-1111-111111111111", name: "Nightly sync" }],
        }),
      ),
    ).toEqual([{ id: "11111111-1111-1111-1111-111111111111", name: "Nightly sync" }]);

    expect(
      parseAutomations("ID                                   NAME\n11111111-1111-1111-1111-111111111111  Nightly sync\n"),
    ).toEqual([{ id: "11111111-1111-1111-1111-111111111111", name: "Nightly sync" }]);
  });

  it("downloads one automation and strips noisy fields", async () => {
    const root = await tempRoot();
    const cli = new FakeCli((args) => {
      if (args[1] === "get") {
        return {
          stdout: JSON.stringify({
            id: "auto-1",
            name: "Nightly sync",
            updatedAt: "2026-01-01",
            lastRun: { status: "finished" },
            workspace: { blocks: [] },
          }),
        };
      }
      return { stdout: "[]" };
    });

    const result = await downloadAutomation(cli, root, { id: "auto-1", name: "Nightly sync" });
    const saved = JSON.parse(await readFile(result.filePath, "utf8")) as Record<string, unknown>;
    expect(result.filePath.endsWith(join("automations", "Nightly sync.json"))).toBe(true);
    expect(saved.updatedAt).toBeUndefined();
    expect(saved.lastRun).toBeUndefined();
    expect(saved.workspace).toEqual({ blocks: [] });
  });

  it("falls back to workflows automation ls and continues after a failed download", async () => {
    const root = await tempRoot();
    const cli = new FakeCli((args) => {
      if (args[0] === "automation" && args[1] === "ls" && args.includes("--json")) {
        return { exitCode: 1, stderr: "unknown command" };
      }
      if (args[0] === "workflows" && args[2] === "ls") {
        return {
          stdout: JSON.stringify([
            { id: "auto-1", name: "One" },
            { id: "auto-2", name: "Two" },
          ]),
        };
      }
      if (args.includes("auto-2") && args.includes("get")) {
        return { exitCode: 1, stderr: "boom" };
      }
      if (args.includes("get")) {
        return { stdout: '{"id":"auto-1","name":"One"}' };
      }
      return { stdout: "[]" };
    });

    const summary = await downloadAllAutomations(cli, root);
    expect(summary.succeeded.map((item) => item.name)).toEqual(["One"]);
    expect(summary.failed.map((item) => item.name)).toEqual(["Two"]);
  });
});

describe("batch app download", () => {
  it("skips dirty apps and continues the batch", async () => {
    const root = await tempRoot();
    const cli = new FakeCli((args) => {
      if (args[0] === "user") {
        return { stdout: '{"id":"user-1","subject":"directory\\\\person"}' };
      }
      if (args[1] === "unbuild") {
        return { stdout: "unbuilt" };
      }
      if (args[1] === "script") {
        return { stdout: "LOAD * INLINE [A];\n" };
      }
      return { stdout: "[]" };
    });

    const summary = await downloadAppBatch(
      cli,
      [
        { id: "app-1", name: "Clean App", spaceId: "space-1" },
        { id: "app-2", name: "Dirty App", spaceId: "space-1" },
      ],
      {
        workspaceRoot: root,
        requireCleanGit: true,
        git: async (args) => {
          if (args[0] === "rev-parse") {
            return { stdout: "true\n", stderr: "", exitCode: 0 };
          }
          const dirty = args.some((arg) => arg.includes("Dirty App"));
          return {
            stdout: dirty ? " M measures.json\n" : "",
            stderr: "",
            exitCode: 0,
          };
        },
      },
    );

    expect(summary.succeeded.map((item) => item.name)).toEqual(["Clean App"]);
    expect(summary.skipped.map((item) => item.name)).toEqual(["Dirty App"]);
    expect(summary.failed).toEqual([]);
  });

  it("discovers downloaded apps from apps/*/src when updating all", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "apps", "Orphan", "src"), { recursive: true });
    await writeFile(join(root, "apps", "Orphan", "src", "config.yml"), "objects: objects/*.json\n");

    const cli = new FakeCli(() => ({ stdout: "[]" }));
    const summary = await updateAllDownloadedApps(cli, {
      workspaceRoot: root,
      requireCleanGit: false,
    });
    expect(summary.failed[0]?.reason).toMatch(/No app id/);
  });

  it("keeps apps with the same name in separate folders", async () => {
    const root = await tempRoot();
    const cli = new FakeCli((args) => ({
      stdout: args[1] === "script" ? `// ${args[4]}\n` : "[]",
    }));
    const apps = [
      { id: "dev-11111-x", name: "Sales" },
      { id: "prod-2222-y", name: "Sales" },
    ];
    const options = { workspaceRoot: root, requireCleanGit: false };
    await downloadAppBatch(cli, apps, options);
    await downloadAppBatch(cli, [{ id: "dev-11111-x", name: "Sales renamed" }], options);

    const manifest = await readForgeManifest(root);
    expect(manifest.apps.map((app) => [app.appId, app.srcPath]).sort()).toEqual([
      ["dev-11111-x", "apps/Sales/src"],
      ["prod-2222-y", "apps/Sales (prod-222)/src"],
    ]);
    expect(await readFile(join(root, "qlik cloud", "Sales.app.qvs"), "utf8")).toContain("dev-11111-x");
    expect(await discoverDownloadedApps(root)).toHaveLength(2);
  });
});
