import { cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SandboxSpaceError } from "../src/core/errors";
import { readForgeManifest, upsertDownloadedApp } from "../src/core/layout/manifest";
import { testInPersonalSandbox } from "../src/core/sandbox/personal";
import { runCli } from "../src/cli/run";
import { EXIT } from "../src/cli/exitCodes";
import { contextTable, FakeCli } from "./helpers/fakeCli";

const fixtureDir = join(__dirname, "fixtures", "sample-unbuild");
const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function sandboxWorkspace(options: { sandboxAppId?: string; sandboxAppName?: string } = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "qlik-forge-sandbox-"));
  temps.push(root);
  const src = join(root, "apps", "Sales", "src");
  await mkdir(src, { recursive: true });
  await mkdir(join(root, "qlik cloud"), { recursive: true });
  await mkdir(join(root, ".qlik-forge"), { recursive: true });
  await cp(fixtureDir, src, { recursive: true });
  await unlink(join(src, "script.qvs")).catch(() => undefined);
  await unlink(join(src, "variables.json")).catch(() => undefined);
  await writeFile(join(root, "qlik cloud", "Sales.app.qvs"), "TRACE sandbox;\n", "utf8");
  await writeFile(
    join(root, ".qlik-forge", "manifest.json"),
    `${JSON.stringify({
      version: 1,
      defaults: { autoPublish: false },
      apps: [
        {
          appId: "app-1",
          appName: "Sales",
          srcPath: "apps/Sales/src",
          scriptPath: "qlik cloud/Sales.app.qvs",
          autoPublish: true,
          publishedAppId: "published-1",
          targetSpaceId: "managed-1",
          ...options,
        },
      ],
    })}\n`,
    "utf8",
  );
  return root;
}

function sandboxCli(options: {
  createId?: string;
  missingIds?: string[];
  spaceById?: Record<string, string>;
  appGetById?: Record<string, unknown>;
  spaceTypeById?: Record<string, string>;
  omitSpaceMetadata?: boolean;
  personalAppIds?: string[];
  reloadGet?: string;
  log?: string;
} = {}): FakeCli {
  return new FakeCli((args) => {
    if (args[0] === "context") {
      return {
        stdout: contextTable([{ name: "cloud", current: true, server: "https://example.qlikcloud.com" }]),
      };
    }
    if (args[0] === "app" && args[1] === "create") {
      return {
        stdout: JSON.stringify({
          attributes: { id: options.createId ?? "sandbox-1", name: "[Sandbox] Sales" },
        }),
      };
    }
    if (args[0] === "app" && args[1] === "get") {
      const id = args[2] ?? "";
      if (options.missingIds?.includes(id)) {
        return { exitCode: 1, stderr: "404 not found" };
      }
      if (options.appGetById?.[id]) {
        return { stdout: JSON.stringify(options.appGetById[id]) };
      }
      const spaceId = options.spaceById?.[id];
      return {
        stdout: JSON.stringify({
          attributes: {
            id,
            name: id === "app-1" ? "Sales" : "[Sandbox] Sales",
            ...(options.omitSpaceMetadata
              ? {}
              : spaceId
                ? { spaceId }
                : { spaceId: "", spaceType: "personal" }),
          },
        }),
      };
    }
    if (args[0] === "user") {
      return { stdout: '{"id":"me","subject":"auth0|me"}' };
    }
    if (args[0] === "space" && args[1] === "get") {
      const id = args[2] ?? "";
      return {
        stdout: JSON.stringify({
          id,
          name: id,
          type: options.spaceTypeById?.[id] ?? "shared",
        }),
      };
    }
    if (args[0] === "app" && args[1] === "script" && args[2] === "set") {
      return { stdout: "script set" };
    }
    if (args.includes("properties")) {
      return { stdout: '{"qInfo":{"qId":"appprops"}}' };
    }
    if (args[0] === "app" && args[1] === "ls") {
      const ids = args.includes("personal") ? (options.personalAppIds ?? []) : [];
      return { stdout: JSON.stringify(ids.map((id) => ({ resourceId: id, name: "[Sandbox] Sales" }))) };
    }
    if (args[0] === "reload" && args[1] === "create") {
      return { stdout: '{"id":"reload-1","status":"QUEUED","appId":"sandbox-1"}' };
    }
    if (args[0] === "reload" && args[1] === "get") {
      return { stdout: options.reloadGet ?? '{"id":"reload-1","status":"SUCCEEDED"}' };
    }
    if (args[0] === "raw" && args[2] === "v1/apps/sandbox-1/reloads/logs/reload-1") {
      return { stdout: options.log ?? "" };
    }
    return { stdout: "built" };
  });
}

