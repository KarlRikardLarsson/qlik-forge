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
  id?: string;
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
  options: { baseSha?: string; declarationId?: string } = {},
): Promise<VerifyChangeDeclaration | undefined> {
  const sourcePath = verifyChangesFile(workspaceRoot);
  if (!sourcePath) {
    return undefined;
  }
  const raw = await readFile(join(workspaceRoot, sourcePath), "utf8");
  const parsed = parseVerifyChangeDeclaration(raw, sourcePath);
  const baseSha = options.baseSha?.trim();
  const declarationId = options.declarationId?.trim();
  if (!baseSha) {
    return { ...parsed, sourcePath };
  }

  const changed = await fileChangedSince(workspaceRoot, baseSha, sourcePath);
  if (changed !== true) {
    return {
      measures: [],
      anchors: [],
      sourcePath,
      ...(parsed.id ? { id: parsed.id } : {}),
      ignoredReason:
        changed === false
          ? `${sourcePath} is unchanged from the pull request base, so it does not apply to this pull request.`
          : `${sourcePath} could not be compared with the pull request base, so it does not apply to this pull request.`,
    };
  }

  if (parsed.id) {
    if (!declarationId) {
      return {
        measures: [],
        anchors: [],
        sourcePath,
        id: parsed.id,
        ignoredReason: `${sourcePath} declares id "${parsed.id}", but this run has no pull request id, so the declaration does not apply.`,
      };
    }
    if (parsed.id !== declarationId) {
      return {
        measures: [],
        anchors: [],
        sourcePath,
        id: parsed.id,
        ignoredReason: `${sourcePath} declares id "${parsed.id}", which is not this pull request (${declarationId}).`,
      };
    }
    return { ...parsed, sourcePath };
  }

  const base = await readBaseDeclaration(workspaceRoot, baseSha, sourcePath);
  return {
    measures: namesAddedInThisPullRequest(parsed.measures, base?.measures ?? []),
    anchors: namesAddedInThisPullRequest(parsed.anchors, base?.anchors ?? []),
    sourcePath,
  };
}

export function parseVerifyChangeDeclaration(
  raw: string,
  sourcePath = VERIFY_CHANGES_FILE,
): { measures: string[]; anchors: string[]; id?: string } {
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
  const id = readOptionalId(root.id ?? root.pullRequest, sourcePath);
  return {
    measures: readNameList(root.measures, sourcePath, "measures"),
    anchors: readNameList(root.anchors, sourcePath, "anchors"),
    ...(id ? { id } : {}),
  };
}

export function applyDeclaredMeasureChange(
  result: MeasureAssertionResult,
  declared: ReadonlySet<string>,
): MeasureAssertionResult {
  if (!declared.has(result.name) || result.status !== "FAIL") {
    return result;
  }
  const remaining = result.failures.filter((failure) => !isBaselineDriftFailure(failure));
  if (remaining.length > 0) {
    return {
      ...result,
      passed: false,
      status: "FAIL",
      failures: remaining,
    };
  }
  if (!result.failures.some((failure) => isBaselineDriftFailure(failure))) {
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
  const remaining = result.failures.filter((failure) => !isBaselineDriftFailure(failure));
  if (remaining.length > 0) {
    return {
      ...result,
      passed: false,
      status: "FAIL",
      failures: remaining,
    };
  }
  if (!result.failures.some((failure) => isBaselineDriftFailure(failure))) {
    return result;
  }
  return {
    ...result,
    passed: true,
    status: "EXPECTED_CHANGE",
    failures: [],
  };
}

export function isBaselineDriftFailure(failure: string): boolean {
  const text = failure.replace(/^[^:]+:\s+/, "");
  return (
    /Absolute drift /.test(text) ||
    /Percent drift /.test(text) ||
    /Baseline is 0 while sandbox /.test(text)
  );
}

function namesAddedInThisPullRequest(head: string[], base: string[]): string[] {
  const previous = new Set(base);
  return head.filter((name) => !previous.has(name));
}

function readOptionalId(value: unknown, sourcePath: string): string | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  throw new VerifyConfigError(sourcePath, `"id" must be a pull request number or other non-empty id.`);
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

async function readBaseDeclaration(
  workspaceRoot: string,
  baseSha: string,
  relativePath: string,
): Promise<{ measures: string[]; anchors: string[] } | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["show", `${baseSha}:${relativePath}`], {
      cwd: workspaceRoot,
    });
    return parseVerifyChangeDeclaration(stdout, relativePath);
  } catch {
    return undefined;
  }
}
