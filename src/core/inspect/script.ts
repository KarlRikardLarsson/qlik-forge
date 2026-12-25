import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { discoverDownloadedApps } from "../layout/manifest";
import type { ScriptInspection, ScriptSection } from "../types";

const TAB_MARKER = /^\/\/\/\$tab\s*(.*)$/i;
/** Quoted text is matched first, so a path such as [lib://Data/*.qvd] is not read as a comment. */
const QUOTED_OR_COMMENT = /'[^'\n]*'|"[^"\n]*"|\[[^\]\n]*\]|\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*/g;
const NAME = String.raw`((?:\[[^\]\n]+\]|"[^"\n]+"|'[^'\n]+'|\$\([^)\n]*\)|[^\s;()\[\]"',])+)`;
const STORE_STATEMENT = new RegExp(String.raw`\bSTORE\b[^;]*?\bINTO\s+${NAME}[^;]*`, "gi");
const FROM_SOURCE = new RegExp(String.raw`\bFROM\s+${NAME}`, "gi");
const LIB_CONNECT = new RegExp(String.raw`\bLIB\s+CONNECT\s+TO\s+${NAME}`, "gi");
const ASSIGNMENT = /(?:^|;|\bTHEN\b)\s*(?:SET|LET)\s+([^=;\n]+?)\s*=/gim;
/** LET can be left out at the start of a statement. */
const BARE_ASSIGNMENT = /(?:^|;)\s*([^\s=;]+)\s*=/g;
const LOOP_VARIABLE = /(?:^|;)\s*FOR\s+(?:EACH\s+)?([^\s=;]+)/gim;
const LIB_PATH = /lib:\/\/([^/\]'"\r\n;]+)/gi;

export async function inspectAppScript(srcDir: string): Promise<ScriptInspection | undefined> {
  const root = resolve(srcDir, "..", "..", "..");
  const app = (await discoverDownloadedApps(root)).find(
    (entry) => normalized(join(root, entry.srcPath)) === normalized(srcDir),
  );
  const candidates = [...(app ? [join(root, app.scriptPath)] : []), join(srcDir, "script.qvs")];
  for (const filePath of candidates) {
    const text = await readFile(filePath, "utf8").catch(() => undefined);
    if (text !== undefined) {
      return { filePath, ...parseScript(text) };
    }
  }
  return undefined;
}

export function parseScript(text: string): Omit<ScriptInspection, "filePath"> {
  const source = text.replace(/\r\n/g, "\n").trimEnd();
  const lines = source ? source.split("\n") : [];
  const code = withoutComments(source);
  const writes = namesIn(code, STORE_STATEMENT);
  const reads = namesIn(code.replace(STORE_STATEMENT, " "), FROM_SOURCE);
  return {
    lineCount: lines.length,
    sections: readSections(lines),
    connections: unique([...namesIn(code, LIB_CONNECT), ...namesIn(code, LIB_PATH)]),
    reads,
    writes,
  };
}

/** Tells whether the script sets a variable, including names built with $(...). */
export function scriptVariableMatcher(text: string): (name: string) => boolean {
  const code = withoutComments(text.replace(/\r\n/g, "\n"));
  const matches = [ASSIGNMENT, BARE_ASSIGNMENT, LOOP_VARIABLE].flatMap((pattern) => [
    ...code.matchAll(pattern),
  ]);
  const patterns = matches.map((match) => {
    const parts = unquote((match[1] ?? "").trim()).split(/\$\([^)]*\)/);
    return new RegExp(`^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  });
  return (name) => patterns.some((pattern) => pattern.test(name));
}

function withoutComments(source: string): string {
  return source
    .replace(QUOTED_OR_COMMENT, (match) => (/^\/[/*]/.test(match) ? " " : match))
    .replace(/\b(?:TRACE|REM)\b[^;]*;/gi, ";");
}

function readSections(lines: string[]): ScriptSection[] {
  const sections: ScriptSection[] = [];
  const starts = lines.flatMap((line, index) => {
    const marker = TAB_MARKER.exec(line);
    return marker ? [{ title: marker[1]?.trim() || "Untitled", index }] : [];
  });
  const firstTab = starts[0]?.index ?? lines.length;
  if (lines.slice(0, firstTab).some((line) => line.trim())) {
    starts.unshift({ title: "Main", index: 0 });
  }
  for (const [position, start] of starts.entries()) {
    const end = starts[position + 1]?.index ?? lines.length;
    sections.push({ title: start.title, line: start.index + 1, lineCount: end - start.index });
  }
  return sections;
}

function namesIn(code: string, pattern: RegExp): string[] {
  return unique([...code.matchAll(pattern)].map((match) => unquote((match[1] ?? "").trim())));
}

function unquote(value: string): string {
  return /^(?:\[[^\]]*\]|"[^"]*"|'[^']*')$/.test(value) ? value.slice(1, -1).trim() : value;
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function normalized(path: string): string {
  return resolve(path).normalize("NFC");
}
