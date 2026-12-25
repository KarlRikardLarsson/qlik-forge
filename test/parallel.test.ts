import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadAppsInSpace } from "../src/core/batch/apps";
import { QlikCliRunner } from "../src/core/cli/runner";
import { compareWithCloud } from "../src/core/compare/cloud";
import { readForgeManifest, upsertDownloadedApp } from "../src/core/layout/manifest";
import { mapParallel } from "../src/core/parallel";
import type { CliExecutor } from "../src/core/types";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "qlik-forge-parallel-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const app = (appId: string, appName: string) => ({
  appId,
  appName,
  srcPath: `apps/${appId}/src`,
  scriptPath: `qlik cloud/${appId}.app.qvs`,
});

describe("work at the same time", () => {
  it("keeps the order of the items, and the limit", async () => {
    let running = 0;
    let most = 0;
    const results = await mapParallel([30, 1, 20, 2], 2, async (ms) => {
      most = Math.max(most, ++running);
      await wait(ms);
      running -= 1;
      return ms;
    });
    expect(results).toEqual([30, 1, 20, 2]);
    expect(most).toBe(2);
  });

  it("records every app when several downloads finish together", async () => {
    await Promise.all(["a", "b", "c", "d"].map((id) => upsertDownloadedApp(root, app(id, id))));
    expect((await readForgeManifest(root)).apps.map(({ appId }) => appId)).toEqual(["a", "b", "c", "d"]);
  });

  it("does not reorder apps with the same name when they are downloaded again", async () => {
    await upsertDownloadedApp(root, app("a", "Sales"));
    await upsertDownloadedApp(root, app("b", "Sales"));
    const before = await readFile(join(root, ".qlik-forge/manifest.json"), "utf8");
    await upsertDownloadedApp(root, app("a", "Sales"));
    expect(await readFile(join(root, ".qlik-forge/manifest.json"), "utf8")).toBe(before);
  });

  it("gives apps with the same name their own folders", async () => {
    const cli: CliExecutor = {
      run: async (args) => {
        const result = (stdout: string) => ({ stdout, stderr: "", exitCode: 0, command: "qlik", args });
        if (args[1] === "ls") {
          return result(args[0] === "app" ? JSON.stringify(["id-1", "id-2"].map((id) => ({ resourceId: id, name: "Sales" }))) : "");
        }
        if (args[1] === "unbuild") {
          const id = args[args.indexOf("--app") + 1];
          const directory = args[args.indexOf("--dir") + 1];
          await wait(id === "id-1" ? 30 : 1);
          await mkdir(directory, { recursive: true });
          await writeFile(join(directory, "config.yml"), `app: ${id}\n`);
          await writeFile(join(directory, "script.qvs"), `// ${id}`);
        }
        return result("{}");
      },
    };
    const summary = await downloadAppsInSpace(cli, "space", { workspaceRoot: root, requireCleanGit: false });
    expect(summary.failed).toEqual([]);
    expect(await readFile(join(root, "apps/Sales/src/config.yml"), "utf8")).toContain("id-1");
    expect(await readFile(join(root, "apps/Sales (id-2)/src/config.yml"), "utf8")).toContain("id-2");
  });
});

it("reports a failed cloud copy as an error, also when the access check is slower", async () => {
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  const cli: CliExecutor = {
    run: async (args) => {
      const failed = args[1] === "unbuild";
      await wait(args[1] === "get" ? 400 : 1);
      return { stdout: "{}", stderr: failed ? "broken pipe" : "", exitCode: failed ? 1 : 0, command: "qlik", args };
    },
  };
  const request = { appId: "a", workspaceRoot: root, srcDir: join(root, "src"), scriptPath: join(root, "a.qvs") };
  await expect(compareWithCloud(cli, request)).rejects.toThrow("broken pipe");
  process.off("unhandledRejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

it.skipIf(process.platform === "win32")("runs only the command it was asked for", async () => {
  const qlik = join(root, "qlik");
  await writeFile(qlik, `#!/bin/sh\necho "$@" >> "${join(root, "calls")}"\n`);
  await chmod(qlik, 0o755);
  const cli = new QlikCliRunner(qlik);
  await cli.run(["space", "ls"]);
  await cli.run(["app", "ls"]);
  expect(await readFile(join(root, "calls"), "utf8")).toBe("space ls\napp ls\n");
});
