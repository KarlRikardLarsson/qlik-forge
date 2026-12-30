import { cp, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli/args";
import { EXIT } from "../src/cli/exitCodes";
import { runCli } from "../src/cli/run";
import { version as packageVersion } from "../package.json";
import { contextTable, FakeCli } from "./helpers/fakeCli";

const fixtureDir = join(__dirname, "fixtures", "sample-unbuild");
const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hypersmith-cli-"));
  temps.push(dir);
  return dir;
}

describe("hypersmith CLI argument parsing", () => {
  it("parses commands, --json, --files, and --wait", () => {
    expect(parseCliArgs(["contexts", "ls", "--json"])).toMatchObject({
      command: "contexts",
      subcommand: "ls",
      json: true,
    });
    expect(parseCliArgs(["build", "app-1", "--files", "measures.json", "objects/a.json", "--json"])).toMatchObject({
      command: "build",
      positionals: ["app-1"],
      files: ["measures.json", "objects/a.json"],
      json: true,
    });
    expect(parseCliArgs(["reload", "app-1", "--wait"])).toMatchObject({
      command: "reload",
      positionals: ["app-1"],
      wait: true,
    });
    expect(parseCliArgs(["sandbox", "Sales", "--no-reload", "--json"])).toMatchObject({
      command: "sandbox",
      positionals: ["Sales"],
      noReload: true,
      json: true,
    });
    expect(
      parseCliArgs([
        "verify-data",
        "Sales",
        "--config",
        "custom.verify.json",
        "--sandbox-space",
        "sp-1",
        "--baseline-app",
        "base-1",
        "--summary-file",
        "summary.md",
        "--keep-sandbox",
        "--partial",
        "--reload-timeout",
        "120",
        "--debug-limit",
        "500",
        "--json",
      ]),
    ).toMatchObject({
      command: "verify-data",
      positionals: ["Sales"],
      verifyConfig: "custom.verify.json",
      sandboxSpaceId: "sp-1",
      baselineAppId: "base-1",
      summaryFile: "summary.md",
      keepSandbox: true,
      partial: true,
      reloadTimeoutSec: "120",
      debugLimit: "500",
      json: true,
    });
    expect(parseCliArgs(["--help"]).help).toBe(true);
    expect(parseCliArgs(["--version"]).version).toBe(true);
    expect(
      parseCliArgs([
        "verify-data",
        "init",
        "--space",
        "sp-1,sp-2",
        "--space",
        "sp-3",
        "--app",
        "app-1",
        "--from-workspace",
        "--tolerance-pct",
        "0.5",
        "--output",
        "custom.verify.json",
        "--merge",
        "--json",
      ]),
    ).toMatchObject({
      command: "verify-data",
      subcommand: "init",
      spaces: ["sp-1", "sp-2", "sp-3"],
      apps: ["app-1"],
      fromWorkspace: true,
      tolerancePct: "0.5",
      output: "custom.verify.json",
      merge: true,
      json: true,
    });
  });

  it("reports usage errors for unknown flags and empty --files", () => {
    expect(parseCliArgs(["--nope"]).error).toMatch(/Unknown flag/);
    expect(parseCliArgs(["build", "app-1", "--files"]).error).toMatch(/--files requires/);
    expect(parseCliArgs(["verify-data", "init", "--space"]).error).toMatch(/--space requires/);
    expect(parseCliArgs(["verify-data", "init", "--app"]).error).toMatch(/--app requires/);
  });
});

