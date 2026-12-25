import { join } from "node:path";
import * as vscode from "vscode";
import { NotTenantAdminError, roleLabels, SHARED_CLIENT_NAME } from "../core/cloud/oauthClient";
import {
  planDeploySetup,
  runDeploySetup,
  WrongFolderError,
  type DeploySetupPlan,
  type DeploySetupResult,
} from "../core/gitops/deploySetup";
import { readGitHubRepository, type GitHubRepository } from "../core/gitops/github";
import {
  GITHUB_DEPLOY_WORKFLOW_PATH,
  generateGitHubDeployWorkflow,
  requiredGitHubSecrets,
  type GitHubDeployAuthMode,
} from "../core/gitops/workflow";
import { openWorkflowPullRequest, type WorkflowPullRequest } from "../core/gitops/workflowPullRequest";
import { WorkflowExistsError, writeGitHubDeployWorkflow } from "../core/gitops/write";
import { getGitStatusForPaths } from "../core/unbuild/gitCheck";
import { askForRightFolder, type AsAdmin } from "./adminContext";
import { withGitHub } from "./gitHubAccess";
import { bullets, withProgress } from "./progress";
import type { Session } from "./session";

const MANUAL = "Set Up by Hand";
const SET_UP = "Set Up";
const RENEW = "Set Up Again";
const WORKFLOW_ONLY = "Update Workflow Only";
export const VIEW_PULL_REQUEST = "View Pull Request";
export const VIEW_SECRETS = "View GitHub Secrets";

/** For what only GitHub needs to know. */
interface OnGitHub {
  repository: GitHubRepository;
}

/**
 * Connects the open repository to the active tenant. Nothing is created before the
 * person confirms it in a dialog, so the qlik-forge command line does not offer this.
 */
export async function setUpGitHubDeploy(
  session: Session,
  root: string,
  forgeVersion: string,
  confirmTenant: () => Promise<boolean>,
  withAdmin: AsAdmin,
): Promise<void> {
  if (!(await session.isCliAvailable())) {
    await offerManualSetup(session, root, forgeVersion, "qlik-cli is not installed.");
    return;
  }
  if (!(await confirmTenant())) {
    return;
  }
  await withAdmin(
    "Create GitHub Integration",
    (contextName) => connectRepository(session, root, forgeVersion, contextName),
    [
      {
        label: WORKFLOW_ONLY,
        detail: "Opens a pull request with the latest workflow. The secrets on GitHub stay as they are.",
        run: () => updateWorkflow(session, root, forgeVersion),
      },
      {
        label: MANUAL,
        detail: "Writes the workflow file, and names the GitHub secrets that you add yourself",
        run: () => writeWorkflowByHand(session, root, forgeVersion),
      },
    ],
  );
}

/** Needs no tenant admin, because the client and its secrets stay as they are. */
async function updateWorkflow(session: Session, root: string, forgeVersion: string): Promise<void> {
  const ready = await withGitHub(session, root, MANUAL, readGitHubRepository);
  if (ready === "skipped") {
    await writeWorkflowByHand(session, root, forgeVersion);
  } else if (ready && !isConnected({ repository: ready.value })) {
    session.showError(new Error(`${ready.value.name} does not have the secrets yet. A tenant admin has to set it up first.`));
  } else if (ready) {
    await addWorkflow(session, { repository: ready.value }, root, forgeVersion);
  }
}

async function connectRepository(
  session: Session,
  root: string,
  forgeVersion: string,
  contextName: string,
): Promise<void> {
  let planned: Awaited<ReturnType<typeof withGitHub<DeploySetupPlan>>>;
  try {
    planned = await withGitHub(session, root, MANUAL, () => planDeploySetup(session.cli(), root, undefined, contextName));
  } catch (error) {
    await handleBlocked(session, root, forgeVersion, error);
    return;
  }
  if (planned === "skipped") {
    await writeWorkflowByHand(session, root, forgeVersion);
  }
  if (!planned || planned === "skipped") {
    return;
  }
  const plan = planned.value;

  const choice = await confirmPlan(plan);
  if (choice === MANUAL) {
    await writeWorkflowByHand(session, root, forgeVersion);
    return;
  }
  if (choice === WORKFLOW_ONLY) {
    await addWorkflow(session, plan, root, forgeVersion);
    return;
  }
  if (!choice) {
    return;
  }

  let result: DeploySetupResult;
  try {
    result = await withProgress("Setting up GitHub deployment", (report) =>
      runDeploySetup(session.cli(), plan, {
        onProgress: (message) => {
          session.log(`GitHub deployment: ${message}`);
          report(message);
        },
      }),
    );
  } catch (error) {
    await handleBlocked(session, root, forgeVersion, error);
    return;
  }

  const remaining = [...result.problems, ...deployWarnings(plan)];
  const summary = `${plan.repository.name} is connected to ${plan.tenantHost}.`;
  await addWorkflow(session, plan, root, forgeVersion, summary, remaining);
}

