import { HypersmithError } from "../errors";
import { defaultGitRunner, type GitRunner } from "../unbuild/gitCheck";
import { ghOutput, type GitHubCli, type GitHubRepository } from "./github";
import { GITHUB_DEPLOY_WORKFLOW_PATH } from "./workflow";

const BRANCH = "hypersmith/deploy-workflow";
const MESSAGE = "Add the Qlik deploy workflow";

export const WORKFLOW_SCOPE_MESSAGE =
  "GitHub needs permission to update the deploy workflow. Allow it in the browser, then Hypersmith can push the file.";

export class WorkflowScopeError extends HypersmithError {
  constructor() {
    super("WORKFLOW_SCOPE", WORKFLOW_SCOPE_MESSAGE);
    this.name = "WorkflowScopeError";
  }
}

export interface DeliveredWorkflow {
  outcome: "pushed" | "pull-request";
  url: string;
  summary: string;
}

export interface DeliverWorkflowOptions {
  grantWorkflowScope?: () => Promise<void>;
}

export async function deliverDeployWorkflow(
  root: string,
  paths: string[],
  repository: GitHubRepository,
  gh: GitHubCli,
  git: GitRunner = defaultGitRunner,
  options: DeliverWorkflowOptions = {},
): Promise<DeliveredWorkflow> {
  const run = async (args: string[]): Promise<string> => {
    const result = await git(args, root);
    if (result.exitCode !== 0) {
      throw pushFailure(result.stderr || result.stdout);
    }
    return result.stdout.trim();
  };

  await ensureWorkflowScope(gh, options.grantWorkflowScope);

  const hadCommits = (await git(["rev-parse", "--verify", "HEAD"], root)).exitCode === 0;
  if (!hadCommits) {
    await run(["symbolic-ref", "HEAD", "refs/heads/main"]);
  }
  await ensureIdentity(root, git, gh);

  const changed = (await git(["status", "--porcelain", "--", ...paths], root)).stdout.trim();
  if (changed) {
    await run(["add", "--", ...paths]);
    await run(["commit", "--message", MESSAGE, "--", ...paths]);
  }

  const branch = (await git(["branch", "--show-current"], root)).stdout.trim() || "main";
  if (branch === "main") {
    const pushed = await git(["push", "origin", "HEAD:main"], root);
    if (pushed.exitCode === 0) {
      return {
        outcome: "pushed",
        url: await actionsUrl(repository.name, gh),
        summary: "Workflow pushed to main.",
      };
    }
    throwIfWorkflowScope(pushed.stderr || pushed.stdout);
  }

  await run(["checkout", "-B", BRANCH]);
  const branchPush = await git(["push", "-u", "origin", BRANCH], root);
  if (branchPush.exitCode !== 0) {
    throw pushFailure(branchPush.stderr || branchPush.stdout);
  }
  const url = await openPullRequest(repository.name, gh);
  if (branch !== BRANCH) {
    await git(["checkout", branch], root);
  }
  const number = /\/pull\/(\d+)/.exec(url)?.[1];
  return {
    outcome: "pull-request",
    url,
    summary: number ? `Opened PR #${number}.` : "Opened a pull request.",
  };
}

export async function ensureWorkflowScope(
  gh: GitHubCli,
  grantWorkflowScope?: () => Promise<void>,
): Promise<void> {
  if (await hasWorkflowScope(gh)) {
    return;
  }
  if (!grantWorkflowScope) {
    throw new WorkflowScopeError();
  }
  await grantWorkflowScope();
  await gh(["auth", "setup-git"]);
  if (!(await hasWorkflowScope(gh))) {
    throw new WorkflowScopeError();
  }
}

export async function hasWorkflowScope(gh: GitHubCli): Promise<boolean> {
  const status = await gh(["auth", "status"]);
  const text = `${status.stdout}\n${status.stderr}`;
  const scopes = /Token scopes:\s*(.+)/i.exec(text)?.[1];
  if (!scopes) {
    return status.exitCode === 0;
  }
  return /(?:^|[,\s'])workflow(?:$|[,\s'])/.test(scopes);
}

export function isWorkflowScopeRejection(text: string): boolean {
  return /without [`']?workflow[`']? scope/i.test(text) || /refusing to allow an OAuth App to create or update workflow/i.test(text);
}

function throwIfWorkflowScope(text: string): void {
  if (isWorkflowScopeRejection(text)) {
    throw new WorkflowScopeError();
  }
}

function pushFailure(text: string): HypersmithError {
  if (isWorkflowScopeRejection(text)) {
    return new WorkflowScopeError();
  }
  return new HypersmithError("WORKFLOW_PUSH_FAILED", "GitHub did not accept the deploy workflow.");
}

async function ensureIdentity(root: string, git: GitRunner, gh: GitHubCli): Promise<void> {
  if ((await git(["config", "user.email"], root)).exitCode === 0) {
    return;
  }
  const user = JSON.parse(await ghOutput(gh, ["api", "user"], "your account")) as { login?: string; id?: number };
  const login = user.login || "hypersmith";
  await git(["config", "user.name", login], root);
  await git(["config", "user.email", `${user.id ?? 0}+${login}@users.noreply.github.com`], root);
}

async function actionsUrl(repository: string, gh: GitHubCli): Promise<string> {
  const listed = await gh([
    "run",
    "list",
    "--repo",
    repository,
    "--workflow",
    GITHUB_DEPLOY_WORKFLOW_PATH.split("/").at(-1)!,
    "--limit",
    "1",
    "--json",
    "url",
  ]);
  if (listed.exitCode === 0) {
    try {
      const runs = JSON.parse(listed.stdout) as Array<{ url?: string }>;
      if (runs[0]?.url) {
        return runs[0].url;
      }
    } catch {
      // The workflow page is enough when GitHub has not started a run yet.
    }
  }
  return `https://github.com/${repository}/actions/workflows/qlik-deploy.yml`;
}

async function openPullRequest(repository: string, gh: GitHubCli): Promise<string> {
  const created = await gh([
    "pr",
    "create",
    "--repo",
    repository,
    "--base",
    "main",
    "--head",
    BRANCH,
    "--title",
    "Deploy Qlik apps from GitHub",
    "--body",
    "Adds the deploy workflow.",
  ]);
  if (created.exitCode === 0) {
    const url = created.stdout
      .trim()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1);
    if (url) {
      return url;
    }
  }
  const viewed = await gh(["pr", "view", BRANCH, "--repo", repository, "--json", "url", "--jq", ".url"]);
  if (viewed.exitCode === 0 && viewed.stdout.trim()) {
    return viewed.stdout.trim();
  }
  throw new HypersmithError("WORKFLOW_PUSH_FAILED", "GitHub did not open a pull request for the workflow.");
}
