import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT } from "../src/cli/exitCodes";
import { HELP_TEXT } from "../src/cli/help";
import { runCli } from "../src/cli/run";
import { launcherDirectory, windowsLauncher, writeLaunchers } from "../src/core/agents/launcher";
import { CLAUDE_ALLOW_RULES, CLAUDE_ASK_RULES, setUpAgents, TENANT_SKILL_PATHS } from "../src/core/agents/setup";
import { writeFolderTenant } from "../src/core/context/binding";
import { checkWorkspace } from "../src/core/check/workspace";
import { cleanupUnbuiltApp } from "../src/core/unbuild/cleanup";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hypersmith-agents-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const read = (path: string): Promise<string> => readFile(join(root, path), "utf8");
async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}
const statuses = async (): Promise<Record<string, string>> =>
  Object.fromEntries((await setUpAgents(root)).map((file) => [file.path, file.status]));

describe("setUpAgents", () => {
  it("writes the files once, and changes nothing the second time", async () => {
    expect(await statuses()).toEqual({
      "AGENTS.md": "created",
      ".hypersmith/FORMAT.md": "created",
      ".claude/settings.json": "created",
      ".claude/skills/hypersmith-qlik-tenant/SKILL.md": "created",
      ".agents/skills/hypersmith-qlik-tenant/SKILL.md": "created",
    });
    const agents = await read("AGENTS.md");
    expect(agents).toContain("## Qlik Cloud apps in this repository");
    expect(agents).not.toContain("description:");
    expect(new Set(Object.values(await statuses()))).toEqual(new Set(["unchanged"]));
  });

  it("keeps the person's own text and settings", async () => {
    await put("AGENTS.md", "# Ours\r\n\r\nUse Swedish titles.\r\n");
    await put("CLAUDE.md", "Be brief.\n");
    await put(".claude/settings.json", JSON.stringify({ model: "x", permissions: { allow: ["Read"], ask: ["Bash(rm *)"] } }));
    await setUpAgents(root);
    await writeFile(join(root, "AGENTS.md"), `${await read("AGENTS.md")}\r\nAfter.\r\n`);
    expect(await statuses()).toMatchObject({ "AGENTS.md": "unchanged", "CLAUDE.md": "unchanged" });

    const agents = await read("AGENTS.md");
    expect(agents).toMatch(/^# Ours\r\n\r\nUse Swedish titles\.\r\n/);
    expect(agents).toMatch(/After\.\r\n$/);
    expect(agents).not.toMatch(/[^\r]\n/);
    expect(await read("CLAUDE.md")).toBe("Be brief.\n\n@AGENTS.md\n");
    expect(JSON.parse(await read(".claude/settings.json"))).toEqual({
      model: "x",
      permissions: { allow: ["Read", ...CLAUDE_ALLOW_RULES], ask: ["Bash(rm *)", ...CLAUDE_ASK_RULES] },
    });
  });

  it("replaces an older block in place", async () => {
    await put("AGENTS.md", "Before\n<!-- hypersmith:start -->\nold text\n<!-- hypersmith:end -->\nAfter\n");
    await setUpAgents(root);
    const agents = await read("AGENTS.md");
    expect(agents).toMatch(/^Before\n<!-- hypersmith:start -->/);
    expect(agents).toMatch(/<!-- hypersmith:end -->\nAfter\n$/);
    expect(agents).not.toContain("old text");
  });

  it("leaves settings it cannot read alone", async () => {
    await put(".claude/settings.json", "{ // comment\n}");
    expect(await statuses()).toMatchObject({ ".claude/settings.json": "skipped" });
    expect(await read(".claude/settings.json")).toBe("{ // comment\n}");
  });
});

describe("tenant skill", () => {
  it("installs the bound URL and the rule against qlik context use", async () => {
    await writeFolderTenant(root, { tenantUrl: "https://acme.eu.qlikcloud.com", context: "acme" });
    await setUpAgents(root);
    for (const path of TENANT_SKILL_PATHS) {
      const skill = await read(path);
      expect(skill).toContain("https://acme.eu.qlikcloud.com");
      expect(skill).toContain("Run `qlik context use`");
      expect(skill).toContain("## Never");
    }
  });

  it("points at the manifest when the tenant URL is unknown", async () => {
    await setUpAgents(root);
    const skill = await read(TENANT_SKILL_PATHS[0]);
    expect(skill).toContain("see .hypersmith/manifest.json");
    expect(skill).not.toContain("{{tenantUrl}}");
  });

  it("rewrites the installed skill when the binding changes", async () => {
    await writeFolderTenant(root, { tenantUrl: "https://acme.eu.qlikcloud.com", context: "acme" });
    await setUpAgents(root);
    await writeFolderTenant(root, { tenantUrl: "https://other.eu.qlikcloud.com", context: "other" });
    expect(await read(TENANT_SKILL_PATHS[0])).toContain("https://other.eu.qlikcloud.com");
  });

  it("does not pre-approve qlik context use", async () => {
    await setUpAgents(root);
    const settings = await read(".claude/settings.json");
    expect(settings).not.toContain("qlik context use");
    expect(JSON.parse(settings).permissions.allow).toEqual(expect.arrayContaining(CLAUDE_ALLOW_RULES));
  });
});

describe("agent instructions", () => {
  it("names only commands that exist and explains every exit code", async () => {
    const skill = await readFile(join(__dirname, "..", "skills", "hypersmith", "SKILL.md"), "utf8");
    const commands = [...skill.matchAll(/`hypersmith ([a-z][a-z-]*)/g)].map((match) => match[1] ?? "");
    expect(commands.length).toBeGreaterThan(8);
    for (const command of commands) {
      expect(HELP_TEXT).toMatch(new RegExp(`^  ${command}\\b`, "m"));
    }
    for (const code of Object.values(EXIT)) {
      expect(skill).toContain(`| ${code} |`);
    }
  });

  it("gives examples that have the download format and pass the checks", async () => {
    const text = await readFile(join(__dirname, "..", "skills", "hypersmith", "FORMAT.md"), "utf8");
    const [measures, dimensions, sheet] = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => match[1] ?? "");
    await put("apps/Sales/src/measures.json", measures ?? "");
    await put("apps/Sales/src/dimensions.json", dimensions ?? "");
    await put("apps/Sales/src/objects/sheet.json", sheet ?? "");
    expect((await cleanupUnbuiltApp(join(root, "apps/Sales/src"))).filesRewritten).toEqual([]);
    expect((await checkWorkspace(root)).findings).toEqual([]);
  });
});

describe("hypersmith format", () => {
  const format = (...args: string[]): ReturnType<typeof runCli> =>
    runCli(["format", ...args, "--cwd", root, "--json"]);

  it("writes files like a download, and never deletes one", async () => {
    await put("apps/Sales/src/measures.json", '[{"qInfo":{"qId":"m","qType":"measure"},"modifiedDate":"x"}]');
    await put("apps/Sales/src/script.qvs", "LOAD 1;");
    const result = await format("Sales");
    expect(JSON.parse(result.stdout).data.filesRewritten).toEqual(["apps/Sales/src/measures.json"]);
    expect(await read("apps/Sales/src/measures.json")).toBe(
      `${JSON.stringify([{ qInfo: { qId: "m", qType: "measure" } }], null, 2)}\n`,
    );
    expect(await read("apps/Sales/src/script.qvs")).toBe("LOAD 1;");
    expect(JSON.parse((await format()).stdout).data.filesRewritten).toEqual([]);
  });

  it("names invalid files and unknown apps", async () => {
    await put("apps/Sales/src/measures.json", "[");
    expect(JSON.parse((await format()).stdout).error.message).toContain("apps/Sales/src/measures.json");
    expect(JSON.parse((await format("Nope")).stdout).error.code).toBe("APP_NOT_FOUND");
  });
});

describe("launchers", () => {
  it.skipIf(process.platform === "win32")("runs the CLI and passes on arguments and the exit code", async () => {
    const cliScript = join(root, "it's å.js");
    await writeFile(
      cliScript,
      "console.log(JSON.stringify([process.argv.slice(2), process.env.HYPERSMITH_QLIK_PATH])); process.exitCode = 12;",
    );
    const options = { runtime: process.execPath, cliScript, qlikPath: "/opt/my qlik", home: root };
    const [directory = ""] = await writeLaunchers(options);
    expect(directory).toBe(launcherDirectory(root));
    const run = (): { status: number; stdout: string; stderr: string } => {
      try {
        execFileSync(join(directory, "hypersmith"), ["build", "a b", "$x"], { encoding: "utf8", stdio: "pipe" });
      } catch (error) {
        return error as { status: number; stdout: string; stderr: string };
      }
      throw new Error("expected a non-zero exit code");
    };
    const ran = run();
    expect(ran.status).toBe(12);
    expect(JSON.parse(ran.stdout)).toEqual([["build", "a b", "$x"], "/opt/my qlik"]);

    await rm(cliScript);
    expect(run()).toMatchObject({ status: 1, stderr: expect.stringContaining("Open VS Code") });
    await chmod(join(directory, "hypersmith"), 0o644);
    await writeLaunchers(options);
    expect((await stat(join(directory, "hypersmith"))).mode & 0o111).not.toBe(0);
  });

  it("keeps user folder names out of the Windows script", () => {
    const script = windowsLauncher({
      runtime: "C:\\Users\\Åsa\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
      cliScript: "c:\\users\\åsa\\.vscode\\extensions\\hypersmith\\dist\\cli.js",
      qlikPath: "qlik",
      home: "C:\\Users\\Åsa",
    });
    expect(script).toContain('set "RUNTIME=%USERPROFILE%\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe"');
    expect(script).toContain('set "CLI=%USERPROFILE%\\.vscode\\extensions\\hypersmith\\dist\\cli.js"');
    expect(script).not.toMatch(/å/i);
    expect(script).not.toMatch(/[^\r]\n/);
  });
});
