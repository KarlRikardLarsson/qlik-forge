import { access, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { HypersmithError } from "../errors";
import {
  GITHUB_DEPLOY_WORKFLOW_PATH,
  generateGitHubDeployWorkflow,
  type GitHubDeployAuthMode,
} from "./workflow";

export class WorkflowExistsError extends HypersmithError {
  readonly workflowPath: string;

  constructor(workflowPath: string) {
    super("WORKFLOW_EXISTS", `${workflowPath} already exists.`);
    this.name = "WorkflowExistsError";
    this.workflowPath = workflowPath;
  }
}

export interface WriteGitHubDeployWorkflowResult {
  path: string;
  relativePath: string;
  yaml: string;
}

export async function writeGitHubDeployWorkflow(
  workspaceRoot: string,
  authMode: GitHubDeployAuthMode,
  forgeVersion: string,
  options: { overwrite?: boolean } = {},
): Promise<WriteGitHubDeployWorkflowResult> {
  const relativePath = GITHUB_DEPLOY_WORKFLOW_PATH;
  const absolutePath = join(workspaceRoot, relativePath);
  const yaml = generateGitHubDeployWorkflow(authMode, forgeVersion);

  if (!options.overwrite && (await pathExists(absolutePath))) {
    throw new WorkflowExistsError(relativePath);
  }

  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, yaml, "utf8");
  return { path: absolutePath, relativePath, yaml };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
