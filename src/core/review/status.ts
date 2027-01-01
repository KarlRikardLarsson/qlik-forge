import { defaultGitRunner, type GitRunner } from "../unbuild/gitCheck";
import { parseGitHubRemote } from "../gitops/github";

export type ChangeStatus = "Draft" | "In review" | "Published" | "Failed";

export interface ReviewRecord {
  status: ChangeStatus;
  url?: string;
  detail?: string;
}

/** owner/name when origin is a github.com repository. */
export async function readGitHubRepoName(
  root: string,
  git: GitRunner = defaultGitRunner,
): Promise<string | undefined> {
  const remote = await git(["remote", "get-url", "origin"], root);
  return remote.exitCode === 0 ? parseGitHubRemote(remote.stdout) : undefined;
}

/** True when the app source or its load script has changes that are not saved yet. */
export async function appHasLocalChanges(
  root: string,
  paths: string[],
  git: GitRunner = defaultGitRunner,
): Promise<boolean> {
  const wanted = paths.filter((path) => path.trim().length > 0);
  if (wanted.length === 0) {
    return false;
  }
  const status = await git(["status", "--porcelain", "--", ...wanted], root);
  return status.exitCode === 0 && status.stdout.trim().length > 0;
}

export function statusLabel(record: ReviewRecord): string {
  return record.status;
}

/** The open review for this branch, if GitHub has one. */
export async function readOpenReviewUrl(
  repo: string,
  branch: string,
  api: (method: string, path: string) => Promise<{ status: number; json: unknown }>,
): Promise<string | undefined> {
  const owner = repo.split("/")[0] ?? "";
  const listed = await api("GET", `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  const pull = Array.isArray(listed.json) ? listed.json[0] : undefined;
  return pull && typeof pull === "object" && "html_url" in pull && typeof pull.html_url === "string"
    ? pull.html_url
    : undefined;
}

/** Failed when the latest finished publish on the default line did not succeed. */
export async function readPublishFailure(
  repo: string,
  api: (method: string, path: string) => Promise<{ status: number; json: unknown }>,
): Promise<string | undefined> {
  const listed = await api("GET", `/repos/${repo}/actions/runs?branch=main&per_page=1`);
  const runs =
    listed.json && typeof listed.json === "object" && "workflow_runs" in listed.json && Array.isArray(listed.json.workflow_runs)
      ? listed.json.workflow_runs
      : [];
  const latest = runs[0];
  if (!latest || typeof latest !== "object") {
    return undefined;
  }
  const conclusion = "conclusion" in latest ? latest.conclusion : undefined;
  const status = "status" in latest ? latest.status : undefined;
  if (status === "completed" && conclusion && conclusion !== "success") {
    return "Publishing failed. Open GitHub to see why, then try again.";
  }
  return undefined;
}
