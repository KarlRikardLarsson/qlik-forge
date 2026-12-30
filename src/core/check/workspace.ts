import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HypersmithError } from "../errors";
import { discoverDownloadedApps } from "../layout/manifest";
import { defaultGitRunner, type GitRunner } from "../unbuild/gitCheck";
import { checkApp, type Finding } from "./app";

export interface CheckOptions {
  /** App id or name. Every downloaded app when empty. */
  app?: string;
  /** Report only findings that this git commit does not have. */
  since?: string;
  git?: GitRunner;
}

export interface CheckResult {
  apps: number;
  findings: Finding[];
}

export async function checkWorkspace(root: string, options: CheckOptions = {}): Promise<CheckResult> {
  const current = await checkTree(root, options.app);
  if (options.app && current.apps === 0) {
    throw new HypersmithError("APP_NOT_FOUND", `No downloaded app has the id or name ${options.app}.`);
  }
  if (!options.since || current.findings.length === 0) {
    return current;
  }
  const before = await findingsAt(root, options.since, options.git ?? defaultGitRunner);
  const known = new Map<string, number>();
  for (const finding of before) {
    known.set(keyOf(finding), (known.get(keyOf(finding)) ?? 0) + 1);
  }
  const findings = current.findings.filter((finding) => {
    const left = known.get(keyOf(finding)) ?? 0;
    known.set(keyOf(finding), left - 1);
    return left <= 0;
  });
  return { ...current, findings };
}

async function checkTree(root: string, app?: string): Promise<CheckResult> {
  const apps = (await discoverDownloadedApps(root)).filter(
    (entry) => !app || entry.appId === app || entry.appName === app,
  );
  const findings: Finding[] = [];
  for (const entry of apps) {
    findings.push(...(await checkApp(root, entry)));
  }
  return { apps: apps.length, findings };
}

/** Checks a temporary checkout of the commit, so the working tree is left alone. */
async function findingsAt(root: string, commit: string, git: GitRunner): Promise<Finding[]> {
  const run = async (...args: string[]): Promise<string> => {
    const result = await git(args, root);
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim() || `exit ${result.exitCode}`;
      throw new HypersmithError("GIT_FAILED", `Could not check ${commit}: ${detail}`);
    }
    return result.stdout.trim();
  };
  const prefix = await run("rev-parse", "--show-prefix");
  const sha = await run("rev-parse", "--verify", "--end-of-options", `${commit}^{commit}`);
  const directory = await mkdtemp(join(tmpdir(), "hypersmith-check-"));
  const checkout = join(directory, "tree");
  try {
    await run("worktree", "add", "--detach", checkout, sha);
    return (await checkTree(join(checkout, prefix))).findings;
  } finally {
    await git(["worktree", "remove", "--force", checkout], root);
    await rm(directory, { recursive: true, force: true });
  }
}

/** Leaves out the line, which moves when other lines change. */
function keyOf(finding: Finding): string {
  return JSON.stringify([finding.rule, finding.file, finding.message]);
}

/** GitHub shows these lines as annotations on the changed files. */
export function toGitHubAnnotation(finding: Finding): string {
  const level = finding.severity === "info" ? "notice" : finding.severity;
  const data = (text: string): string =>
    text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const property = (text: string): string => data(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
  return `::${level} file=${property(finding.file)},line=${finding.line},title=${finding.rule}::${data(finding.message)}`;
}
