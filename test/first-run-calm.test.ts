import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { askApiKey } from "../src/extension/apiKeyPrompt";

const mocks = vi.hoisted(() => {
  const created: Array<{
    prompt: string;
    validationMessage?: string;
    buttons: Array<{ tooltip?: string }>;
    trigger: (button: unknown) => void;
  }> = [];
  return {
    created,
    clipboard: { text: "" },
    showInformationMessage: vi.fn(),
  };
});

vi.mock("vscode", () => ({
  ThemeIcon: class {
    constructor(readonly id: string) {}
  },
  Uri: { parse: (value: string) => value },
  env: {
    clipboard: { readText: async () => mocks.clipboard.text },
    openExternal: vi.fn(async () => true),
  },
  window: {
    createInputBox: () => {
      let buttonHandler: ((button: unknown) => void) | undefined;
      let hideHandler: (() => void) | undefined;
      const box = {
        title: "",
        prompt: "",
        password: false,
        ignoreFocusOut: false,
        buttons: [] as Array<{ tooltip?: string }>,
        value: "",
        validationMessage: undefined as string | undefined,
        onDidTriggerButton: (cb: (button: unknown) => void) => {
          buttonHandler = cb;
        },
        onDidChangeValue: () => undefined,
        onDidAccept: () => undefined,
        onDidHide: (cb: () => void) => {
          hideHandler = cb;
        },
        show: () => undefined,
        hide: () => hideHandler?.(),
        dispose: () => undefined,
        trigger: (button: unknown) => buttonHandler?.(button),
      };
      mocks.created.push(box);
      return box;
    },
    onDidChangeWindowState: () => ({ dispose: () => undefined }),
    showInformationMessage: mocks.showInformationMessage,
  },
}));

function jwt(tenant: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86_400, aud: tenant, sub: "user-1" }),
  ).toString("base64url");
  return `${header}.${payload}.sig`;
}

describe("calmer first run", () => {
  it("offers Install qlik-cli as the only missing-CLI welcome button", async () => {
    const manifest = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      contributes: {
        viewsWelcome: Array<{ view: string; contents: string; when: string }>;
        menus: { "view/title": Array<{ command: string; when: string }> };
      };
    };
    const missing = manifest.contributes.viewsWelcome.filter((entry) => entry.when === "hypersmith.cliMissing");
    expect(missing.length).toBeGreaterThan(0);
    for (const entry of missing) {
      expect(entry.contents).toContain("[Install qlik-cli](command:hypersmith.installCli)");
      expect(entry.contents).not.toContain("Set CLI Path");
      expect(entry.contents).toContain("Hypersmith will install qlik-cli for you.");
    }
    const menu = manifest.contributes.menus["view/title"].filter((entry) =>
      entry.when.includes("hypersmith.spacesApps"),
    );
    expect(menu.find((entry) => entry.command === "hypersmith.installCli")?.when).toContain("hypersmith.cliMissing");
    expect(menu.find((entry) => entry.command === "hypersmith.setCliPath")?.when).toContain("hypersmith.cliMissing");
    expect(menu.find((entry) => entry.command === "hypersmith.generateGitHubDeployWorkflow")?.when).toContain(
      "hypersmith.hasBuilt",
    );
    expect(menu.find((entry) => entry.command === "hypersmith.setUpAgents")?.when).toContain("hypersmith.hasBuilt");
  });

  it("keeps GitHub setup off the first download and names Download after connect", async () => {
    const commands = await readFile(join(process.cwd(), "src/extension/commands.ts"), "utf8");
    expect(commands).toContain("Click Download on an app.");
    expect(commands).toContain("setStatusBarMessage");
    expect(commands).not.toContain("Expand a space and click Download");
    expect(commands).not.toContain("offerGitHubAfterDownload");
    expect(commands).toContain("offerGitHubAfterBuild");
    expect(commands).not.toContain("Installed qlik-cli at");
  });

  it("puts Use copied key on the key prompt and shows no extra toast", async () => {
    const tenant = "https://demo.eu.qlikcloud.com";
    const pending = askApiKey("Create Context", tenant);
    const box = mocks.created.at(-1)!;
    box.validationMessage = "Paste a Qlik API key for this tenant.";
    mocks.clipboard.text = jwt(tenant);
    await vi.waitFor(() => {
      expect(box.buttons.some((button) => button.tooltip === "Use copied key")).toBe(true);
    });
    expect(box.validationMessage).toBeUndefined();
    expect(box.prompt).toContain("Use copied key");
    expect(mocks.showInformationMessage).not.toHaveBeenCalled();
    box.trigger(box.buttons.find((button) => button.tooltip === "Use copied key"));
    await expect(pending).resolves.toMatch(/^eyJ/);
  });
});
