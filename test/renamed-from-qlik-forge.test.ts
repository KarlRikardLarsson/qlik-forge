import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeLaunchers } from "../src/core/agents/launcher";
import { setUpAgents } from "../src/core/agents/setup";
import { findScriptSecrets } from "../src/core/check/secrets";
import { isSharedClient } from "../src/core/cloud/oauthClient";
import { readBaseline, writeBaseline } from "../src/core/compare/baseline";
import { readForgeManifest, upsertDownloadedApp } from "../src/core/layout/manifest";
import { dataDir } from "../src/core/layout/paths";
import { verifyConfigFile } from "../src/core/verify/config";
import { readConfig } from "../src/extension/config";
import { replaceQlikForge } from "../src/extension/replaceQlikForge";
import type { Session } from "../src/extension/session";

const { settings, vscodeMock } = vi.hoisted(() => {
  const settings: Record<string, unknown> = {};
  return {
    settings,
    vscodeMock: {
      extensions: { getExtension: vi.fn() },
      commands: { executeCommand: vi.fn() },
      window: { showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
      workspace: {
        getConfiguration: (section: string) => ({
          // VS Code gives the default for a setting that nobody set.
          get: (key: string) => settings[`${section}.${key}`] ?? (section === "hypersmith" && key === "cliPath" ? "qlik" : undefined),
          inspect: (key: string) => ({ globalValue: settings[`${section}.${key}`] }),
        }),
      },
    },
  };
});
vi.mock("vscode", () => vscodeMock);

const app = { appId: "a", appName: "Sales", srcPath: "apps/Sales/src", scriptPath: "qlik cloud/Sales.app.qvs" };
let root: string;

beforeEach(async () => {
  vi.clearAllMocks();
  Object.keys(settings).forEach((key) => Reflect.deleteProperty(settings, key));
  root = await mkdtemp(join(tmpdir(), "hypersmith-renamed-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

describe("a repository from Qlik Forge", () => {
  it("keeps its folder, so the committed deploy workflow still finds the manifest", async () => {
    await put(".qlik-forge/manifest.json", JSON.stringify({ version: 1, apps: [{ ...app, deployScript: true }] }));
    await upsertDownloadedApp(root, { ...app, appName: "Sales 2" });
    await writeBaseline(root, "a", { x: "1" });
    await setUpAgents(root);

    expect((await readForgeManifest(root)).apps).toMatchObject([{ appName: "Sales 2", deployScript: true }]);
    expect(await readBaseline(root, "a")).toEqual({ x: "1" });
    expect(existsSync(join(root, ".qlik-forge/FORMAT.md"))).toBe(true);
    expect(existsSync(join(root, ".hypersmith"))).toBe(false);
  });

  it("gets the new folder when it is new", async () => {
    await upsertDownloadedApp(root, app);
    expect(existsSync(join(root, ".hypersmith/manifest.json"))).toBe(true);
    await put(".qlik-forge/manifest.json", "{}");
    expect(dataDir(root)).toBe(".hypersmith");
  });

  it("keeps the name of its verification config", async () => {
    expect(verifyConfigFile(root)).toBe("hypersmith.verify.json");
    await put("qlik-forge.verify.json", "{}");
    expect(verifyConfigFile(root)).toBe("qlik-forge.verify.json");
  });

  it("gets the new agent instructions in place of the old ones", async () => {
    await put("AGENTS.md", "# Ours\n\n<!-- qlik-forge:start -->\nold\n<!-- qlik-forge:end -->\n\nMore of ours\n");
    await setUpAgents(root);
    const text = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(text).toMatch(/^# Ours\n\n<!-- hypersmith:start -->[\s\S]*<!-- hypersmith:end -->\n\nMore of ours\n$/);
    expect(text).not.toContain("qlik-forge:");
  });

  it("keeps its accepted script lines and its OAuth client", () => {
    expect(findScriptSecrets("SET vPassword = 'abc123'; // qlik-forge-ignore")).toEqual([]);
    expect(isSharedClient("Qlik Forge")).toBe(true);
    expect(isSharedClient("Qlik Forge deploy: acme/reports")).toBe(false);
  });
});

describe("a computer with Qlik Forge", () => {
  const options = (): Parameters<typeof writeLaunchers>[0] => ({ runtime: process.execPath, cliScript: "cli.js", qlikPath: "qlik", home: root });

  it("keeps the qlik-forge command only when it had one", async () => {
    expect(await writeLaunchers(options())).toEqual([join(root, ".hypersmith/bin")]);
    await put(".qlik-forge/bin/qlik-forge", "old");
    expect(await writeLaunchers(options())).toEqual([join(root, ".hypersmith/bin"), join(root, ".qlik-forge/bin")]);
    expect(await readFile(join(root, ".qlik-forge/bin/qlik-forge"), "utf8")).toBe(
      await readFile(join(root, ".hypersmith/bin/hypersmith"), "utf8"),
    );
    expect((await stat(join(root, ".qlik-forge/bin/qlik-forge"))).mode & 0o111).not.toBe(0);
  });

  it("uses the old settings until there are new ones", () => {
    settings["qlikForge.cliPath"] = "/old/qlik";
    settings["qlikForge.checks.enabled"] = false;
    expect(readConfig()).toMatchObject({ cliPath: "/old/qlik", checksEnabled: false, requireCleanGit: true });
    settings["hypersmith.cliPath"] = "/new/qlik";
    expect(readConfig().cliPath).toBe("/new/qlik");
  });

  it("removes the old extension", async () => {
    const session = { log: vi.fn() } as unknown as Session;
    await replaceQlikForge(session);
    expect(vscodeMock.commands.executeCommand).not.toHaveBeenCalled();
    vscodeMock.extensions.getExtension.mockReturnValue({});
    await replaceQlikForge(session);
    expect(vscodeMock.commands.executeCommand).toHaveBeenCalledWith(
      "workbench.extensions.uninstallExtension",
      "qlik-forge.qlik-forge",
    );
    vscodeMock.commands.executeCommand.mockRejectedValueOnce(new Error("no"));
    await replaceQlikForge(session);
    expect(vscodeMock.window.showWarningMessage).toHaveBeenCalled();
  });
});
