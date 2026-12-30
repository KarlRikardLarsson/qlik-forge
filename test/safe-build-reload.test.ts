import { cp, mkdtemp, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { reloadApp } from "../src/core/build/reload";
import { buildFilesFromPaths, safeBuild, StrayAppError } from "../src/core/build/safeBuild";
import { ForbiddenFileError, InvalidJsonError } from "../src/core/errors";
import { runCli } from "../src/cli/run";
import { QlikCliRunner } from "../src/core/cli/runner";
import { FakeCli } from "./helpers/fakeCli";

const fixtureDir = join(__dirname, "fixtures", "sample-unbuild");
const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("safe build and reload", () => {
  it("builds with --no-reload and without forbidden flags after a successful preflight", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hypersmith-build-"));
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

    await safeBuild(cli, { appId: "app-1", directory: dir });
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
    const dir = await mkdtemp(join(tmpdir(), "hypersmith-build-"));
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
    const dir = await mkdtemp(join(tmpdir(), "hypersmith-build-"));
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

  describe("a failed reload", () => {
    const failedReload = (log: { stdout?: string; stderr?: string; exitCode?: number }): FakeCli =>
      new FakeCli((args) => {
        if (args[0] === "raw") {
          return log;
        }
        if (args[0] === "reload") {
          return {
            stdout:
              '{"id":"reload-1","status":"FAILED","errorMessage":"Script error","log":"The error occurred at line 45."}',
          };
        }
        return { stdout: "[]" };
      });

    it("reports the end of the script log, and all of it as JSON", async () => {
      const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
      const cli = failedReload({ stdout: `${lines.join("\r\n")}\r\n` });
      const human = await runCli(["reload", "app-1", "--wait"], { cli });
      expect(human.exitCode).toBe(1);
      expect(human.stderr).toBe(
        `Reload of app app-1 ended with status FAILED: Script error\n${lines.slice(-20).join("\n")}\n`,
      );
      expect(cli.invocations()).toContain("raw get v1/apps/app-1/reloads/logs/reload-1");
      const json = await runCli(["reload", "app-1", "--wait", "--json"], { cli });
      expect(JSON.parse(json.stdout).error).toMatchObject({ code: "RELOAD_FAILED", log: lines });
    });

    it("falls back to the summary when the full log is not available", async () => {
      const cli = failedReload({ stderr: "404", exitCode: 1 });
      await expect(reloadApp(cli, "app-1")).rejects.toMatchObject({
        name: "ReloadFailedError",
        logLines: ["The error occurred at line 45."],
      });
    });
  });

  it("times out a hung CLI process that ignores SIGTERM", async () => {
    const script =
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
    await expect(
      new QlikCliRunner(process.execPath).run(["-e", script], { timeoutMs: 200 }),
    ).rejects.toThrow(/timed out after 200ms/);
  }, 10_000);

  it("keeps multi-byte characters that are split between output chunks", async () => {
    const script =
      "const b = Buffer.from('å'); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 50)";
    const result = await new QlikCliRunner(process.execPath).run(["-e", script]);
    expect(result.stdout).toBe("å");
  });

  async function buildableFixture(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "hypersmith-build-"));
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
