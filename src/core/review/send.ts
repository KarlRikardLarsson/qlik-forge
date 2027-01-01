import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { HypersmithError } from "../errors";
import { apiMessage, type GitHubApi } from "../gitops/githubApi";
import { defaultGitRunner, type GitRunner } from "../unbuild/gitCheck";
import { describeReviewChanges } from "./describe";
import { readGitHubRepoName } from "./status";

const execFileAsync = promisify(execFile);

export interface SendReviewResult {
  url: string;
  title: string;
  branch: string;
}

export interface SendReviewOptions {
  root: string;
  token: string;
  api: GitHubApi;
  git?: GitRunner;
  push?: (root: string, branch: string, token: string) => Promise<void>;
}

/** Saves the changed files on a review branch and opens a review request. */
export async function sendForReview(options: SendReviewOptions): Promise<SendReviewResult> {
  const git = options.git ?? defaultGitRunner;
  const repo = await readGitHubRepoName(options.root, git);
  if (!repo) {
    throw new HypersmithError("GITHUB_NOT_CONNECTED", "Connect GitHub before you send changes for review.");
  }
  const changed = await changedFiles(options.root, git);
  if (changed.length === 0) {
    throw new HypersmithError("NOTHING_TO_SEND", "There are no changes to send for review.");
  }

  await ensureIdentity(options.root, git, options.api);
  const current = (await git(["branch", "--show-current"], options.root)).stdout.trim();
  const branch = current.startsWith("review/") ? current : `review/${stamp()}`;
  if (branch !== current) {
    await runGit(git, options.root, ["checkout", "-b", branch]);
  }
  await runGit(git, options.root, ["add", "--", ...changed]);
  const summary = await describeReviewChanges(options.root, changed);
  const staged = (await git(["diff", "--cached", "--name-only"], options.root)).stdout.trim();
  if (staged) {
    await runGit(git, options.root, ["commit", "--message", summary.title, "--", ...changed]);
  }
  await (options.push ?? pushWithToken)(options.root, branch, options.token);

  const owner = repo.split("/")[0] ?? "";
  const existing = await options.api("GET", `/repos/${repo}/pulls?head=${owner}:${branch}&state=open`);
  const open = Array.isArray(existing.json) ? existing.json[0] : undefined;
  if (open && typeof open === "object" && "html_url" in open && typeof open.html_url === "string") {
    return { url: open.html_url, title: summary.title, branch };
  }
  const created = await options.api("POST", `/repos/${repo}/pulls`, {
    title: summary.title,
    head: branch,
    base: "main",
    body: summary.body,
  });
  if (created.status >= 300 || !created.json || typeof created.json !== "object" || !("html_url" in created.json)) {
    throw new HypersmithError("REVIEW_FAILED", apiMessage(created.json, "GitHub did not open the review."));
  }
  return { url: String(created.json.html_url), title: summary.title, branch };
}

export async function approveAndPublish(options: {
  root: string;
  api: GitHubApi;
  git?: GitRunner;
}): Promise<{ url: string }> {
  const git = options.git ?? defaultGitRunner;
  const repo = await readGitHubRepoName(options.root, git);
  if (!repo) {
    throw new HypersmithError("GITHUB_NOT_CONNECTED", "Connect GitHub before you approve and publish.");
  }
  const branch = (await git(["branch", "--show-current"], options.root)).stdout.trim();
  const owner = repo.split("/")[0] ?? "";
  const listed = await options.api(
    "GET",
    `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
  );
  const pull = Array.isArray(listed.json) ? listed.json[0] : undefined;
  const number = pull && typeof pull === "object" && "number" in pull ? Number(pull.number) : NaN;
  const url = pull && typeof pull === "object" && "html_url" in pull ? String(pull.html_url) : "";
  if (!Number.isFinite(number)) {
    throw new HypersmithError("NO_REVIEW", "There is no review waiting to be published.");
  }
  const merged = await options.api("PUT", `/repos/${repo}/pulls/${number}/merge`, { merge_method: "merge" });
  if (merged.status >= 300) {
    throw new HypersmithError("PUBLISH_FAILED", apiMessage(merged.json, "GitHub did not publish this review."));
  }
  return { url };
}

async function changedFiles(root: string, git: GitRunner): Promise<string[]> {
  const status = await git(["status", "--porcelain"], root);
  if (status.exitCode !== 0) {
    throw new HypersmithError("GIT_FAILED", "This folder is not ready to send changes.");
  }
  return status.stdout
    .split(/\r?\n/)
    .map((line) => line.slice(3).trim())
    .filter((file) => file && !file.startsWith(".hypersmith/review.json"));
}

async function ensureIdentity(root: string, git: GitRunner, api: GitHubApi): Promise<void> {
  const name = (await git(["config", "user.name"], root)).stdout.trim();
  const email = (await git(["config", "user.email"], root)).stdout.trim();
  if (name && email) {
    return;
  }
  const user = await api("GET", "/user");
  const login =
    user.json && typeof user.json === "object" && "login" in user.json && typeof user.json.login === "string"
      ? user.json.login
      : "hypersmith";
  if (!name) {
    await runGit(git, root, ["config", "user.name", login]);
  }
  if (!email) {
    await runGit(git, root, ["config", "user.email", `${login}@users.noreply.github.com`]);
  }
}

async function runGit(git: GitRunner, root: string, args: string[]): Promise<void> {
  const result = await git(args, root);
  if (result.exitCode !== 0) {
    throw new HypersmithError("GIT_FAILED", (result.stderr || result.stdout).trim().split(/\r?\n/)[0] || "Git could not save the changes.");
  }
}

async function pushWithToken(root: string, branch: string, token: string): Promise<void> {
  try {
    await execFileAsync("git", ["push", "-u", "origin", `HEAD:${branch}`], {
      cwd: root,
      timeout: 60_000,
      windowsHide: true,
      env: {
        ...process.env,
        LC_ALL: "C",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.extraHeader",
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: bearer ${token}`,
      },
    });
  } catch (error) {
    const err = error as { stderr?: string };
    throw new HypersmithError("PUSH_FAILED", (err.stderr ?? "Could not send the changes to GitHub.").trim().split(/\r?\n/)[0] ?? "Could not send the changes to GitHub.");
  }
}

function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "").replace("T", "-");
}
