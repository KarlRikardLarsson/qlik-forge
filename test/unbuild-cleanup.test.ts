import { cp, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupUnbuiltApp, DEFAULT_CLEANUP_OPTIONS } from "../src/core/unbuild/cleanup";
import { cleanUnbuild } from "../src/core/unbuild/pipeline";
import { GitCheckError, DirtyGitError } from "../src/core/errors";
import { FakeCli } from "./helpers/fakeCli";

const fixtureDir = join(__dirname, "fixtures", "sample-unbuild");
const temps: string[] = [];

async function copyFixture(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "qlik-forge-"));
  temps.push(dir);
  await cp(fixtureDir, dir, { recursive: true });
  return dir;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("unbuild cleanup", () => {
  it("strips the exact volatile fields and redacts secrets", async () => {
    const dir = await copyFixture();
    const report = await cleanupUnbuiltApp(dir, DEFAULT_CLEANUP_OPTIONS);

    const properties = JSON.parse(await readFile(join(dir, "app-properties.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(properties.qTitle).toBe("Sales Overview");
    expect(properties.qLastReloadTime).toBeUndefined();
    expect(properties.qSavedInProductVersion).toBeUndefined();
    expect(properties.modifiedDate).toBeUndefined();
    expect(properties.qHasData).toBe(true);

    const measures = JSON.parse(await readFile(join(dir, "measures.json"), "utf8")) as Array<{
      qMetaDef: { modifiedDate?: string };
    }>;
    expect(measures[0]?.qMetaDef.modifiedDate).toBeUndefined();

    const connections = await readFile(join(dir, "connections.yml"), "utf8");
    expect(connections).toContain('password: ""');
    expect(connections).not.toContain("leaked-secret");

    await expect(readFile(join(dir, "variables.json"), "utf8")).rejects.toThrow();
    await expect(readFile(join(dir, "script.qvs"), "utf8")).rejects.toThrow();
    expect(report.filesRewritten.length).toBeGreaterThan(0);
  });
});

describe("clean unbuild pipeline", () => {
  it("aborts when git reports uncommitted edits", async () => {
    const dir = await copyFixture();
    const cli = new FakeCli(() => ({ exitCode: 0, stdout: "ok" }));
    await expect(
      cleanUnbuild(
        cli,
        { appId: "app-1", directory: dir, requireCleanGit: true },
        async (args) => {
          if (args[0] === "rev-parse") {
            return { stdout: "true\n", stderr: "", exitCode: 0 };
          }
          return { stdout: " M measures.json\n", stderr: "", exitCode: 0 };
        },
      ),
    ).rejects.toBeInstanceOf(DirtyGitError);
    expect(cli.calls).toHaveLength(0);
  });

  it("runs unbuild with --no-data and then cleans the folder", async () => {
    const dir = await copyFixture();
    const cli = new FakeCli(async (args) => {
      if (args[1] === "unbuild") {
        const now = new Date();
        await utimes(join(dir, "app-properties.json"), now, now);
        await utimes(join(dir, "measures.json"), now, now);
        await utimes(join(dir, "objects", "overview-sheet.json"), now, now);
      }
      return { exitCode: 0, stdout: "unbuilt" };
    });
    await cleanUnbuild(cli, { appId: "app-1", directory: dir, requireCleanGit: false });
    expect(cli.calls[0]?.args).toEqual([
      "app",
      "unbuild",
      "--app",
      "app-1",
      "--dir",
      dir,
      "--no-data",
    ]);
    const properties = JSON.parse(await readFile(join(dir, "app-properties.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(properties.qLastReloadTime).toBeUndefined();
  });

  it("writes the qlik-cli-development layout and never keeps script or variables in src", async () => {
    const root = await mkdtemp(join(tmpdir(), "qlik-forge-layout-"));
    temps.push(root);
    const src = join(root, "apps", "Sales Overview", "src");
    await cp(fixtureDir, src, { recursive: true });
    await writeFile(join(src, "objects", "deleted-sheet.json"), '{"qInfo":{"qType":"sheet"}}\n');
    const staleTime = new Date("2020-01-01T00:00:00.000Z");
    await utimes(join(src, "objects", "deleted-sheet.json"), staleTime, staleTime);

    const cli = new FakeCli(async (args) => {
      if (args[0] === "user" && args[1] === "me") {
        return {
          stdout: JSON.stringify({
            id: "user-1",
            subject: "personal-user",
            name: "Local User",
          }),
        };
      }
      if (args[1] === "unbuild") {
        const now = new Date();
        await utimes(join(src, "objects", "overview-sheet.json"), now, now);
        await writeFile(
          join(src, "script.qvs"),
          "SET ThousandSep=',';\n",
        );
        return { stdout: "unbuilt" };
      }
      return { stdout: "ok" };
    });

    const result = await cleanUnbuild(cli, {
      appId: "app-1",
      appName: "Sales Overview",
      spaceId: "space-1",
      workspaceRoot: root,
      directory: src,
      requireCleanGit: false,
    });

    expect(result.directory).toBe(src);
    expect(await readFile(join(root, "qlik cloud", "Sales Overview.app.qvs"), "utf8")).toContain(
      "ThousandSep",
    );
    await expect(readFile(join(src, "script.qvs"), "utf8")).rejects.toThrow();
    await expect(readFile(join(src, "variables.json"), "utf8")).rejects.toThrow();
    await expect(readFile(join(src, "objects", "deleted-sheet.json"), "utf8")).rejects.toThrow();
    expect(result.staleObjectsRemoved).toContain("deleted-sheet.json");

    const manifest = JSON.parse(
      await readFile(join(root, ".qlik-forge", "manifest.json"), "utf8"),
    ) as { apps: Array<{ appId: string; srcPath: string; scriptPath: string }> };
    expect(manifest.apps[0]).toMatchObject({
      appId: "app-1",
      appName: "Sales Overview",
      spaceId: "space-1",
      srcPath: "apps/Sales Overview/src",
      scriptPath: "qlik cloud/Sales Overview.app.qvs",
    });
  });

  it.each([
    ["status", "true\n", 0],
    ["rev-parse", "", 128],
  ])("aborts when git %s itself fails", async (_name, stdout, exitCode) => {
    const dir = await copyFixture();
    const cli = new FakeCli(() => ({ stdout: "ok" }));
    const request = { appId: "app-1", directory: dir, requireCleanGit: true };
    await expect(
      cleanUnbuild(cli, request, async (args) =>
        args[0] === "rev-parse"
          ? { stdout, stderr: "fatal: detected dubious ownership", exitCode }
          : { stdout: "", stderr: "fatal: index file corrupt", exitCode: 128 },
      ),
    ).rejects.toBeInstanceOf(GitCheckError);
    expect(cli.calls).toHaveLength(0);
  });

  it("allows a folder that is not a git repository", async () => {
    const dir = await copyFixture();
    const cli = new FakeCli(() => ({ stdout: "ok" }));
    await cleanUnbuild(cli, { appId: "app-1", directory: dir, requireCleanGit: true });
    expect(cli.calls[0]?.args).toContain("unbuild");
  });
});
