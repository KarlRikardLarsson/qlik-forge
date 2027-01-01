import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const JARGON = [/\bcommit\b/i, /\bPR\b/, /\bpull request\b/i, /\bmerge\b/i, /\bbranch\b/i, /\bpush\b/i];

interface Manifest {
  contributes: {
    commands: Array<{ command: string; title: string }>;
    menus: Record<string, Array<{ command: string; group?: string }>>;
    viewsWelcome: Array<{ contents: string }>;
    walkthroughs: Array<{ title: string; description: string; steps: Array<{ title: string; description: string }> }>;
  };
}

function hits(text: string): string[] {
  return JARGON.filter((pattern) => pattern.test(text)).map((pattern) => pattern.source);
}

describe("default UI stays free of git words", () => {
  it("keeps commit, PR, pull request, merge, branch, and push out of the default UI", async () => {
    const manifest = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as Manifest;
    const advanced = new Set(
      manifest.contributes.menus["view/title"]
        .filter((entry) => entry.group && !entry.group.startsWith("navigation"))
        .map((entry) => entry.command),
    );
    const defaultCommands = new Set(
      Object.values(manifest.contributes.menus)
        .flat()
        .filter((entry) => !entry.group || entry.group.startsWith("navigation") || entry.group.startsWith("inline"))
        .map((entry) => entry.command),
    );
    const surfaces = [
      ...manifest.contributes.viewsWelcome.map((entry) => entry.contents),
      ...manifest.contributes.walkthroughs.flatMap((walkthrough) => [
        walkthrough.title,
        walkthrough.description,
        ...walkthrough.steps.flatMap((step) => [step.title, step.description]),
      ]),
      ...manifest.contributes.commands
        .filter((entry) => defaultCommands.has(entry.command) && !advanced.has(entry.command))
        .map((entry) => entry.title),
    ];
    for (const file of [
      "src/extension/confirm.ts",
      "src/extension/commands.ts",
      "src/extension/views/spacesAppsProvider.ts",
      "src/extension/githubSession.ts",
    ]) {
      const source = await readFile(join(process.cwd(), file), "utf8");
      surfaces.push(...[...source.matchAll(/(["'`])(?:\\.|(?!\1).)*\1/g)].map((match) => match[0]));
    }

    const found = surfaces.flatMap((text) => hits(text).map((word) => `${word}: ${text.slice(0, 80)}`));
    expect(found).toEqual([]);
  });
});
