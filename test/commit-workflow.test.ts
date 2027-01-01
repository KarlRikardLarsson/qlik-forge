import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deliverDeployWorkflow,
  WORKFLOW_SCOPE_MESSAGE,
  WorkflowScopeError,
} from "../src/core/gitops/commitWorkflow";
import type { GitHubCli } from "../src/core/gitops/github";
import { GITHUB_DEPLOY_WORKFLOW_PATH } from "../src/core/gitops/workflow";
import { writeGitHubDeployWorkflow } from "../src/core/gitops/write";

const repository = { name: "acme/reports", defaultBranch: "main", secretNames: [] };
let root: string;
let remote: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function fakeGh(options: { scopes?: string; pulls?: string[] } = {}): { gh: GitHubCli; calls: string[][] } {
  const calls: string[][] = [];
  let scopes = options.scopes ?? "'repo', 'workflow'";
  const gh: GitHubCli = async (args) => {
    calls.push(args);
    if (args[0] === "auth" && args[1] === "status") {
      return { stdout: "", stderr: `Token scopes: ${scopes}`, exitCode: 0 };
    }
    if (args[0] === "auth" && args[1] === "setup-git") {
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    if (args[0] === "run") {
      return {
        stdout: JSON.stringify([{ url: "https://github.com/acme/reports/actions/runs/9" }]),
        stderr: "",
        exitCode: 0,
      };
    }
    if (args[0] === "pr" && args[1] === "create") {
      options.pulls?.push(args.join(" "));
      return { stdout: "https://github.com/acme/reports/pull/4\n", stderr: "", exitCode: 0 };
    }
    if (args[0] === "api" && args[1] === "user") {
      return { stdout: JSON.stringify({ login: "acme", id: 7 }), stderr: "", exitCode: 0 };
    }
    return { stdout: "", stderr: "", exitCode: 0 };
  };
  return {
    calls,
    gh: Object.assign(gh, {
      allowWorkflow() {
        scopes = "'repo', 'workflow'";
      },
    }),
  };
}

async function pointAtRemote(): Promise<void> {
  git(root, "remote", "add", "origin", "https://github.com/acme/reports.git");
  git(root, "remote", "set-url", "--push", "origin", remote);
}

beforeEach(async () => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  const folder = await mkdtemp(join(tmpdir(), "hypersmith-workflow-"));
  root = join(folder, "apps");
  remote = join(folder, "remote.git");
  await mkdir(root);
  execFileSync("git", ["init", "--bare", "-q", remote]);
  git(root, "init", "-q");
  git(root, "config", "user.name", "acme");
  git(root, "config", "user.email", "acme@example.com");
  await pointAtRemote();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(join(root, ".."), { recursive: true, force: true });
});

describe("putting the deploy workflow on GitHub", () => {
  it("includes the workflow in the first push of a repository with no commits", async () => {
    await writeGitHubDeployWorkflow(root, "oauth", "1.2.3");
    const { gh } = fakeGh();
    const delivered = await deliverDeployWorkflow(root, [GITHUB_DEPLOY_WORKFLOW_PATH], repository, gh);
    expect(delivered).toMatchObject({
      outcome: "pushed",
      summary: "Workflow pushed to main.",
      url: "https://github.com/acme/reports/actions/runs/9",
    });
    expect(git(remote, "ls-tree", "-r", "--name-only", "main")).toContain(GITHUB_DEPLOY_WORKFLOW_PATH);
    expect(git(root, "log", "-1", "--format=%s")).toBe("Add the Qlik deploy workflow");
  });

  it("commits and pushes the workflow when the repository already has commits", async () => {
    await writeFile(join(root, "README.md"), "apps\n");
    git(root, "add", "README.md");
    git(root, "commit", "-qm", "Start");
    git(root, "branch", "-M", "main");
    git(root, "push", "-q", "origin", "HEAD:main");
    await writeGitHubDeployWorkflow(root, "oauth", "1.2.3");
    const { gh } = fakeGh();
    const delivered = await deliverDeployWorkflow(root, [GITHUB_DEPLOY_WORKFLOW_PATH], repository, gh);
    expect(delivered.outcome).toBe("pushed");
    expect(git(remote, "ls-tree", "-r", "--name-only", "main").split("\n")).toEqual([
      ".github/workflows/qlik-deploy.yml",
      "README.md",
    ]);
  });

  it("opens a pull request when main rejects the push", async () => {
    await writeFile(join(root, "README.md"), "apps\n");
    git(root, "add", "README.md");
    git(root, "commit", "-qm", "Start");
    git(root, "branch", "-M", "main");
    git(root, "push", "-q", "origin", "HEAD:main");
    await writeFile(
      join(remote, "hooks", "pre-receive"),
      "#!/bin/sh\nwhile read old new ref; do\n  case \"$ref\" in refs/heads/main) echo protected >&2; exit 1 ;; esac\ndone\n",
      { mode: 0o755 },
    );
    await writeGitHubDeployWorkflow(root, "oauth", "1.2.3");
    const pulls: string[] = [];
    const { gh } = fakeGh({ pulls });
    const delivered = await deliverDeployWorkflow(root, [GITHUB_DEPLOY_WORKFLOW_PATH], repository, gh);
    expect(delivered).toMatchObject({
      outcome: "pull-request",
      summary: "Opened PR #4.",
      url: "https://github.com/acme/reports/pull/4",
    });
    expect(git(remote, "ls-tree", "-r", "--name-only", "hypersmith/deploy-workflow")).toContain(
      GITHUB_DEPLOY_WORKFLOW_PATH,
    );
    expect(git(remote, "ls-tree", "-r", "--name-only", "main")).not.toContain(GITHUB_DEPLOY_WORKFLOW_PATH);
    expect(pulls).toHaveLength(1);
    expect(git(root, "branch", "--show-current")).toBe("main");
  });

  it("asks GitHub for the workflow permission, then pushes", async () => {
    await writeGitHubDeployWorkflow(root, "oauth", "1.2.3");
    const fake = fakeGh({ scopes: "'repo', 'read:org'" });
    let granted = 0;
    const delivered = await deliverDeployWorkflow(root, [GITHUB_DEPLOY_WORKFLOW_PATH], repository, fake.gh, undefined, {
      grantWorkflowScope: async () => {
        granted += 1;
        (fake.gh as GitHubCli & { allowWorkflow(): void }).allowWorkflow();
      },
    });
    expect(granted).toBe(1);
    expect(fake.calls.some((call) => call[0] === "auth" && call[1] === "status")).toBe(true);
    expect(fake.calls.some((call) => call.join(" ") === "auth setup-git")).toBe(true);
    expect(delivered.summary).toBe("Workflow pushed to main.");
    expect(git(remote, "ls-tree", "-r", "--name-only", "main")).toContain(GITHUB_DEPLOY_WORKFLOW_PATH);
  });

  it("reports a workflow-scope rejection without the git output", async () => {
    await writeFile(
      join(remote, "hooks", "pre-receive"),
      "#!/bin/sh\necho \"refusing to allow an OAuth App to create or update workflow .github/workflows/qlik-deploy.yml without \\`workflow\\` scope\" >&2\nexit 1\n",
      { mode: 0o755 },
    );
    await writeGitHubDeployWorkflow(root, "oauth", "1.2.3");
    const { gh } = fakeGh();
    await expect(deliverDeployWorkflow(root, [GITHUB_DEPLOY_WORKFLOW_PATH], repository, gh)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof WorkflowScopeError &&
        error.message === WORKFLOW_SCOPE_MESSAGE &&
        !error.message.includes("refusing to allow"),
    );
  });
});
