import { HypersmithError } from "../errors";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";
import { defaultGitHubCli, type GitHubCli, type GitHubRepository } from "./github";
import { GITHUB_DEPLOY_WORKFLOW_PATH } from "./workflow";

const BRANCH_PREFIX = "hypersmith/deploy-workflow";
const LEGACY_BRANCH_PREFIX = "qlik-forge/deploy-workflow";
const TITLE = "Deploy Qlik apps from GitHub";

export interface WorkflowPullRequest {
  /** "current" when the default branch already has this workflow. */
  status: "opened" | "updated" | "current";
  url?: string;
}

export interface WorkflowPullRequestFile {
  path: string;
  content: string;
}

export interface WorkflowPullRequestOptions {
  /** Extra repository files (such as hypersmith.verify.json) to include in the same setup PR. */
  extraFiles?: WorkflowPullRequestFile[];
}

/**
 * Puts the workflow (and any optional extra files) on a branch of its own and opens a pull request.
 * It works through the GitHub API and not git, so the person's folder, branch, and staged changes stay as they are.
 */
export async function openWorkflowPullRequest(
  repository: GitHubRepository,
  yaml: string,
  gh: GitHubCli = defaultGitHubCli,
  options: WorkflowPullRequestOptions = {},
): Promise<WorkflowPullRequest> {
  const extraFiles = options.extraFiles ?? [];
  const files: WorkflowPullRequestFile[] = [
    { path: GITHUB_DEPLOY_WORKFLOW_PATH, content: yaml },
    ...extraFiles,
  ];
  const api = `repos/${repository.name}`;
  const base = repository.defaultBranch ?? "main";
  const baseSha = await branchSha(gh, api, base);
  if (await allFilesMatch(gh, api, baseSha, files)) {
    return { status: "current" };
  }

  const open = asArray(await request(gh, "GET", `${api}/pulls?state=open&per_page=100`))
    .map(asRecord)
    .find((pull) => {
      const head = asRecord(pull?.head);
      const ref = readString(head, ["ref"]) ?? "";
      return (
        (ref.startsWith(BRANCH_PREFIX) || ref.startsWith(LEGACY_BRANCH_PREFIX)) &&
        readString(asRecord(head?.repo), ["full_name"]) === repository.name
      );
    });
  if (open) {
    const head = asRecord(open.head);
    const branch = required(head, "ref");
    const sha = required(head, "sha");
    if (!(await allFilesMatch(gh, api, sha, files))) {
      const commit = await createCommit(gh, api, sha, files);
      await request(gh, "PATCH", `${api}/git/refs/heads/${branch}`, { sha: commit });
    }
    return { status: "updated", url: required(open, "html_url") };
  }

  // The branch comes last, so a refused commit leaves nothing behind.
  const commit = await createCommit(gh, api, baseSha, files);
  const branch = `${BRANCH_PREFIX}-${commit.slice(0, 7)}`;
  await request(gh, "POST", `${api}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit });
  try {
    const pull = await request(gh, "POST", `${api}/pulls`, {
      title: TITLE,
      head: branch,
      base,
      body: pullRequestBody(extraFiles),
    });
    return { status: "opened", url: required(asRecord(pull), "html_url") };
  } catch (error) {
    await request(gh, "DELETE", `${api}/git/refs/heads/${branch}`).catch(() => undefined);
    throw error;
  }
}

function pullRequestBody(extraFiles: WorkflowPullRequestFile[]): string {
  const changedFiles =
    extraFiles.length > 0
      ? `It changes \`${GITHUB_DEPLOY_WORKFLOW_PATH}\` and ${extraFiles.map((file) => `\`${file.path}\``).join(", ")}.`
      : `It only changes \`${GITHUB_DEPLOY_WORKFLOW_PATH}\`.`;
  const verifyLine =
    extraFiles.length > 0
      ? "\n- Every pull request to `main` also runs sandbox data verification using the generated verification config.\n"
      : "\n";
  return `Adds the workflow that deploys Qlik apps from this repository to Qlik Cloud. ${changedFiles}

**Merging this deploys nothing by itself.** After it is merged:

- Every pull request to \`main\` is checked for broken references and other problems in the apps.${verifyLine}- Every push to \`main\`, including a merge, sends the measures, dimensions, sheets, and other objects that changed under \`apps/\` to the app in Qlik Cloud.
- Load scripts are sent unless \`deployScript\` is \`false\` for the app or in the defaults of \`.hypersmith/manifest.json\`.
- Apps are published only when \`autoPublish\` is \`true\` there.
- Apps are not reloaded.

The workflow signs in with the \`QLIK_\` variables and secrets of this repository.

Created by [Hypersmith](https://github.com/KarlRikardLarsson/qlik-forge).
`;
}

