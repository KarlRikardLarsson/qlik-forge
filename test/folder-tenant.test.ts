import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { pinContext } from "../src/core/cloud/oauthClient";
import { readFolderTenant, resolveFolderContext, writeFolderTenant } from "../src/core/context/binding";
import { readForgeManifest, upsertDownloadedApp } from "../src/core/layout/manifest";
import { promptConnectTenant } from "../src/extension/prompts";
import { FakeCli } from "./helpers/fakeCli";
import { qlikApiKeyJwt } from "./fixtures/qlikApiKey.cjs";

vi.mock("vscode", () => ({
  ThemeIcon: class {
    constructor(readonly id: string) {}
  },
  Uri: { parse: (value: string) => value },
  env: {
    clipboard: { readText: async () => "" },
    openExternal: vi.fn(async () => true),
  },
  window: {
    showInputBox: vi.fn(),
    createInputBox: vi.fn(),
    onDidChangeWindowState: () => ({ dispose: () => undefined }),
  },
}));

describe("folder tenant binding", () => {
  it("runs each bound folder with its own --context", async () => {
    const left = await mkdtemp(join(tmpdir(), "hypersmith-left-"));
    const right = await mkdtemp(join(tmpdir(), "hypersmith-right-"));
    await writeFolderTenant(left, { tenantUrl: "https://left.example", context: "left" });
    await writeFolderTenant(right, { tenantUrl: "https://right.example", context: "right" });

    const cli = new FakeCli(() => ({ stdout: "ok" }));
    const leftCli = pinContext(cli, (await readFolderTenant(left))!.context);
    const rightCli = pinContext(cli, (await readFolderTenant(right))!.context);
    await leftCli.run(["space", "ls", "--json"]);
    await rightCli.run(["app", "ls", "--json"]);
    await leftCli.run(["context", "ls"]);

    expect(cli.calls[0]?.args).toEqual(["space", "ls", "--json", "--context", "left"]);
    expect(cli.calls[1]?.args).toEqual(["app", "ls", "--json", "--context", "right"]);
    expect(cli.calls[2]?.args).toEqual(["context", "ls"]);
  });

  it("never writes a key or secret to the binding file", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-bind-"));
    const key = qlikApiKeyJwt();
    await writeFolderTenant(root, {
      tenantUrl: "https://acme.eu.qlikcloud.com",
      context: "acme",
    });
    const text = await readFile(join(root, ".hypersmith", "manifest.json"), "utf8");
    expect(JSON.parse(text).tenant).toEqual({
      url: "https://acme.eu.qlikcloud.com",
      context: "acme",
    });
    expect(existsSync(join(root, ".hypersmith", "tenant.json"))).toBe(false);
    expect(text).not.toContain(key);
    expect(text).not.toMatch(/apiKey|api-key|secret|Bearer/i);
  });

  it("migrates tenant.json into the manifest once and deletes it", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-migrate-"));
    await mkdir(join(root, ".hypersmith"), { recursive: true });
    await writeFile(
      join(root, ".hypersmith", "manifest.json"),
      `${JSON.stringify({ version: 1, defaults: { autoPublish: false, deployScript: true }, apps: [] })}\n`,
    );
    await writeFile(
      join(root, ".hypersmith", "tenant.json"),
      `${JSON.stringify({ tenantUrl: "https://acme.eu.qlikcloud.com", context: "acme", apiKey: "secret" })}\n`,
    );

    await expect(readFolderTenant(root)).resolves.toEqual({
      tenantUrl: "https://acme.eu.qlikcloud.com",
      context: "acme",
    });
    const manifest = JSON.parse(await readFile(join(root, ".hypersmith", "manifest.json"), "utf8"));
    expect(manifest.tenant).toEqual({ url: "https://acme.eu.qlikcloud.com", context: "acme" });
    expect(JSON.stringify(manifest)).not.toContain("secret");
    expect(existsSync(join(root, ".hypersmith", "tenant.json"))).toBe(false);

    await writeFile(join(root, ".hypersmith", "tenant.json"), "{not json");
    await expect(readFolderTenant(root)).resolves.toEqual({
      tenantUrl: "https://acme.eu.qlikcloud.com",
      context: "acme",
    });
  });

  it("keeps the tenant when a download updates the manifest", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-keep-tenant-"));
    await writeFolderTenant(root, { tenantUrl: "https://acme.eu.qlikcloud.com", context: "acme" });
    await upsertDownloadedApp(root, {
      appId: "app-1",
      appName: "Sales",
      srcPath: "apps/Sales/src",
      scriptPath: "qlik cloud/Sales.app.qvs",
    });
    expect((await readForgeManifest(root)).tenant).toEqual({
      url: "https://acme.eu.qlikcloud.com",
      context: "acme",
    });
  });

  it("matches a cloned folder to a context for the same tenant host", () => {
    const match = resolveFolderContext(
      { tenantUrl: "https://acme.eu.qlikcloud.com", context: "acme" },
      [{ name: "acme-laptop", current: false, server: "https://acme.eu.qlikcloud.com" }],
    );
    expect(match?.name).toBe("acme-laptop");
  });

  it("ignores a saved context name that belongs to another tenant", () => {
    const match = resolveFolderContext(
      { tenantUrl: "https://acme.eu.qlikcloud.com", context: "other" },
      [
        { name: "other", current: true, server: "https://other.example" },
        { name: "acme-laptop", current: false, server: "https://acme.eu.qlikcloud.com" },
      ],
    );
    expect(match?.name).toBe("acme-laptop");
  });

  it("prefills Connect Tenant when the bound context is missing", async () => {
    const vscode = await import("vscode");
    const shown: string[] = [];
    vi.mocked(vscode.window.createInputBox).mockImplementation(() => {
      const box = {
        title: "",
        prompt: "",
        value: "",
        password: false,
        ignoreFocusOut: false,
        buttons: [] as unknown[],
        validationMessage: undefined as string | undefined,
        onDidTriggerButton: () => undefined,
        onDidChangeValue: () => undefined,
        accept: undefined as (() => void) | undefined,
        onDidAccept: (cb: () => void) => {
          box.accept = cb;
        },
        onDidHide: () => undefined,
        show: () => {
          shown.push("api-key");
          queueMicrotask(() => {
            box.value = qlikApiKeyJwt();
            box.accept?.();
          });
        },
        hide: () => undefined,
        dispose: () => undefined,
      };
      return box as never;
    });

    const pending = promptConnectTenant([], "Connect Tenant", false, async () => true, {
      tenantUrl: "https://acme.eu.qlikcloud.com",
      contextName: "acme",
    });
    await expect(pending).resolves.toMatchObject({
      name: "acme",
      tenantUrl: "https://acme.eu.qlikcloud.com",
      authMethod: "api-key",
    });
    expect(vscode.window.showInputBox).not.toHaveBeenCalled();
    expect(shown.length).toBeGreaterThan(0);
  });
});