async function addWorkflow(
  session: Session,
  plan: OnGitHub,
  root: string,
  forgeVersion: string,
  summary = "",
  problems: string[] = [],
): Promise<void> {
  const workflow = await publishWorkflow(plan, root, forgeVersion);
  const { url } = workflow;
  const remaining = [...problems, ...workflow.problems];
  const message = [summary, workflow.text].filter(Boolean).join(" ");
  session.log([message, ...(url ? [url] : []), ...remaining].join("\n"));
  const actions = [...(url ? [VIEW_PULL_REQUEST] : []), VIEW_SECRETS];
  const shown =
    remaining.length > 0
      ? vscode.window.showWarningMessage(
          message,
          { modal: true, detail: `Needs your attention:\n${bullets(remaining)}` },
          ...actions,
        )
      : vscode.window.showInformationMessage(message, ...actions);
  void shown.then((choice) => {
    const link = choice === VIEW_SECRETS ? secretsPage(plan) : choice && url;
    if (link) {
      void vscode.env.openExternal(vscode.Uri.parse(link));
    }
  });
}

/** GitHub shows the names of the secrets there, and when each one was saved. */
export function secretsPage({ repository }: OnGitHub): string {
  return `https://github.com/${repository.name}/settings/secrets/actions`;
}

export interface PublishedWorkflow {
  text: string;
  url?: string;
  problems: string[];
}

/**
 * Opens a pull request with the workflow, so nothing deploys before someone merges it.
 * If GitHub refuses, the file goes to the open folder instead.
 */
export async function publishWorkflow(
  plan: OnGitHub,
  root: string,
  forgeVersion: string,
): Promise<PublishedWorkflow> {
  try {
    const pullRequest = await withProgress("Opening a pull request with the workflow", () =>
      openWorkflowPullRequest(plan.repository, generateGitHubDeployWorkflow("oauth", forgeVersion)),
    );
    return { text: await describePullRequest(pullRequest, root), url: pullRequest.url, problems: [] };
  } catch (error) {
    const problems = [errorText(error)];
    try {
      await writeAndOpen(root, "oauth", forgeVersion, true);
    } catch (writeError) {
      return { text: "The workflow is not in the repository yet.", problems: [...problems, errorText(writeError)] };
    }
    return {
      text: `Wrote ${GITHUB_DEPLOY_WORKFLOW_PATH} to this folder instead of opening a pull request. Commit and push it to turn deployment on.`,
      problems,
    };
  }
}

async function describePullRequest(
  { status }: WorkflowPullRequest,
  root: string,
): Promise<string> {
  if (status === "current") {
    return "The repository already has this version of the workflow.";
  }
  // git pull stops when it would replace a local copy that is not committed.
  const { entries } = await getGitStatusForPaths([join(root, GITHUB_DEPLOY_WORKFLOW_PATH)]);
  return [
    `${status === "opened" ? "Opened a" : "Updated the open"} pull request with the deploy workflow. Merge it to turn deployment on.`,
    ...(entries.length > 0
      ? [`This folder has its own copy of ${GITHUB_DEPLOY_WORKFLOW_PATH} that is not committed. Discard it before you pull.`]
      : []),
  ].join(" ");
}

async function confirmPlan(plan: DeploySetupPlan): Promise<string | undefined> {
  const connected = Boolean(plan.existingClient) && isConnected(plan);
  const qlik = [
    describeClient(plan),
    ...plan.spaces.map((space) => `Give it access to ${space.name}: ${roleLabels(space)}.`),
  ];
  const warnings = deployWarnings(plan);
  const detail = [
    ...(connected ? ["This repository is already set up. Set it up again after you add apps from other spaces, or to renew the secret. To get only the latest workflow, in a pull request, choose Update Workflow Only."] : []),
    `Qlik Cloud, ${plan.tenantHost} (${plan.contextName}):\n${bullets(qlik)}`,
    `GitHub, ${plan.repository.name}:\n${bullets(gitHubSteps(plan, plan.clientName))}`,
    ...(warnings.length > 0 ? [`Note:\n${bullets(warnings)}`] : []),
  ].join("\n\n");
  return vscode.window.showWarningMessage(
    `Let ${plan.repository.name} deploy to ${plan.tenantHost}?`,
    { modal: true, detail },
    ...(connected ? [WORKFLOW_ONLY, RENEW] : [SET_UP, MANUAL]),
  );
}

function replacedGitHubSecrets({ repository }: OnGitHub): string[] {
  return requiredGitHubSecrets("oauth").filter((name) => repository.secretNames.includes(name));
}

