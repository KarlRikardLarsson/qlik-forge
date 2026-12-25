import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";
import { DirtyGitError, GitCheckError } from "../errors";
import type { GitStatusResult } from "../types";

const execFileAsync = promisify(execFile);

export type GitRunner = (
  args: string[],
  cwd: string,
) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

export const defaultGitRunner: GitRunner = async (args, cwd) => {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      timeout: 15000,
      windowsHide: true,
      env: { ...process.env, LC_ALL: "C" },
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number | string };
    return {
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? String(error),
      exitCode: typeof err.code === "number" ? err.code : 1,
    };
  }
};

export async function getGitStatus(
  targetPath: string,
  git: GitRunner = defaultGitRunner,
): Promise<GitStatusResult> {
  return getGitStatusForPaths([targetPath], git);
}

export async function assertCleanGit(
  targetPath: string,
  requireCleanGit: boolean,
  git: GitRunner = defaultGitRunner,
): Promise<GitStatusResult> {
  return assertCleanGitPaths([targetPath], requireCleanGit, git);
}

export async function getGitStatusForPaths(
  targetPaths: string[],
  git: GitRunner = defaultGitRunner,
): Promise<GitStatusResult> {
  const paths = targetPaths.filter((path) => path.trim().length > 0);
  if (paths.length === 0) {
    return { isRepo: false, clean: true, entries: [] };
  }

  const cwd = await nearestExistingDirectory(paths[0] ?? ".");
  const inside = await git(["rev-parse", "--is-inside-work-tree"], cwd);
  if (inside.exitCode !== 0 && !/not a git repository/i.test(inside.stderr)) {
    return { isRepo: false, clean: false, entries: [], error: gitErrorDetail(inside) };
  }
  if (inside.exitCode !== 0 || inside.stdout.trim() !== "true") {
    return { isRepo: false, clean: true, entries: [] };
  }

  const status = await git(["status", "--porcelain", "--", ...paths], cwd);
  if (status.exitCode !== 0) {
    return { isRepo: true, clean: false, entries: [], error: gitErrorDetail(status) };
  }

  const entries = status.stdout
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);

  return {
    isRepo: true,
    clean: entries.length === 0,
    entries,
  };
}

export async function assertCleanGitPaths(
  targetPaths: string[],
  requireCleanGit: boolean,
  git: GitRunner = defaultGitRunner,
): Promise<GitStatusResult> {
  const status = await getGitStatusForPaths(targetPaths, git);
  if (!requireCleanGit) {
    return status;
  }
  if (status.error) {
    throw new GitCheckError(targetPaths[0] ?? ".", status.error);
  }
  if (status.isRepo && !status.clean) {
    throw new DirtyGitError(targetPaths[0] ?? ".", status.entries);
  }
  return status;
}

function gitErrorDetail(result: { stderr: string; exitCode: number }): string {
  return result.stderr.trim().split(/\r?\n/)[0] || `git exited with ${result.exitCode}`;
}

async function nearestExistingDirectory(targetPath: string): Promise<string> {
  let current = targetPath;
  for (let i = 0; i < 32; i += 1) {
    try {
      const info = await stat(current);
      return info.isDirectory() ? current : dirname(current);
    } catch {
      const parent = dirname(current);
      if (parent === current) {
        return current;
      }
      current = parent;
    }
  }
  return targetPath;
}
