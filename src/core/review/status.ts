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
  if (record.status === "In review" && record.url) {
    return `In review`;
  }
  return record.status;
}
