import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { HypersmithError } from "../errors";
import { asRecord, extractJsonPayload, readString } from "../parsers/json";
import { defaultGitRunner, type GitRunner } from "../unbuild/gitCheck";
import { ghOutput, slowGitHubCli, type GitHubCli } from "./github";

export interface PublishPlan {
  /** owner/name, for the person to change. */
  suggestedName: string;
  /** The files that the first commit would hold. Undefined when there are commits, because then only those are published. */
  files?: string[];
  isRepository: boolean;
  user: { login: string; id: string };
}

/** Changes nothing. Fails with a GitHubAccessError when the GitHub CLI cannot be used. */
export async function planPublish(
  root: string,
  gh: GitHubCli = slowGitHubCli,
  git: GitRunner = defaultGitRunner,
): Promise<PublishPlan> {
  const answer = asRecord(extractJsonPayload(await ghOutput(gh, ["api", "user"], "your account")));
  const login = readString(answer, ["login"]) ?? "";
  const id = String(answer?.id ?? "");
  const isRepository = (await git(["rev-parse", "--git-dir"], root)).exitCode === 0;
  const hasCommits = isRepository && (await git(["rev-parse", "--verify", "HEAD"], root)).exitCode === 0;
  // GitHub replaces other characters itself, and then the name is not the one that was confirmed.
  const name = basename(root).replace(/[^\w.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "") || "qlik-apps";
  return {
    suggestedName: `${login}/${name}`,
    files: hasCommits ? undefined : await listFiles(root, git),
    isRepository,
    user: { login, id },
  };
}

/** What git would add, without making the folder a repository before the person agrees. */
async function listFiles(root: string, git: GitRunner): Promise<string[]> {
  const scratch = await mkdtemp(join(tmpdir(), "hypersmith-publish-"));
  try {
    const at = [`--git-dir=${scratch}`, `--work-tree=${root}`];
    const steps = [["init", "--quiet", "--bare", scratch], [...at, "ls-files", "--others", "--exclude-standard", "-z"]];
    let output = "";
    for (const args of steps) {
      const { exitCode, stdout, stderr } = await git(args, root);
      if (exitCode !== 0) {
        throw new HypersmithError("PUBLISH_FAILED", `git could not list the folder's files: ${stderr.trim()}`);
      }
      output = stdout;
    }
    return output.split("\0").filter(Boolean).sort();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Whether GitHub accepts the name as owner/name. */
export function isRepositoryName(name: string): boolean {
  return /^[a-z\d][a-z\d-]*\/[\w.-]+$/i.test(name) && !/\/\.{1,2}$/.test(name);
}

/** Creates a private repository and pushes the current branch. With commits, files that are not committed stay here. */
export async function publishFolder(
  root: string,
  name: string,
  plan: PublishPlan,
  gh: GitHubCli = slowGitHubCli,
  git: GitRunner = defaultGitRunner,
): Promise<void> {
  const run = async (args: string[]): Promise<void> => {
    const { exitCode, stderr, stdout } = await git(args, root);
    if (exitCode !== 0) {
      throw new HypersmithError("PUBLISH_FAILED", `git could not prepare the folder: ${(stderr || stdout).trim()}`);
    }
  };
  if (!plan.isRepository) {
    await run(["init"]);
  }
  if (plan.files) {
    // The deploy workflow runs on main.
    await run(["symbolic-ref", "HEAD", "refs/heads/main"]);
    await run(["add", "--all"]);
    const hasIdentity = (await git(["config", "user.email"], root)).exitCode === 0;
    const { login, id } = plan.user;
    const identity = hasIdentity
      ? []
      : ["-c", `user.name=${login}`, "-c", `user.email=${id}+${login}@users.noreply.github.com`];
    await run([...identity, "commit", "--allow-empty", "--message", "Start the repository"]);
  }
  const result = await gh(["repo", "create", name, "--private", "--source", root, "--remote", "origin", "--push"]);
  if (result.exitCode !== 0) {
    throw new HypersmithError(
      "PUBLISH_FAILED",
      `GitHub did not publish the folder: ${result.stderr.trim() || `gh exited with ${result.exitCode}`}`,
    );
  }
}
