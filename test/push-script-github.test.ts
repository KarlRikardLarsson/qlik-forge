import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

const mocks = vi.hoisted(() => {
  const registered = new Map<string, (...args: unknown[]) => unknown>();
  const contexts: Array<{ id: string; value: unknown }> = [];
  const offers: string[] = [];
  const folders: Array<{ name: string; uri: { fsPath: string } }> = [];
  return {
    registered,
    contexts,
    offers,
    folders,
    confirmAndPushScript: vi.fn(async () => true),
    confirmFolderTenant: vi.fn(async () => true),
  };
});

vi.mock("vscode", () => ({
  ProgressLocation: { Notification: 15 },
  Uri: class {},
  commands: {
    registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
      mocks.registered.set(id, handler);
      return { dispose: () => undefined };
    },
    executeCommand: vi.fn(async (id: string, ...args: unknown[]) => {
      if (id === "setContext") {
        mocks.contexts.push({ id: String(args[0]), value: args[1] });
      }
      return undefined;
    }),
  },
  window: {
    showInformationMessage: vi.fn(async (message: string) => {
      mocks.offers.push(message);
      return undefined;
    }),
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    withProgress: vi.fn(async (_options: unknown, task: () => Promise<unknown>) => task()),
  },
  workspace: {
    get workspaceFolders() {
      return mocks.folders;
    },
    getConfiguration: () => ({ get: () => undefined, inspect: () => undefined }),
    textDocuments: [],
  },
}));

vi.mock("../src/extension/confirm", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    confirmAndPushScript: mocks.confirmAndPushScript,
    confirmFolderTenant: mocks.confirmFolderTenant,
  };
});

import { registerCommands } from "../src/extension/commands";
import type { Session } from "../src/extension/session";

describe("Push Load Script and GitHub", () => {
  it("marks the first successful push as built and offers Create GitHub Integration", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-push-"));
    await mkdir(join(root, "apps", "Sales", "src"), { recursive: true });
    await writeFile(join(root, "apps", "Sales", "src", "config.yml"), "name: Sales\n");
    mocks.folders.splice(0, mocks.folders.length, { name: "apps", uri: { fsPath: root } });
    const state = new Map<string, unknown>();
    const context = {
      extension: { packageJSON: { version: "0.28.1" } },
      subscriptions: [],
      globalState: {
        get: (key: string) => state.get(key),
        update: async (key: string, value: unknown) => {
          state.set(key, value);
        },
      },
    } as unknown as vscode.ExtensionContext;
    const session = {
      cli: () => ({ run: async () => ({ stdout: "", stderr: "", exitCode: 0, command: "qlik", args: [] }) }),
      contexts: () => [{ name: "acme", current: true, server: "https://acme.example" }],
      tenant: () => ({ name: "acme", current: true, server: "https://acme.example" }),
      isCliAvailable: async () => true,
      loadContexts: async () => undefined,
      log: () => undefined,
      showError: () => undefined,
    } as unknown as Session;

    registerCommands(context, { session, refreshAll: async () => undefined });
    await mocks.registered.get("hypersmith.pushScript")!({
      app: { id: "app-1", name: "Sales" },
    });

    expect(mocks.confirmAndPushScript).toHaveBeenCalled();
    expect(state.get("hypersmith.hasBuilt")).toBe(true);
    expect(mocks.contexts).toContainEqual({ id: "hypersmith.hasBuilt", value: true });
    await vi.waitFor(() => {
      expect(mocks.offers.some((message) => message.includes("Connect GitHub"))).toBe(true);
    });
  });

  it("shows Create GitHub Integration in the menu once a tenant is connected", async () => {
    const manifest = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      contributes: { menus: { "view/title": Array<{ command: string; when: string }> } };
    };
    const item = manifest.contributes.menus["view/title"].find(
      (entry) => entry.command === "hypersmith.generateGitHubDeployWorkflow",
    );
    expect(item?.when).toContain("!hypersmith.noContexts");
    expect(item?.when).not.toContain("hypersmith.hasBuilt");
  });
});