describe("personal sandbox", () => {
  it("creates a personal sandbox on first run and persists sandboxAppId", async () => {
    const root = await sandboxWorkspace();
    const cli = sandboxCli();
    const result = await testInPersonalSandbox(cli, root, "app-1", {
      reloadOptions: { pollIntervalMs: 1, timeoutMs: 1000, sleep: async () => undefined },
    });

    expect(result.created).toBe(true);
    expect(result.sandboxAppId).toBe("sandbox-1");
    expect(result.sandboxAppName).toBe("[Sandbox] Sales");
    expect(result.cloudUrl).toBe("https://example.qlikcloud.com/sense/app/sandbox-1");
    expect(cli.invocations()).toContain("app create --attributes-name [Sandbox] Sales --json");
    expect(cli.invocations().some((line) => line.startsWith("app script set") && !line.includes("--no-data"))).toBe(
      true,
    );
    expect(cli.calls.find((call) => call.args[1] === "build")?.args).toContain("--no-reload");
    expect(cli.calls.find((call) => call.args[1] === "build")?.args).not.toContain("--script");
    expect(cli.calls.find((call) => call.args[1] === "build")?.args[3]).toBe("sandbox-1");

    const manifest = await readForgeManifest(root);
    expect(manifest.apps[0]).toMatchObject({
      appId: "app-1",
      sandboxAppId: "sandbox-1",
      sandboxAppName: "[Sandbox] Sales",
      publishedAppId: "published-1",
    });
  });

  it("reuses sandboxAppId on the second run", async () => {
    const root = await sandboxWorkspace({ sandboxAppId: "sandbox-1", sandboxAppName: "[Sandbox] Sales" });
    const cli = sandboxCli();
    const result = await testInPersonalSandbox(cli, root, "Sales", {
      reloadOptions: { pollIntervalMs: 1, timeoutMs: 1000, sleep: async () => undefined },
    });

    expect(result.created).toBe(false);
    expect(result.reused).toBe(true);
    expect(result.sandboxAppId).toBe("sandbox-1");
    expect(cli.invocations().some((line) => line.startsWith("app create"))).toBe(false);
  });

  it("recreates the sandbox when the previous app was deleted", async () => {
    const root = await sandboxWorkspace({ sandboxAppId: "sandbox-old", sandboxAppName: "[Sandbox] Sales" });
    const cli = sandboxCli({ createId: "sandbox-2", missingIds: ["sandbox-old"] });
    const result = await testInPersonalSandbox(cli, root, "apps/Sales/src", {
      reloadOptions: { pollIntervalMs: 1, timeoutMs: 1000, sleep: async () => undefined },
    });

    expect(result.created).toBe(true);
    expect(result.sandboxAppId).toBe("sandbox-2");
    const manifest = await readForgeManifest(root);
    expect(manifest.apps[0]?.sandboxAppId).toBe("sandbox-2");
  });

  it("makes a sandbox of the person's own when the recorded one is someone else's", async () => {
    // Like the bot user's, or a colleague's that came with git.
    const theirs = { appGetById: { "sandbox-old": { attributes: { id: "sandbox-old", ownerId: "bot-1", spaceId: "" } } } };
    const root = await sandboxWorkspace({ sandboxAppId: "sandbox-old" });
    const cli = sandboxCli({ ...theirs, createId: "sandbox-2" });
    expect(await testInPersonalSandbox(cli, root, "app-1")).toMatchObject({ created: true, sandboxAppId: "sandbox-2" });
    expect(cli.invocations().some((call) => / (build|set) /.test(call) && call.includes("sandbox-old"))).toBe(false);

    // The one from an earlier test is used again.
    const again = await sandboxWorkspace({ sandboxAppId: "sandbox-old" });
    const found = await testInPersonalSandbox(sandboxCli({ ...theirs, personalAppIds: ["sandbox-1"] }), again, "app-1");
    expect(found).toMatchObject({ created: false, sandboxAppId: "sandbox-1" });
  });

  it("aborts when sandboxAppId points at a shared or managed space", async () => {
    const root = await sandboxWorkspace({ sandboxAppId: "sandbox-shared", sandboxAppName: "[Sandbox] Sales" });
    const cli = sandboxCli({
      spaceById: { "sandbox-shared": "shared-space-1" },
      spaceTypeById: { "shared-space-1": "shared" },
    });

    await expect(testInPersonalSandbox(cli, root, "qlik cloud/Sales.app.qvs")).rejects.toBeInstanceOf(
      SandboxSpaceError,
    );
    expect(cli.invocations().some((line) => line.startsWith("app build"))).toBe(false);
    expect(cli.invocations().some((line) => line.startsWith("app script set"))).toBe(false);
    expect(cli.invocations()).toContain("space get shared-space-1 --json");
  });

  it("aborts when qlik app get hides a shared spaceId in resourceAttributes", async () => {
    const root = await sandboxWorkspace({ sandboxAppId: "sandbox-shared", sandboxAppName: "[Sandbox] Sales" });
    const cli = sandboxCli({
      appGetById: {
        "sandbox-shared": {
          id: "sandbox-shared",
          name: "[Sandbox] Sales",
          resourceAttributes: { spaceId: "managed-space-9" },
        },
      },
      spaceTypeById: { "managed-space-9": "managed" },
    });

    await expect(testInPersonalSandbox(cli, root, "app-1")).rejects.toBeInstanceOf(SandboxSpaceError);
    expect(cli.invocations().some((line) => line.startsWith("app build"))).toBe(false);
  });

  it("creates a sandbox when qlik app get has no space metadata", async () => {
    const root = await sandboxWorkspace();
    const cli = sandboxCli({ omitSpaceMetadata: true });

    const result = await testInPersonalSandbox(cli, root, "app-1", { reload: false });

    expect(result.created).toBe(true);
    expect(cli.invocations().some((line) => line.startsWith("app build"))).toBe(true);
  });

  it("reuses a sandbox without space metadata when it is in the personal app list", async () => {
    const root = await sandboxWorkspace({ sandboxAppId: "sandbox-1", sandboxAppName: "[Sandbox] Sales" });
    const cli = sandboxCli({ omitSpaceMetadata: true, personalAppIds: ["other", "sandbox-1"] });

    const result = await testInPersonalSandbox(cli, root, "app-1", { reload: false });

    expect(result.reused).toBe(true);
  });

  it("reuses the created app after a failed first attempt", async () => {
    const root = await sandboxWorkspace();
    const failing = sandboxCli({ missingIds: ["sandbox-1"] });
    await expect(testInPersonalSandbox(failing, root, "app-1")).rejects.toBeInstanceOf(SandboxSpaceError);
    expect(failing.invocations().some((line) => line.startsWith("app script set"))).toBe(false);

    const cli = sandboxCli({ omitSpaceMetadata: true, personalAppIds: ["sandbox-1"] });
    const result = await testInPersonalSandbox(cli, root, "app-1", { reload: false });

    expect(result.sandboxAppId).toBe("sandbox-1");
    expect(cli.invocations().some((line) => line.startsWith("app create"))).toBe(false);
  });

  it("refuses a created app that is in a shared space", async () => {
    const root = await sandboxWorkspace();
    const cli = sandboxCli({ spaceById: { "sandbox-1": "shared-space-1" } });

    await expect(testInPersonalSandbox(cli, root, "app-1")).rejects.toBeInstanceOf(SandboxSpaceError);
    expect(cli.invocations().some((line) => line.startsWith("app script set"))).toBe(false);
  });

  it("aborts when an app without space metadata is not in the personal app list", async () => {
    const root = await sandboxWorkspace({ sandboxAppId: "sandbox-1", sandboxAppName: "[Sandbox] Sales" });
    const cli = sandboxCli({ omitSpaceMetadata: true });

    await expect(testInPersonalSandbox(cli, root, "app-1")).rejects.toMatchObject({
      name: "SandboxSpaceError",
      spaceId: "unverified",
    });
    expect(cli.invocations().some((line) => line.startsWith("app build"))).toBe(false);
  });

  it("returns reload log lines when the sandbox reload fails", async () => {
    const root = await sandboxWorkspace({ sandboxAppId: "sandbox-1", sandboxAppName: "[Sandbox] Sales" });
    const cli = sandboxCli({
      reloadGet: '{"id":"reload-1","status":"FAILED","errorMessage":"Script error"}',
      log: "Line 12: Field not found\nExecution Failed\n",
    });

    await expect(
      testInPersonalSandbox(cli, root, "app-1", {
        reloadOptions: { pollIntervalMs: 1, timeoutMs: 1000, sleep: async () => undefined },
      }),
    ).rejects.toMatchObject({
      name: "SandboxReloadError",
      code: "SANDBOX_RELOAD_FAILED",
      logLines: ["Line 12: Field not found", "Execution Failed"],
    });
  });

  it("preserves sandboxAppId across Clean Unbuild manifest updates", async () => {
    const root = await sandboxWorkspace({ sandboxAppId: "sandbox-1", sandboxAppName: "[Sandbox] Sales" });
    await upsertDownloadedApp(root, {
      appId: "app-1",
      appName: "Sales",
      srcPath: "apps/Sales/src",
      scriptPath: "qlik cloud/Sales.app.qvs",
    });
    const manifest = JSON.parse(await readFile(join(root, ".qlik-forge", "manifest.json"), "utf8")) as {
      apps: Array<Record<string, unknown>>;
    };
    expect(manifest.apps[0]).toMatchObject({
      appId: "app-1",
      sandboxAppId: "sandbox-1",
      sandboxAppName: "[Sandbox] Sales",
      autoPublish: true,
      publishedAppId: "published-1",
      targetSpaceId: "managed-1",
    });
  });

  it("exposes qlik-forge sandbox --json and the shared-space guardrail exit code", async () => {
    const root = await sandboxWorkspace({ sandboxAppId: "sandbox-shared", sandboxAppName: "[Sandbox] Sales" });
    const cli = sandboxCli({ spaceById: { "sandbox-shared": "managed-space-1" } });
    const result = await runCli(["sandbox", "app-1", "--cwd", root, "--json"], { cli });
    expect(result.exitCode).toBe(EXIT.SANDBOX_SPACE);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "SANDBOX_NOT_PERSONAL", exitCode: EXIT.SANDBOX_SPACE },
    });
  });
});
