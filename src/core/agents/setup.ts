import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { dataDir } from "../layout/paths";
import { PACKAGE_ROOT } from "../packageRoot";
import { asRecord } from "../parsers/json";

export interface AgentFile {
  /** Relative to the workspace, with forward slashes. */
  path: string;
  status: "created" | "updated" | "unchanged" | "skipped";
  reason?: string;
}

export const AGENTS_FILE = "AGENTS.md";
const CLAUDE_SETTINGS_FILE = ".claude/settings.json";

const START = "<!-- hypersmith:start -->";
const END = "<!-- hypersmith:end -->";
/** Blocks from before 0.23.0, when Hypersmith was called Qlik Forge. */
const MARKERS = [
  [START, END],
  ["<!-- qlik-forge:start -->", "<!-- qlik-forge:end -->"],
] as const;

/** The skill in the package is the one source for the instructions. */
const SKILL_DIR = join(PACKAGE_ROOT, "skills", "hypersmith");

/** Claude Code asks the person before these commands, also in auto mode. */
const ASK_FIRST = [
  "*hypersmith* --approved*",
  "*hypersmith* --force*",
  "*hypersmith* contexts use *",
  "qlik app build *",
  "qlik app script set *",
  "qlik context use *",
];
export const CLAUDE_ASK_RULES = ["Bash", "PowerShell"].flatMap((tool) =>
  ASK_FIRST.map((command) => `${tool}(${command})`),
);

/** Adds or refreshes what coding agents need to work in a repository of downloaded apps. */
export async function setUpAgents(root: string): Promise<AgentFile[]> {
  const files = [
    await update(root, AGENTS_FILE, await instructionsBlock(), withBlock),
    await update(root, `${dataDir(root)}/FORMAT.md`, await readFile(join(SKILL_DIR, "FORMAT.md"), "utf8"), (_, text) => text),
  ];
  // Claude Code reads AGENTS.md itself, but only when there is no CLAUDE.md.
  for (const [path, line] of [
    ["CLAUDE.md", "@AGENTS.md"],
    [".claude/CLAUDE.md", "@../AGENTS.md"],
  ] as const) {
    if ((await readOptional(join(root, path))) !== undefined) {
      files.push(await update(root, path, line, withImport));
    }
  }
  files.push(await updateClaudeSettings(root));
  return files;
}

async function instructionsBlock(): Promise<string> {
  const skill = await readFile(join(SKILL_DIR, "SKILL.md"), "utf8");
  const body = skill
    .replace(/\r\n/g, "\n")
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .trim()
    .replace(/^#/gm, "##");
  return `${START}\n<!-- Written by Hypersmith. Text between these markers is replaced by "hypersmith agents init". -->\n\n${body}\n\n${END}`;
}

function withBlock(current: string | undefined, block: string): string {
  if (current === undefined) {
    return `# Instructions for AI agents\n\n${block}\n`;
  }
  for (const [startMarker, endMarker] of MARKERS) {
    const start = current.indexOf(startMarker);
    const end = current.indexOf(endMarker, start);
    if (start >= 0 && end >= 0) {
      return current.slice(0, start) + block + current.slice(end + endMarker.length);
    }
  }
  return appendTo(current, block);
}

function withImport(current: string | undefined, line: string): string {
  const text = current ?? "";
  // A CLAUDE.md that links to AGENTS.md already holds the block.
  if (MARKERS.some(([start]) => text.includes(start)) || /(^|\s)@\S*AGENTS\.md\b/m.test(text)) {
    return text;
  }
  return appendTo(text, line);
}

function appendTo(current: string, text: string): string {
  const before = current.trimEnd();
  return before ? `${before}\n\n${text}\n` : `${text}\n`;
}

async function updateClaudeSettings(root: string): Promise<AgentFile> {
  const text = await readOptional(join(root, CLAUDE_SETTINGS_FILE));
  let settings: Record<string, unknown> | undefined = {};
  if (text?.trim()) {
    try {
      settings = asRecord(JSON.parse(text) as unknown);
    } catch {
      settings = undefined;
    }
  }
  const permissions = settings?.permissions === undefined ? {} : asRecord(settings.permissions);
  const ask = permissions?.ask ?? [];
  if (!settings || !permissions || !Array.isArray(ask)) {
    return {
      path: CLAUDE_SETTINGS_FILE,
      status: "skipped",
      reason: "The file could not be read as settings, so the rules that make Claude Code ask first were not added.",
    };
  }
  const missing = CLAUDE_ASK_RULES.filter((rule) => !ask.includes(rule));
  if (missing.length === 0) {
    return { path: CLAUDE_SETTINGS_FILE, status: "unchanged" };
  }
  const next = { ...settings, permissions: { ...permissions, ask: [...(ask as unknown[]), ...missing] } };
  return update(root, CLAUDE_SETTINGS_FILE, `${JSON.stringify(next, null, 2)}\n`, (_, json) => json);
}

async function update(
  root: string,
  path: string,
  content: string,
  merge: (current: string | undefined, content: string) => string,
): Promise<AgentFile> {
  const absolute = join(root, path);
  const raw = await readOptional(absolute);
  const current = raw?.replace(/\r\n/g, "\n");
  const next = merge(current, content.replace(/\r\n/g, "\n"));
  if (next === current) {
    return { path, status: "unchanged" };
  }
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, raw?.includes("\r\n") ? next.replace(/\n/g, "\r\n") : next, "utf8");
  return { path, status: raw === undefined ? "created" : "updated" };
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}
