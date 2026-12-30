import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { VerifyConfigError } from "../errors";
import { asRecord } from "../parsers/json";
import type { AnchorAssertionResult, MeasureAssertionResult } from "./checks";

const execFileAsync = promisify(execFile);

export const VERIFY_CHANGES_FILE = "hypersmith.verify-changes.json";
export const LEGACY_VERIFY_CHANGES_FILE = "qlik-forge.verify-changes.json";

export interface VerifyChangeDeclaration {
  measures: string[];
  anchors: string[];
  sourcePath: string;
  ignoredReason?: string;
}

export function verifyChangesFile(workspaceRoot: string): string | undefined {
  if (existsSync(join(workspaceRoot, VERIFY_CHANGES_FILE))) {
    return VERIFY_CHANGES_FILE;
  }
  if (existsSync(join(workspaceRoot, LEGACY_VERIFY_CHANGES_FILE))) {
    return LEGACY_VERIFY_CHANGES_FILE;
  }
  return undefined;
}

export async function loadVerifyChangeDeclaration(
  workspaceRoot: string,
  options: { baseSha?: string } = {},
): Promise<VerifyChangeDeclaration | undefined> {
  const sourcePath = verifyChangesFile(workspaceRoot);
  if (!sourcePath) {
    return undefined;
  }
  const baseSha = options.baseSha?.trim();
  if (baseSha) {
    const changed = await fileChangedSince(workspaceRoot, baseSha, sourcePath);
    if (changed !== true) {
      return {
        measures: [],
        anchors: [],
        sourcePath,
        ignoredReason:
          changed === false
            ? `${sourcePath} is unchanged from the pull request base, so it does not apply to this pull request.`
            : `${sourcePath} could not be compared with the pull request base, so it does not apply to this pull request.`,
      };
    }
  }
  const raw = await readFile(join(workspaceRoot, sourcePath), "utf8");
  return { ...parseVerifyChangeDeclaration(raw, sourcePath), sourcePath };
}

export function parseVerifyChangeDeclaration(
  raw: string,
  sourcePath = VERIFY_CHANGES_FILE,
): { measures: string[]; anchors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new VerifyConfigError(
      sourcePath,
      `Not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const root = asRecord(parsed);
  if (!root) {
    throw new VerifyConfigError(sourcePath, "Root value must be a JSON object.");
  }
  return {
    measures: readNameList(root.measures, sourcePath, "measures"),
    anchors: readNameList(root.anchors, sourcePath, "anchors"),
  };
}

export function applyDeclaredMeasureChange(
  result: MeasureAssertionResult,
  declared: ReadonlySet<string>,
): MeasureAssertionResult {
  if (!declared.has(result.name) || result.status !== "FAIL") {
    return result;
  }
  return {
    ...result,
    passed: true,
    status: "EXPECTED_CHANGE",
    failures: [],
  };
}

export function applyDeclaredAnchorChange(
  result: AnchorAssertionResult,
  declared: ReadonlySet<string>,
): AnchorAssertionResult {
  if (!declared.has(result.name) || result.status !== "FAIL") {
    return result;
  }
  return {
    ...result,
    passed: true,
    status: "EXPECTED_CHANGE",
  };
}

function readNameList(value: unknown, sourcePath: string, field: string): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new VerifyConfigError(sourcePath, `"${field}" must be an array of names.`);
  }
  return value.map((item, index) => {
    if (typeof item !== "string" || !item.trim()) {
      throw new VerifyConfigError(sourcePath, `"${field}[${index}]" must be a non-empty name.`);
    }
    return item.trim();
  });
}

async function fileChangedSince(
  workspaceRoot: string,
  baseSha: string,
  relativePath: string,
): Promise<boolean | undefined> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["diff", "--name-only", `${baseSha}...HEAD`, "--", relativePath],
      { cwd: workspaceRoot },
    );
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .includes(relativePath);
  } catch {
    return undefined;
  }
}