describe("hypersmith CLI output and guardrails", () => {
  it("prints help and version", async () => {
    const help = await runCli(["--help"]);
    expect(help.exitCode).toBe(EXIT.OK);
    expect(help.stdout).toContain("hypersmith");
    expect(help.stdout).toContain("unbuild <appId>");

    const version = await runCli(["--version", "--json"]);
    expect(version.exitCode).toBe(EXIT.OK);
    expect(JSON.parse(version.stdout)).toMatchObject({
      ok: true,
      command: "version",
      data: { version: packageVersion },
    });
  });

  it("lists contexts as JSON", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "context" && args[1] === "ls") {
        return {
          stdout: contextTable([{ name: "cloud", current: true, server: "https://example.qlikcloud.com" }]),
        };
      }
      return { stdout: "[]" };
    });
    const result = await runCli(["contexts", "ls", "--json"], { cli });
    expect(result.exitCode).toBe(EXIT.OK);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      command: "contexts ls",
      data: { contexts: [{ name: "cloud", current: true }] },
    });
  });

  it("inspects an unbuilt app directory as JSON", async () => {
    const result = await runCli(["inspect", fixtureDir, "--json"]);
    expect(result.exitCode).toBe(EXIT.OK);
    const payload = JSON.parse(result.stdout) as {
      ok: boolean;
      data: { measures: unknown[]; dimensions: unknown[]; sheets: unknown[] };
    };
    expect(payload.ok).toBe(true);
    expect(payload.data.measures.length).toBeGreaterThan(0);
    expect(payload.data.dimensions.length).toBeGreaterThan(0);
    expect(payload.data.sheets.length).toBeGreaterThan(0);
  });

  it("returns dirty git exit code 3 for unbuild", async () => {
    const root = await tempRoot();
    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "get") {
        return { stdout: JSON.stringify({ id: "app-1", name: "Sales" }) };
      }
      return { stdout: "{}" };
    });
    const result = await runCli(["unbuild", "app-1", "--cwd", root, "--json"], {
      cli,
      git: async (args) => {
        if (args[0] === "rev-parse") {
          return { stdout: "true\n", stderr: "", exitCode: 0 };
        }
        return { stdout: " M apps/Sales/src/measures.json\n", stderr: "", exitCode: 0 };
      },
    });
    expect(result.exitCode).toBe(EXIT.DIRTY_GIT);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "DIRTY_GIT", exitCode: EXIT.DIRTY_GIT },
    });
  });

  it("returns Access Denied exit code 4 and does not build", async () => {
    const root = await tempRoot();
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await writeFile(
      join(root, ".hypersmith", "manifest.json"),
      `${JSON.stringify({
        version: 1,
        apps: [
          {
            appId: "app-1",
            appName: "Sales",
            srcPath: "apps/Sales/src",
            scriptPath: "qlik cloud/Sales.app.qvs",
          },
        ],
      })}\n`,
    );

    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "get") {
        return { exitCode: 1, stderr: "Access denied" };
      }
      return { stdout: "should-not-run" };
    });
    const result = await runCli(
      ["build", "app-1", "--files", join(src, "measures.json"), "--cwd", root, "--json"],
      { cli },
    );
    expect(result.exitCode).toBe(EXIT.ACCESS_DENIED);
    expect(cli.invocations().some((line) => line.startsWith("app build"))).toBe(false);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "ACCESS_DENIED", exitCode: EXIT.ACCESS_DENIED },
    });
  });

  it("returns stray app exit code 5 after Safe Build", async () => {
    const root = await tempRoot();
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await unlink(join(src, "script.qvs")).catch(() => undefined);
    await unlink(join(src, "variables.json")).catch(() => undefined);

    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "get") {
        return { stdout: '{"attributes":{"id":"app-1","name":"Sales"}}' };
      }
      if (args.includes("properties")) {
        return { stdout: '{"qInfo":{"qId":"appprops"}}' };
      }
      if (args[0] === "app" && args[1] === "ls") {
        return { stdout: JSON.stringify([{ resourceId: "junk-1", name: "app-1" }]) };
      }
      return { stdout: "built" };
    });
    const result = await runCli(
      ["build", "app-1", "--files", join(src, "measures.json"), "--cwd", root, "--json"],
      { cli },
    );
    expect(result.exitCode).toBe(EXIT.STRAY_APP);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "STRAY_APP", exitCode: EXIT.STRAY_APP },
    });
  });

  it("returns forbidden file exit code 6", async () => {
    const root = await tempRoot();
    const src = join(root, "apps", "Sales", "src");
    await mkdir(src, { recursive: true });
    await cp(fixtureDir, src, { recursive: true });
    await writeFile(join(src, "script.qvs"), "LOAD *;\n");

    const cli = new FakeCli(() => ({ stdout: "{}" }));
    const result = await runCli(
      ["build", "app-1", "--files", join(src, "script.qvs"), "--cwd", root, "--json"],
      { cli },
    );
    expect(result.exitCode).toBe(EXIT.FORBIDDEN_FILE);
    expect(cli.invocations().some((line) => line.startsWith("app build"))).toBe(false);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN_FILE", exitCode: EXIT.FORBIDDEN_FILE },
    });
  });

  it("returns unlicensed Data Products exit code 7", async () => {
    const root = await tempRoot();
    const cli = new FakeCli((args) => {
      if (args[0] === "license") {
        return {
          stdout: JSON.stringify({ status: "Ok", product: "Qlik Cloud Analytics Standard" }),
        };
      }
      return { exitCode: 1, stderr: "403 Forbidden: data products are not licensed" };
    });
    const result = await runCli(["data-products", "pull", "--cwd", root, "--json"], { cli });
    expect(result.exitCode).toBe(EXIT.UNLICENSED);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "DATA_PRODUCTS_UNLICENSED", exitCode: EXIT.UNLICENSED },
    });
  });

  it("returns usage exit code 2 for a missing build --files flag", async () => {
    const result = await runCli(["build", "app-1", "--json"]);
    expect(result.exitCode).toBe(EXIT.USAGE);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "USAGE", exitCode: EXIT.USAGE },
    });
  });

  it("returns usage exit code 2 for invalid verify-data init flags", async () => {
    const negTol = await runCli(["verify-data", "init", "--tolerance-pct", "-1", "--json"]);
    expect(negTol.exitCode).toBe(EXIT.USAGE);
    expect(JSON.parse(negTol.stdout)).toMatchObject({
      ok: false,
      error: { code: "USAGE", exitCode: EXIT.USAGE },
    });

    const conflict = await runCli(["verify-data", "init", "--force", "--merge", "--json"]);
    expect(conflict.exitCode).toBe(EXIT.USAGE);
    expect(JSON.parse(conflict.stdout)).toMatchObject({
      ok: false,
      error: { code: "USAGE", exitCode: EXIT.USAGE },
    });
  });
});
