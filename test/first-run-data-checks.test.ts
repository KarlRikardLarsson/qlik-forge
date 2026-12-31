import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("run data checks", () => {
  it("offers Run data checks after setup and registers the command", async () => {
    const manifest = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      activationEvents: string[];
      contributes: {
        commands: Array<{ command: string; title: string }>;
        menus: { "view/title": Array<{ command: string; when: string }> };
      };
    };
    const commands = await readFile(join(process.cwd(), "src/extension/commands.ts"), "utf8");
    expect(manifest.contributes.commands.find((entry) => entry.command === "hypersmith.runDataChecks")?.title).toBe(
      "Run Data Checks",
    );
    expect(manifest.activationEvents).toContain("onCommand:hypersmith.runDataChecks");
    expect(
      manifest.contributes.menus["view/title"].some((entry) => entry.command === "hypersmith.runDataChecks"),
    ).toBe(true);
    expect(commands).toContain('"Run data checks"');
    expect(commands).toContain("verify-data");
    expect(commands).not.toContain("verifySandboxData");
    expect(commands).not.toContain("Run hypersmith verify-data to check a temporary sandbox copy.");
  });
});
