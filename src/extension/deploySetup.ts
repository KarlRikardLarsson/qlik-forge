import { join } from "node:path";
import * as vscode from "vscode";
import { NotTenantAdminError, roleLabels, SHARED_CLIENT_NAME } from "../core/cloud/oauthClient";
import {
  planDeploySetup,
  runDeploySetup,
  type DeploySetupPlan,
  type DeploySetupResult,
} from "../core/gitops/deploySetup";
import { GitHubAccessError } from "../core/gitops/github";
import {
  GITHUB_DEPLOY_WORKFLOW_PATH,
  generateGitHubDeployWorkflow,
  requiredGitHubSecrets,
  type GitHubDeployAuthMode,
} from "../core/gitops/workflow";
import { openWorkflowPullRequest, type WorkflowPullRequest } from "../core/gitops/workflowPullRequest";
import { WorkflowExistsError, writeGitHubDeployWorkflow } from "../core/gitops/write";
import { getGitStatusForPaths } from "../core/unbuild/gitCheck";
import type { Session } from "./session";

const MANUAL = "Set Up by Hand";
const SET_UP = "Set Up";
const RENEW = "Set Up Again";
const WORKFLOW_ONLY = "Update Workflow Only";
const VIEW_PULL_REQUEST = "View Pull Request";
const GET_GITHUB_CLI = "Get GitHub CLI";

/**
 * Connects the open repository to the active tenant. Nothing is created before the
 * person confirms it in a dialog, so the qlik-forge command line does not offer this.
 */
export async function setUpGitHubDeploy(
  session: Session,
  root: string,
  forgeVersion: string,
  confirmTenant: () => Promise<boolean>,
): Promise<void> {
  if (!(await session.isCliAvailable())) {
    await offerManualSetup(session, root, forgeVersion, "qlik-cli is not installed.");
    return;
  }
  if (!(await confirmTenant())) {
    return;
  }

  let plan: DeploySetupPlan;
  try {
    plan = await withProgress("Checking Qlik Cloud and GitHub", () =>
      planDeploySetup(session.cli(), root),
    );
  } catch (error) {
    await handleBlocked(session, root, forgeVersion, error);
    return;
  }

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

  const remaining = [...result.problems, ...plan.warnings];
  const summary = `${plan.repository.name} is connected to ${plan.tenantHost}.`;
  await addWorkflow(session, plan, root, forgeVersion, summary, remaining);
}

/**
 * Opens a pull request with the workflow, so nothing deploys before someone merges it.
 * If GitHub refuses, the file goes to the open folder instead.
 */
