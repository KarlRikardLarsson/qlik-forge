import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import { registerCommands } from "../src/extension/commands";
import type { Session } from "../src/extension/session";

const { registered } = vi.hoisted(() => ({
  registered: new Set<string>(),
}));

vi.mock("vscode", () => ({
  commands: {
    registerCommand: vi.fn((id: string) => {
      registered.add(id);
      return { dispose: () => undefined };
    }),
  },
  Uri: class {},
  window: {},
  workspace: {},
}));

interface PackageManifest {
  activationEvents: string[];
  contributes: {
    commands: Array<{ command: string; title: string }>;
    menus: Record<string, Array<{ command: string }>>;
    viewsWelcome: Array<{ contents: string }>;
  };
}

async function readManifest(): Promise<PackageManifest> {
  const raw = await readFile(join(process.cwd(), "package.json"), "utf8");
  return JSON.parse(raw) as PackageManifest;
}

describe("extension manifest and command registration contract", () => {
  beforeEach(() => {
    registered.clear();
  });

  it("registers every contributed command and leaves no orphan registrations", async () => {
    const manifest = await readManifest();
    const contributed = new Set(manifest.contributes.commands.map((entry) => entry.command));

    const fakeContext = {
      extension: { packageJSON: { version: "0.0.0-test" } },
      subscriptions: [] as Array<{ dispose(): void }>,
    } as unknown as vscode.ExtensionContext;
    const fakeSession = {} as Session;

    registerCommands(fakeContext, {
      session: fakeSession,
      refreshAll: async () => undefined,
    });

    // Registered directly in extension.ts alongside Updates lifecycle.
    const extensionSource = await readFile(join(process.cwd(), "src/extension/extension.ts"), "utf8");
    for (const match of extensionSource.matchAll(/registerCommand\(\s*"(hypersmith\.[^"]+)"/g)) {
      registered.add(match[1]!);
    }

    const missingRegistrations = [...contributed].filter((id) => !registered.has(id));
    const undeclaredRegistrations = [...registered].filter((id) => !contributed.has(id));

    expect(missingRegistrations).toEqual([]);
    expect(undeclaredRegistrations).toEqual([]);
  });

  it("keeps activationEvents, menus, and viewsWelcome command links in sync with contributes.commands", async () => {
    const manifest = await readManifest();
    const contributed = new Set(manifest.contributes.commands.map((entry) => entry.command));

    const activationCommands = manifest.activationEvents
      .filter((event) => event.startsWith("onCommand:"))
      .map((event) => event.slice("onCommand:".length));
    expect(activationCommands.filter((id) => !contributed.has(id))).toEqual([]);

    const menuCommands = Object.values(manifest.contributes.menus)
      .flat()
      .map((entry) => entry.command);
    expect(menuCommands.filter((id) => !contributed.has(id))).toEqual([]);

    const welcomeCommands = manifest.contributes.viewsWelcome.flatMap((entry) =>
      [...entry.contents.matchAll(/\(command:(hypersmith\.[^)]+)\)/g)].map((match) => match[1]!),
    );
    expect(welcomeCommands.length).toBeGreaterThan(0);
    expect(welcomeCommands.filter((id) => !contributed.has(id))).toEqual([]);
  });
});
