import { cp, mkdtemp, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { reloadApp } from "../src/core/build/reload";
import { buildFilesFromPaths, safeBuild, StrayAppError } from "../src/core/build/safeBuild";
import { ForbiddenFileError, InvalidJsonError } from "../src/core/errors";
import { FakeCli } from "./helpers/fakeCli";

const fixtureDir = join(__dirname, "fixtures", "sample-unbuild");
const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("safe build and reload", () => {
  it("builds with --no-reload and without forbidden flags after a successful preflight", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qlik-forge-build-"));
    temps.push(dir);
    await cp(fixtureDir, dir, { recursive: true });
    await unlink(join(dir, "script.qvs"));
    await unlink(join(dir, "variables.json"));

    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "get") {
        return { stdout: '{"attributes":{"id":"app-1"}}' };
      }
      if (args.includes("properties")) {
        return { stdout: '{"qInfo":{"qId":"appprops"}}' };
      }
      if (args[0] === "app" && args[1] === "ls") {
        return { stdout: "[]" };
      }
      return { stdout: "built" };
    });

    await safeBuild(cli, { appId: "app-1", directory: dir, noReload: true });
    const buildCall = cli.calls.find((call) => call.args[1] === "build");
    expect(buildCall?.args).toContain("--no-reload");
    expect(buildCall?.args).not.toContain("--no-data");
    expect(buildCall?.args).not.toContain("--config");
    expect(buildCall?.args).not.toContain("--script");
    expect(buildCall?.args).not.toContain("--variables");
    expect(buildCall?.args).not.toContain("--connections");
    expect(buildCall?.args).not.toContain("--app-properties");
    expect(buildCall?.options?.cwd).toBe(dir);
    expect(cli.invocations().some((line) => line.startsWith('app ls --name app-1'))).toBe(true);
  });

  it("fails when qlik-cli created a stray app named after the id", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qlik-forge-build-"));
    temps.push(dir);
    await cp(fixtureDir, dir, { recursive: true });
    await unlink(join(dir, "script.qvs"));
    await unlink(join(dir, "variables.json"));

    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "get") {
        return { stdout: '{"attributes":{"id":"app-1"}}' };
      }
      if (args.includes("properties")) {
        return { stdout: '{"qInfo":{"qId":"appprops"}}' };
      }
      if (args[0] === "app" && args[1] === "ls") {
        return {
          stdout: JSON.stringify([{ resourceId: "junk-1", name: "app-1" }]),
        };
      }
      return { stdout: "built" };
    });

    await expect(safeBuild(cli, { appId: "app-1", directory: dir })).rejects.toBeInstanceOf(
      StrayAppError,
    );
  });

  it("refuses Safe Build when apps/<App>/src still contains forbidden script or variable files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qlik-forge-build-"));
    temps.push(dir);
    await cp(fixtureDir, dir, { recursive: true });
    await writeFile(join(dir, "objects", "script.qvs"), "LOAD *;\n", "utf8");

    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "get") {
        return { stdout: '{"attributes":{"id":"app-1"}}' };
      }
      if (args.includes("properties")) {
        return { stdout: '{"qInfo":{"qId":"appprops"}}' };
      }
      return { stdout: "built" };
    });

    await expect(safeBuild(cli, { appId: "app-1", directory: dir })).rejects.toBeInstanceOf(
      ForbiddenFileError,
    );
    expect(cli.invocations().some((line) => line.startsWith("app build"))).toBe(false);
  });

  it("polls reload get until SUCCEEDED", async () => {
    let polls = 0;
    const cli = new FakeCli((args) => {
      if (args[0] === "app") {
        return { stdout: "[]" };
      }
      if (args[0] === "reload" && args[1] === "create") {
        return { stdout: '{"id":"reload-001","status":"QUEUED"}' };
      }
      polls += 1;
      return {
        stdout:
          polls < 2
            ? '{"id":"reload-001","status":"RELOADING"}'
            : '{"id":"reload-001","status":"SUCCEEDED"}',
      };
    });

    const statuses: string[] = [];
    const record = await reloadApp(cli, "app-1", {
      pollIntervalMs: 1,
      timeoutMs: 1000,
      sleep: async () => undefined,
      onProgress: (item) => statuses.push(item.status),
    });

    expect(record.status).toBe("SUCCEEDED");
    expect(statuses).toEqual(["RELOADING", "SUCCEEDED"]);
    expect(cli.invocations().some((line) => line.startsWith("reload create --appId app-1"))).toBe(
      true,
    );
  });

  async function buildableFixture(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "qlik-forge-build-"));
    temps.push(dir);
    await cp(fixtureDir, dir, { recursive: true });
    await unlink(join(dir, "script.qvs"));
    await unlink(join(dir, "variables.json"));
    return dir;
  }

  it.each(["measures.json", "dimensions.json", "bookmarks.json", "objects/broken.json"])(
    "refuses to build when %s is not valid JSON",
    async (name) => {
      const dir = await buildableFixture();
      await writeFile(join(dir, name), "[{]", "utf8");
      const cli = new FakeCli(() => ({ stdout: "[]" }));
      await expect(safeBuild(cli, { appId: "app-1", directory: dir })).rejects.toBeInstanceOf(
        InvalidJsonError,
      );
      expect(cli.invocations().some((line) => line.startsWith("app build"))).toBe(false);
    },
  );

  it("pushes only the selected objects and removes the staging folder", async () => {
    const dir = await buildableFixture();
    for (const name of ["a", "b", "c"]) {
      await writeFile(join(dir, "objects", `${name}.json`), `{"name":"${name}"}`, "utf8");
    }
    let stageDir = "";
    const pushed: string[] = [];
    const cli = new FakeCli(async (args) => {
      if (args[1] === "build") {
        stageDir = join(args[args.indexOf("--objects") + 1] ?? "", "..");
        for (const file of (await readdir(stageDir)).sort()) {
          pushed.push(await readFile(join(stageDir, file), "utf8"));
        }
      }
      return { stdout: "[]" };
    });
    const files = buildFilesFromPaths(dir, [
      join(dir, "objects", "a.json"),
      join(dir, "objects", "c.json"),
    ]);
    await safeBuild(cli, { appId: "app-1", directory: dir, files });
    expect(pushed).toEqual(['{"name":"a"}', '{"name":"c"}']);
    await expect(readdir(stageDir)).rejects.toThrow();
  });
});
