import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("first-run names and primary actions", () => {
  it("titles connect as Connect Tenant and opens Get started from a unique command", async () => {
    const manifest = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      contributes: {
        commands: Array<{ command: string; title: string }>;
        walkthroughs: Array<{ id: string; title: string }>;
      };
    };
    expect(manifest.contributes.commands.find((entry) => entry.command === "hypersmith.connectTenant")?.title).toBe(
      "Connect Tenant",
    );
    expect(manifest.contributes.commands.find((entry) => entry.command === "hypersmith.openGetStarted")?.title).toBe(
      "Open Get Started",
    );
    expect(manifest.contributes.walkthroughs[0]?.title).toBe("Get started with Hypersmith");
  });

  it("makes Build the first Safe Build action and labels the tenant URL button Advanced", async () => {
    const confirm = await readFile(join(process.cwd(), "src/extension/confirm.ts"), "utf8");
    const prompts = await readFile(join(process.cwd(), "src/extension/prompts.ts"), "utf8");
    const commands = await readFile(join(process.cwd(), "src/extension/commands.ts"), "utf8");
    expect(confirm).toMatch(/buildLabel,\s*"Review Changes"/);
    expect(confirm).toContain("You reviewed the changes. Build");
    expect(prompts).toContain('tooltip: "Advanced"');
    expect(prompts).toContain("choose Advanced for Client ID and Secret");
    expect(commands).toContain("openGetStarted:");
    expect(commands).toContain("workbench.action.openWalkthrough");
    expect(commands).not.toContain('executeCommand("hypersmith.openGetStarted")');
  });
});
