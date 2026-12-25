import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import {
  NotTenantAdminError,
  planDeploySetup,
  roleLabels,
  runDeploySetup,
  type DeploySetupPlan,
  type DeploySetupResult,
} from "../core/gitops/deploySetup";
import { GitHubAccessError } from "../core/gitops/github";
import {
  GITHUB_DEPLOY_WORKFLOW_PATH,
  requiredGitHubSecrets,
  type GitHubDeployAuthMode,
} from "../core/gitops/workflow";
import { WorkflowExistsError, writeGitHubDeployWorkflow } from "../core/gitops/write";
import type { Session } from "./session";

const MANUAL = "Set Up by Hand";
const SET_UP = "Set Up";
const RENEW = "Set Up Again";
const WORKFLOW_ONLY = "Update Workflow Only";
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

  const choice = await confirmPlan(plan, root);
  if (choice === MANUAL) {
    await writeWorkflowByHand(session, root, forgeVersion);
    return;
  }
  if (choice === WORKFLOW_ONLY) {
    try {
      await writeAndOpen(root, "oauth", forgeVersion, true);
      void vscode.window.showInformationMessage(
        `Updated ${GITHUB_DEPLOY_WORKFLOW_PATH}. Commit and push it.`,
      );
    } catch (error) {
      session.showError(error);
    }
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
    await writeAndOpen(root, "oauth", forgeVersion, true);
  } catch (error) {
    await handleBlocked(session, root, forgeVersion, error);
    return;
  }

  const summary = `${plan.repository.name} can now deploy to ${plan.tenantHost}. Commit and push ${GITHUB_DEPLOY_WORKFLOW_PATH} to turn it on.`;
  const remaining = [...result.problems, ...plan.warnings];
  session.log([summary, ...remaining].join("\n"));
  if (remaining.length === 0) {
    void vscode.window.showInformationMessage(summary);
    return;
  }
  void vscode.window.showWarningMessage(
    `${plan.repository.name} is connected to ${plan.tenantHost}, but some things need your attention.`,
    { modal: true, detail: bullets(remaining) },
  );
}

async function confirmPlan(plan: DeploySetupPlan, root: string): Promise<string | undefined> {
  const secrets = requiredGitHubSecrets("oauth");
  const replaced = secrets.filter((name) => plan.repository.secretNames.includes(name));
  const connected = Boolean(plan.existingClient) && replaced.length === secrets.length;
  const workflowExists = await readFile(join(root, GITHUB_DEPLOY_WORKFLOW_PATH)).then(
    () => true,
    () => false,
  );

  const qlik = [
    plan.existingClient
      ? `Create a new secret for the OAuth client "${plan.clientName}". Its old secrets stop working.`
      : `Create the trusted OAuth client "${plan.clientName}".`,
    ...plan.spaces.map((space) => `Give it access to ${space.name}: ${roleLabels(space)}.`),
  ];
  const github = [
    `Save ${secrets.join(", ")}.${replaced.length > 0 ? ` This replaces ${replaced.join(", ")}.` : ""}`,
    "Everyone who can push to the repository can use this access.",
  ];
  const folder = [`${workflowExists ? "Overwrite" : "Write"} ${GITHUB_DEPLOY_WORKFLOW_PATH}.`];
  const { defaultBranch } = plan.repository;
  if (defaultBranch && defaultBranch !== "main") {
    plan.warnings.push(
      `The workflow deploys from the branch main, but the default branch is ${defaultBranch}. Change the branch in the workflow file.`,
    );
  }

  const detail = [
    ...(connected ? ["This repository is already set up. Set it up again after you add apps from other spaces, or to renew the secret."] : []),
    `Qlik Cloud, ${plan.tenantHost} (${plan.contextName}):\n${bullets(qlik)}`,
    `GitHub, ${plan.repository.name}:\n${bullets(github)}`,
    `This folder:\n${bullets(folder)}`,
    ...(plan.warnings.length > 0 ? [`Note:\n${bullets(plan.warnings)}`] : []),
  ].join("\n\n");
  return vscode.window.showWarningMessage(
    `Let ${plan.repository.name} deploy to ${plan.tenantHost}?`,
    { modal: true, detail },
    ...(connected ? [WORKFLOW_ONLY, RENEW] : [SET_UP, MANUAL]),
  );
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