/** Whether the repository has all the secrets. GitHub does not tell for which tenant. */
export function isConnected(plan: OnGitHub): boolean {
  return replacedGitHubSecrets(plan).length === requiredGitHubSecrets("oauth").length;
}

/** What the setup changes on GitHub, for a confirmation. */
export function gitHubSteps(plan: DeploySetupPlan, clientName: string): string[] {
  const replaced = replacedGitHubSecrets(plan);
  return [
    `Save ${requiredGitHubSecrets("oauth").join(", ")}.${replaced.length > 0 ? ` This replaces ${replaced.join(", ")}.` : ""}`,
    `Open a pull request that adds only ${GITHUB_DEPLOY_WORKFLOW_PATH}. Nothing deploys before you merge it.`,
    `Everyone who can push to the repository can use this access${clientName === SHARED_CLIENT_NAME ? ", which includes every space that the team's client is in" : ""}.`,
  ];
}

export function deployWarnings({ repository: { defaultBranch }, warnings }: DeploySetupPlan): string[] {
  return defaultBranch && defaultBranch !== "main"
    ? [
        ...warnings,
        `The workflow deploys from the branch main, but the default branch is ${defaultBranch}. Change the branch in the workflow file.`,
      ]
    : warnings;
}

export function describeClient({ clientName, existingClient, replacedSecrets }: DeploySetupPlan): string {
  if (!existingClient) {
    return `Create the trusted OAuth client "${clientName}". Create Team Login lets the team use it too.`;
  }
  const secret = `Create a new secret for the OAuth client "${clientName}".`;
  if (clientName === SHARED_CLIENT_NAME) {
    return `${secret} ${replacedSecrets.length > 0 ? "GitHub's old secret stops working. " : ""}The team's secrets keep working.`;
  }
  return `${secret} Its old secrets stop working.`;
}

async function handleBlocked(
  session: Session,
  root: string,
  forgeVersion: string,
  error: unknown,
): Promise<void> {
  if (error instanceof NotTenantAdminError) {
    await offerManualSetup(session, root, forgeVersion, error.message);
    return;
  }
  if (error instanceof WrongFolderError) {
    await askForRightFolder(error.message, error.help, false);
    return;
  }
  session.showError(error);
}

async function offerManualSetup(
  session: Session,
  root: string,
  forgeVersion: string,
  reason: string,
): Promise<void> {
  const choice = await vscode.window.showWarningMessage(
    "Qlik Forge cannot set this up automatically.",
    {
      modal: true,
      detail: [
        reason,
        "You can also write the workflow file now and add the GitHub secrets yourself.",
      ].join("\n\n"),
    },
    MANUAL,
  );
  if (choice === MANUAL) {
    await writeWorkflowByHand(session, root, forgeVersion);
  }
}

/** Writes the workflow and names the secrets, for a person who adds them on GitHub. */
async function writeWorkflowByHand(
  session: Session,
  root: string,
  forgeVersion: string,
): Promise<void> {
  const auth = await vscode.window.showQuickPick(
    [
      {
        label: "OAuth M2M Secrets",
        description: "Recommended for CI",
        detail: requiredGitHubSecrets("oauth").join(", "),
        authMode: "oauth" as const,
      },
      {
        label: "API Key Secret",
        description: requiredGitHubSecrets("api-key").join(", "),
        detail: "Uses a personal API key stored as a GitHub secret",
        authMode: "api-key" as const,
      },
    ],
    {
      title: "Create GitHub Integration",
      placeHolder: "Choose how GitHub Actions should authenticate to Qlik Cloud",
      ignoreFocusOut: true,
    },
  );
  if (!auth) {
    return;
  }

  try {
    try {
      await writeAndOpen(root, auth.authMode, forgeVersion, false);
    } catch (error) {
      if (!(error instanceof WorkflowExistsError)) {
        throw error;
      }
      const choice = await vscode.window.showWarningMessage(
        `${error.workflowPath} already exists. Overwrite it?`,
        { modal: true },
        "Overwrite",
      );
      if (choice !== "Overwrite") {
        return;
      }
      await writeAndOpen(root, auth.authMode, forgeVersion, true);
    }
    void vscode.window.showInformationMessage(
      `Wrote ${GITHUB_DEPLOY_WORKFLOW_PATH}. Configure GitHub secrets: ${requiredGitHubSecrets(auth.authMode).join(", ")}`,
    );
  } catch (error) {
    session.showError(error);
  }
}

async function writeAndOpen(
  root: string,
  authMode: GitHubDeployAuthMode,
  forgeVersion: string,
  overwrite: boolean,
): Promise<void> {
  const result = await writeGitHubDeployWorkflow(root, authMode, forgeVersion, { overwrite });
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(result.path));
}



function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
