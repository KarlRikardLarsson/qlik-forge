import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readFolderTenant } from "../context/binding";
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
/** Tenant skill template. Swap this file to change what Set Up AI Agents installs. */
export const TENANT_SKILL_TEMPLATE = join(PACKAGE_ROOT, "skills", "hypersmith-qlik-tenant", "SKILL.md");
export const TENANT_SKILL_PATHS = [
  ".claude/skills/hypersmith-qlik-tenant/SKILL.md",
  ".agents/skills/hypersmith-qlik-tenant/SKILL.md",
] as const;
const BOUND_LINE = "This folder is bound to one Qlik Cloud tenant: {{tenantUrl}}";

/** Claude Code asks the person before these commands, also in auto mode. */
const ASK_FIRST = [
  "*hypersmith* --approved*",
  "*hypersmith* --force*",
  "*hypersmith* contexts use *",
  "qlik app build *",
  "qlik app script set *",
];
export const CLAUDE_ASK_RULES = ["Bash", "PowerShell"].flatMap((tool) =>
  ASK_FIRST.map((command) => `${tool}(${command})`),
);

const ALLOW = ["hypersmith *", "qlik * --context *"];
export const CLAUDE_ALLOW_RULES = ["Bash", "PowerShell"].flatMap((tool) =>
  ALLOW.map((command) => `${tool}(${command})`),
);

/** Fill the tenant skill. An unknown URL becomes a pointer at the manifest. */
export function fillTenantSkill(template: string, tenantUrl: string | undefined): string {
  if (!tenantUrl) {
    return template.replace(BOUND_LINE, "see .hypersmith/manifest.json");
  }
  return template.replaceAll("{{tenantUrl}}", tenantUrl);
}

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
  const skill = fillTenantSkill(
    await readFile(TENANT_SKILL_TEMPLATE, "utf8"),
    (await readFolderTenant(root))?.tenantUrl,
  );
  for (const path of TENANT_SKILL_PATHS) {
    files.push(await update(root, path, skill, (_, text) => text));
  }
  return files;
}

/** Rewrite the installed skill after the folder tenant changes. Does nothing until agents are set up. */
export async function refreshAgentsIfInstalled(root: string): Promise<void> {
  const agents = await readOptional(join(root, AGENTS_FILE));
  const installed = await readOptional(join(root, TENANT_SKILL_PATHS[0]));
  if (!agents?.includes(START) && installed === undefined) {
    return;
  }
  await setUpAgents(root);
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
  const allow = permissions?.allow ?? [];
  if (!settings || !permissions || !Array.isArray(ask) || !Array.isArray(allow)) {
    return {
      path: CLAUDE_SETTINGS_FILE,
      status: "skipped",
      reason: "The file could not be read as settings, so the rules that make Claude Code ask first were not added.",
    };
  }
  const missingAsk = CLAUDE_ASK_RULES.filter((rule) => !ask.includes(rule));
  const missingAllow = CLAUDE_ALLOW_RULES.filter((rule) => !allow.includes(rule));
  const keptAsk = (ask as unknown[]).filter((rule) => rule !== "Bash(qlik context use *)" && rule !== "PowerShell(qlik context use *)");
  if (missingAsk.length === 0 && missingAllow.length === 0 && keptAsk.length === ask.length) {
    return { path: CLAUDE_SETTINGS_FILE, status: "unchanged" };
  }
  const next = {
    ...settings,
    permissions: {
      ...permissions,
      allow: [...(allow as unknown[]), ...missingAllow],
      ask: [...keptAsk, ...missingAsk],
    },
  };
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