async function branchSha(gh: GitHubCli, api: string, branch: string): Promise<string> {
  const ref = asRecord(await request(gh, "GET", `${api}/git/ref/heads/${branch}`));
  return required(asRecord(ref?.object), "sha");
}

async function allFilesMatch(
  gh: GitHubCli,
  api: string,
  ref: string,
  files: WorkflowPullRequestFile[],
): Promise<boolean> {
  for (const file of files) {
    if ((await readRepoFile(gh, api, file.path, ref)) !== file.content) {
      return false;
    }
  }
  return true;
}

async function readRepoFile(
  gh: GitHubCli,
  api: string,
  filePath: string,
  ref: string,
): Promise<string | undefined> {
  const path = `${api}/contents/${filePath}?ref=${ref}`;
  const result = await gh(["api", path]);
  if (result.exitCode !== 0) {
    if (/HTTP 404/.test(result.stderr)) {
      return undefined;
    }
    throw refused(result.stderr);
  }
  const content = readString(asRecord(extractJsonPayload(result.stdout)), ["content"]);
  return content && Buffer.from(content, "base64").toString("utf8");
}

async function createCommit(
  gh: GitHubCli,
  api: string,
  parent: string,
  files: WorkflowPullRequestFile[],
): Promise<string> {
  const parentCommit = asRecord(await request(gh, "GET", `${api}/git/commits/${parent}`));
  const tree = await request(gh, "POST", `${api}/git/trees`, {
    base_tree: required(asRecord(parentCommit?.tree), "sha"),
    tree: files.map(({ path, content }) => ({ path, mode: "100644", type: "blob", content })),
  });
  const commit = await request(gh, "POST", `${api}/git/commits`, {
    message: TITLE,
    tree: required(asRecord(tree), "sha"),
    parents: [parent],
  });
  return required(asRecord(commit), "sha");
}

async function request(
  gh: GitHubCli,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<unknown> {
  const result = body
    ? await gh(["api", path, "--method", method, "--input", "-"], JSON.stringify(body))
    : await gh(["api", path, "--method", method]);
  if (result.exitCode !== 0) {
    throw refused(result.stderr, method !== "GET");
  }
  return extractJsonPayload(result.stdout);
}

function refused(stderr: string, write = false): HypersmithError {
  const detail = stderr.trim().split(/\r?\n/)[0] || "gh gave no reason";
  // GitHub answers 404 when the sign-in may not change workflow files.
  const help =
    write && /HTTP 40[34]/.test(stderr)
      ? " The GitHub CLI may lack permission to change workflows. Run gh auth refresh -h github.com -s workflow in a terminal, and try again."
      : "";
  return new HypersmithError("PULL_REQUEST_FAILED", `GitHub refused the pull request: ${detail}.${help}`);
}

function required(record: Record<string, unknown> | undefined, key: string): string {
  const value = readString(record, [key]);
  if (!value) {
    throw new HypersmithError("PULL_REQUEST_FAILED", `GitHub did not return ${key}.`);
  }
  return value;
}
