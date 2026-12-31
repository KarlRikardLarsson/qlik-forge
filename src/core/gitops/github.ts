import { spawn } from "node:child_process";
import { HypersmithError } from "../errors";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import { defaultGitRunner, type GitRunner } from "../unbuild/gitCheck";

const DEFAULT_TIMEOUT_MS = 30_000;

export interface GitHubCliResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Runs the GitHub CLI. `input` goes to stdin, so a secret never becomes an argument. */
export type GitHubCli = (args: string[], input?: string) => Promise<GitHubCliResult>;

export type GitHubAccessProblem =
  | "no-folder"
  | "no-cli"
  | "signed-out"
  | "no-access"
  /** A git repository that belongs elsewhere, or the wrong folder in one. */
  | "no-repository"
  | "not-published";

/** GitHub cannot be set up from here. The person can still add the secrets by hand. */
export class GitHubAccessError extends HypersmithError {
  readonly problem: GitHubAccessProblem;

  constructor(problem: GitHubAccessProblem, message: string) {
    super("GITHUB_ACCESS", message);
    this.name = "GitHubAccessError";
    this.problem = problem;
  }
}

export interface GitHubRepository {
  /** owner/name, as GitHub spells it. */
  name: string;
  defaultBranch?: string;
  /** Names of the Actions secrets. GitHub never returns their values. */
  secretNames: string[];
  /** Names of the Actions variables. */
  variableNames?: string[];
}

const runGitHubCli = (args: string[], input: string | undefined, timeout: number): Promise<GitHubCliResult> =>
  new Promise((resolve, reject) => {
    const child = spawn("gh", args, {
      env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
      windowsHide: true,
      timeout,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "ENOENT"
          ? new GitHubAccessError("no-cli", "The GitHub CLI (gh) is not installed.")
          : error,
      );
    });
    child.on("close", (code) => resolve({ stdout, stderr, exitCode: code ?? 1 }));
    // gh can exit before it reads stdin. The exit code reports that.
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
  });

export const defaultGitHubCli: GitHubCli = (args, input) => runGitHubCli(args, input, DEFAULT_TIMEOUT_MS);

/** For an upload, which can take minutes. */
export const slowGitHubCli: GitHubCli = (args, input) => runGitHubCli(args, input, 600_000);

/** owner/name for a github.com remote, including SSH host aliases such as github.com-work. */
export function parseGitHubRemote(remote: string): string | undefined {
  const match =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com(?:-[\w.-]+)?[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      remote.trim(),
    );
  return match ? `${match[1]}/${match[2]}` : undefined;
}

export async function readGitHubRepository(
  root: string,
  gh: GitHubCli = defaultGitHubCli,
  git: GitRunner = defaultGitRunner,
): Promise<GitHubRepository> {
  const prefix = await git(["rev-parse", "--show-prefix"], root);
  if (prefix.exitCode === 0 && prefix.stdout.trim()) {
    throw new GitHubAccessError(
      "no-repository",
      "The open folder is inside a repository. Open the repository's top folder, because GitHub only reads workflows there.",
    );
  }
  const remote = await git(["remote", "get-url", "origin"], root);
  if (remote.exitCode !== 0) {
    throw new GitHubAccessError("not-published", "The open folder is not connected to a repository on github.com.");
  }
  const requested = parseGitHubRemote(remote.stdout);
  if (!requested) {
    throw new GitHubAccessError(
      "no-repository",
      "The open folder belongs to a repository that is not on github.com. Open a folder that is.",
    );
  }

  const repository = asRecord(
    extractJsonPayload(await ghOutput(gh, ["api", `repos/${requested}`], requested)),
  );
  // GitHub redirects a renamed repository, so use the name it answers with.
  const name = readString(repository, ["full_name"]) ?? requested;
  const secrets = await ghOutput(
    gh,
    ["api", `repos/${name}/actions/secrets?per_page=100`],
    name,
  );
  const variables = await ghOutput(
    gh,
    ["api", `repos/${name}/actions/variables?per_page=100`],
    name,
  );
  return {
    name,
    defaultBranch: readString(repository, ["default_branch"]),
    secretNames: asArray(asRecord(extractJsonPayload(secrets))?.secrets).flatMap(
      (secret) => readString(asRecord(secret), ["name"]) ?? [],
    ),
    variableNames: asArray(asRecord(extractJsonPayload(variables))?.variables).flatMap(
      (variable) => readString(asRecord(variable), ["name"]) ?? [],
    ),
  };
}

export async function setGitHubSecret(
  gh: GitHubCli,
  repository: string,
  name: string,
  value: string,
): Promise<void> {
  const result = await gh(["secret", "set", name, "--repo", repository], value);
  if (result.exitCode !== 0) {
    throw new HypersmithError(
      "GITHUB_SECRET_FAILED",
      `GitHub did not save ${name}: ${firstLine(result.stderr) || `gh exited with ${result.exitCode}`}`,
    );
  }
}

/** Names of secrets and variables on the repository. Never reads secret values. */
export async function listGitHubCredentialNames(
  gh: GitHubCli,
  repository: string,
): Promise<{ secretNames: string[]; variableNames: string[] }> {
  const secrets = await ghOutput(gh, ["api", `repos/${repository}/actions/secrets?per_page=100`], repository);
  const variables = await ghOutput(gh, ["api", `repos/${repository}/actions/variables?per_page=100`], repository);
  return {
    secretNames: asArray(asRecord(extractJsonPayload(secrets))?.secrets).flatMap(
      (secret) => readString(asRecord(secret), ["name"]) ?? [],
    ),
    variableNames: asArray(asRecord(extractJsonPayload(variables))?.variables).flatMap(
      (variable) => readString(asRecord(variable), ["name"]) ?? [],
    ),
  };
}

/** Undefined when the repository does not have the variable. */
export async function readGitHubVariable(
  gh: GitHubCli,
  repository: string,
  name: string,
): Promise<string | undefined> {
  const result = await gh(["api", `repos/${repository}/actions/variables/${name}`]);
  return result.exitCode === 0
    ? readString(asRecord(extractJsonPayload(result.stdout)), ["value"])
    : undefined;
}

/** Whether GitHub saved it. Variables are readable, so never pass a secret. */
export async function setGitHubVariable(
  gh: GitHubCli,
  repository: string,
  name: string,
  value: string,
): Promise<boolean> {
  const result = await gh(["variable", "set", name, "--repo", repository, "--body", value]).catch(() => undefined);
  return result?.exitCode === 0;
}

export async function ghOutput(gh: GitHubCli, args: string[], repository: string): Promise<string> {
  const result = await gh(args);
  if (result.exitCode === 0) {
    return result.stdout;
  }
  // gh exits with 4 when it needs a sign-in.
  if (result.exitCode === 4 || /gh auth login|HTTP 401/i.test(result.stderr)) {
    throw new GitHubAccessError("signed-out", "The GitHub CLI is not signed in.");
  }
  if (/HTTP 40[34]/.test(result.stderr)) {
    throw new GitHubAccessError(
      "no-access",
      `The account that is signed in to the GitHub CLI cannot manage secrets in ${repository}.`,
    );
  }
  throw new HypersmithError(
    "GITHUB_FAILED",
    `Could not read ${repository} from GitHub: ${firstLine(result.stderr) || `gh exited with ${result.exitCode}`}`,
  );
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] ?? "";
}