async function addWorkflow(
  session: Session,
  plan: DeploySetupPlan,
  root: string,
  forgeVersion: string,
  summary = "",
  remaining: string[] = [],
): Promise<void> {
  let next: string;
  let url: string | undefined;
  try {
    const pullRequest = await withProgress("Opening a pull request with the workflow", () =>
      openWorkflowPullRequest(plan.repository, generateGitHubDeployWorkflow("oauth", forgeVersion)),
    );
    url = pullRequest.url;
    next = await describePullRequest(pullRequest, root);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try {
      await writeAndOpen(root, "oauth", forgeVersion, true);
    } catch (writeError) {
      session.showError(writeError);
      return;
    }
    next = `Wrote ${GITHUB_DEPLOY_WORKFLOW_PATH} to this folder instead of opening a pull request. Commit and push it to turn deployment on.`;
    remaining = [...remaining, reason];
  }

  const message = [summary, next].filter(Boolean).join(" ");
  session.log([message, ...(url ? [url] : []), ...remaining].join("\n"));
  const actions = url ? [VIEW_PULL_REQUEST] : [];
  const shown =
    remaining.length > 0
      ? vscode.window.showWarningMessage(
          message,
          { modal: true, detail: `Needs your attention:\n${bullets(remaining)}` },
          ...actions,
        )
      : vscode.window.showInformationMessage(message, ...actions);
  void shown.then((choice) => {
    if (choice && url) {
      void vscode.env.openExternal(vscode.Uri.parse(url));
    }
  });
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
  const secrets = requiredGitHubSecrets("oauth");
  const replaced = secrets.filter((name) => plan.repository.secretNames.includes(name));
  const connected = Boolean(plan.existingClient) && replaced.length === secrets.length;

  const qlik = [
    describeClient(plan),
    ...plan.spaces.map((space) => `Give it access to ${space.name}: ${roleLabels(space)}.`),
  ];
  const github = [
    `Save ${secrets.join(", ")}.${replaced.length > 0 ? ` This replaces ${replaced.join(", ")}.` : ""}`,
    `Open a pull request that adds only ${GITHUB_DEPLOY_WORKFLOW_PATH}. Nothing deploys before you merge it.`,
    `Everyone who can push to the repository can use this access${plan.clientName === SHARED_CLIENT_NAME ? ", which includes every space that the team's client is in" : ""}.`,
  ];
  const { defaultBranch } = plan.repository;
  if (defaultBranch && defaultBranch !== "main") {
    plan.warnings.push(
      `The workflow deploys from the branch main, but the default branch is ${defaultBranch}. Change the branch in the workflow file.`,
    );
  }

  const detail = [
    ...(connected ? ["This repository is already set up. Set it up again after you add apps from other spaces, or to renew the secret. To get only the latest workflow, in a pull request, choose Update Workflow Only."] : []),
    `Qlik Cloud, ${plan.tenantHost} (${plan.contextName}):\n${bullets(qlik)}`,
    `GitHub, ${plan.repository.name}:\n${bullets(github)}`,
    ...(plan.warnings.length > 0 ? [`Note:\n${bullets(plan.warnings)}`] : []),
  ].join("\n\n");
  return vscode.window.showWarningMessage(
    `Let ${plan.repository.name} deploy to ${plan.tenantHost}?`,
    { modal: true, detail },
    ...(connected ? [WORKFLOW_ONLY, RENEW] : [SET_UP, MANUAL]),
  );
}

function describeClient({ clientName, existingClient, replacedSecrets }: DeploySetupPlan): string {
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
  if (error instanceof NotTenantAdminError || error instanceof GitHubAccessError) {
    await offerManualSetup(session, root, forgeVersion, error.message, githubHelp(error));
    return;
  }
  session.showError(error);
}

function githubHelp(error: Error): { text: string; install?: boolean } | undefined {
  if (!(error instanceof GitHubAccessError)) {
    return undefined;
  }
  switch (error.problem) {
    case "no-cli":
      return {
        text: "Qlik Forge uses it to save the secrets. Install it, run gh auth login in a terminal, restart VS Code, and run this command again.",
        install: true,
      };
    case "signed-out":
      return { text: "Run gh auth login in a terminal, and run this command again." };
    case "no-access":
      return {
        text: "Run gh auth switch or gh auth login in a terminal to use another account, or ask an owner of the repository for access.",
      };
    case "no-repository":
      return undefined;
  }
}

async function offerManualSetup(
  session: Session,
  root: string,
  forgeVersion: string,
  reason: string,
  help?: { text: string; install?: boolean },
): Promise<void> {
  const choice = await vscode.window.showWarningMessage(
    "Qlik Forge cannot set this up automatically.",
    {
      modal: true,
      detail: [
        reason,
        ...(help ? [help.text] : []),
        "You can also write the workflow file now and add the GitHub secrets yourself.",
      ].join("\n\n"),
    },
    ...(help?.install ? [GET_GITHUB_CLI] : []),
    MANUAL,
  );
  if (choice === GET_GITHUB_CLI) {
    await vscode.env.openExternal(vscode.Uri.parse("https://cli.github.com"));
  } else if (choice === MANUAL) {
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
      title: "Generate GitHub Deploy Workflow",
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

function withProgress<T>(
  title: string,
  task: (report: (message: string) => void) => Promise<T>,
): Promise<T> {
  return Promise.resolve(
    vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: false },
      (progress) => task((message) => progress.report({ message })),
    ),
  );
}

function bullets(lines: string[]): string {
  return lines.map((line) => `• ${line}`).join("\n");
}
