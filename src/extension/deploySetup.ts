import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { isSharedClient, NotTenantAdminError, roleLabels, type ClientSpace } from "../core/cloud/oauthClient";
import { errorMessage } from "../core/errors";
import {
  planDeploySetup,
  runDeploySetup,
  withCurrentClient,
  withSpaces,
  WrongFolderError,
  savePastedGitHubCredentials,
  type DeploySetupPlan,
} from "../core/gitops/deploySetup";
import {
  deliverDeployWorkflow,
  WORKFLOW_SCOPE_MESSAGE,
  WorkflowScopeError,
} from "../core/gitops/commitWorkflow";
import { defaultGitHubCli, readGitHubRepository, type GitHubRepository } from "../core/gitops/github";
import {
  GITHUB_DEPLOY_WORKFLOW_PATH,
  legacyOauthSecretNames,
  requiredGitHubSecrets,
  requiredGitHubVariables,
  type GitHubDeployAuthMode,
} from "../core/gitops/workflow";
import type { WorkflowPullRequestFile } from "../core/gitops/workflowPullRequest";
import { WorkflowExistsError, writeGitHubDeployWorkflow } from "../core/gitops/write";
import { discoverDownloadedApps } from "../core/layout/manifest";
import { verifyConfigFile } from "../core/verify/config";
import { initVerifyConfig } from "../core/verify/init";
import { findAdminContexts } from "../core/context/adminContext";
import { askForRightFolder, WITHOUT_GITHUB, type AsAdmin } from "./adminContext";
import { refreshWorkflowPermission, withGitHub } from "./gitHubAccess";
import { bullets, plainGitHubFailure, plainGitHubMessage, withProgress } from "./progress";
import type { Session } from "./session";

const MANUAL = "Set Up by Hand";
const SET_UP = "Set Up";
const RENEW = "Set Up Again";
const TRY_AGAIN = "Try GitHub Again";
const WORKFLOW_ONLY = "Update Workflow Only";
const OPEN_IN_GITHUB = "Open in GitHub";
const FIX_GITHUB_PERMISSION = "Fix GitHub Permission";

/** For what only GitHub needs to know. */
interface OnGitHub {
  repository: GitHubRepository;
  spaces?: ClientSpace[];
}

interface GeneratedVerifyConfig {
  file: WorkflowPullRequestFile;
  measureCount: number;
  appCount: number;
}

/**
 * Connects the open repository to the active tenant. Nothing is created before the
 * person confirms it in a dialog, so the hypersmith command line does not offer this.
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
  const found = await findAdminContexts(session.cli()).catch(() => undefined);
  if (found && found.admins[0] !== found.active && found.admins.length === 0) {
    await offerPastedCredentials(session, root, forgeVersion, `${found.active} is not a tenant admin's login.`);
    return;
  }
  await withAdmin(
    "Create GitHub Integration",
    async (contextName) => {
      await connectRepository(session, root, forgeVersion, contextName);
    },
    [
      {
        label: "Paste client ID and secret",
        detail: "A tenant admin creates the OAuth client and sends you the credentials",
        run: () => offerPastedCredentials(session, root, forgeVersion),
      },
      {
        label: WORKFLOW_ONLY,
        detail: "Commits and pushes the latest workflow. The credentials on GitHub stay as they are.",
        run: () => updateWorkflow(session, root, forgeVersion),
      },
      {
        label: MANUAL,
        detail: "Writes the workflow file, and names the GitHub credentials that you add yourself",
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

/**
 * Creates the client that GitHub uses, saves its secrets there, and opens the pull request. The login
 * on this computer stays as it is. `connected` says what was done before, for Create Both, where the
 * person can also go on without GitHub. True when the person saw a result.
 */
export async function connectRepository(
  session: Session,
  root: string | undefined,
  forgeVersion: string,
  contextName: string,
  connected?: string,
): Promise<boolean> {
  let ready;
  try {
    ready = await withGitHub(session, root, connected ? WITHOUT_GITHUB : MANUAL, async (folder) => ({
      folder,
      plan: await planDeploySetup(session.cli(), folder, undefined, contextName),
    }));
  } catch (error) {
    await handleBlocked(session, root, forgeVersion, error, Boolean(connected));
    return false;
  }
  if (ready === "skipped" && root && !connected) {
    await writeWorkflowByHand(session, root, forgeVersion);
  }
  if (!ready || ready === "skipped") {
    return false;
  }
  const { folder } = ready.value;
  let { plan } = ready.value;
  // A repository that is set up already can also just get the latest workflow, so that question comes first.
  if (plan.choices.length > 0 && !(plan.existingClient && isConnected(plan))) {
    const spaces = await pickSpaces(plan);
    if (!spaces) {
      return false;
    }
    plan = withSpaces(plan, spaces);
  }

  const choice = await confirmPlan(plan, !connected);
  if (choice === MANUAL) {
    await writeWorkflowByHand(session, folder, forgeVersion);
  } else if (choice === WORKFLOW_ONLY) {
    await addWorkflow(session, plan, folder, forgeVersion);
  } else if (choice) {
    return runAndShow(session, plan, folder, forgeVersion, connected);
  }
  return choice === WORKFLOW_ONLY;
}

async function runAndShow(
  session: Session,
  confirmed: DeploySetupPlan,
  root: string,
  forgeVersion: string,
  connected: string | undefined,
): Promise<true> {
  const before = connected ? [connected] : [];
  let plan = confirmed;
  for (;;) {
    try {
      const { problems } = await withProgress(
        "Setting up GitHub deployment",
        (report, token) =>
          runDeploySetup(session.cli(), plan, {
            cancelled: () => token.isCancellationRequested,
            onProgress: (message) => {
              session.log(`GitHub deployment: ${message}`);
              report(plainGitHubMessage(message));
            },
          }),
        true,
      );
      const workflow = await publishWorkflow(session, plan, root, forgeVersion);
      const summary = workflow.problems.length === 0 && workflow.url
        ? githubReadySummary(plan, workflow.text)
        : `${plan.repository.name} is connected to ${plan.tenantHost}.`;
      await showResult(
        session,
        summary,
        workflow.problems.length === 0 && workflow.url ? before : [...before, workflow.text],
        [...problems, ...deployWarnings(plan), ...workflow.problems],
        workflow.url ? { [OPEN_IN_GITHUB]: workflow.url } : {},
      );
      return true;
    } catch (error) {
      session.log(errorMessage(error));
      const again = await vscode.window.showErrorMessage(
        "GitHub is not connected yet.",
        { modal: true, detail: [...before, plainGitHubFailure(errorMessage(error))].join("\n\n") },
        TRY_AGAIN,
      );
      if (!again) {
        return true;
      }
      // The failed attempt can have created the client.
      const current = plan;
      plan = await withCurrentClient(session.cli(), current).catch(() => current);
    }
  }
}

/** Stays until the person closes it, so that each link can be used. */
async function showResult(
  session: Session,
  message: string,
  lines: string[],
  problems: string[],
  links: Record<string, string>,
): Promise<void> {
  session.log([message, ...lines, ...problems, ...Object.values(links)].join("\n"));
  const show = problems.length > 0 ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  const detail = [...lines, ...(problems.length > 0 ? [`Needs your attention:\n${bullets(problems)}`] : [])].join("\n\n");
  let buttons = Object.keys(links);
  if (buttons.length === 0) {
    await show(message, { modal: true, detail });
    return;
  }
  while (buttons.length > 0) {
    const choice = await show(message, { modal: true, detail }, ...buttons);
    if (!choice) {
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(links[choice]!));
    buttons = buttons.filter((button) => button !== choice);
  }
}

async function pickSpaces({ choices }: DeploySetupPlan): Promise<ClientSpace[] | undefined> {
  const picked = await vscode.window.showQuickPick(
    choices.map((space) => ({ label: space.name, description: roleLabels(space), space })),
    {
      title: "Create GitHub Integration",
      placeHolder: "Choose the spaces that GitHub deploys to. It cannot see any other.",
      canPickMany: true,
      ignoreFocusOut: true,
      matchOnDescription: true,
    },
  );
  return picked?.map(({ space }) => space);
}

async function addWorkflow(session: Session, plan: OnGitHub, root: string, forgeVersion: string): Promise<void> {
  const { text, url, problems } = await publishWorkflow(session, plan, root, forgeVersion);
  session.log([text, ...(url ? [url] : []), ...problems].join("\n"));
  const actions = url ? [OPEN_IN_GITHUB] : [];
  const shown =
    problems.length > 0
      ? vscode.window.showWarningMessage(
          text,
          { modal: true, detail: `Needs your attention:\n${bullets(problems)}` },
          ...actions,
        )
      : vscode.window.showInformationMessage(text, ...actions);
  void shown.then((choice) => {
    if (choice === OPEN_IN_GITHUB && url) {
      void vscode.env.openExternal(vscode.Uri.parse(url));
    }
  });
}

function githubReadySummary(plan: DeploySetupPlan, workflow: string): string {
  const client = plan.existingClient
    ? `Updated deploy client "${plan.clientName}" in the tenant.`
    : `Created deploy client "${plan.clientName}" in the tenant.`;
  return [
    `GitHub can now deploy this folder to ${plan.tenantHost}.`,
    client,
    "Saved QLIK_TENANT_URL and QLIK_OAUTH_CLIENT_ID as GitHub variables and the client secret as a GitHub secret.",
    workflow,
  ].join(" ");
}

interface PublishedWorkflow {
  text: string;
  url?: string;
  problems: string[];
}

async function publishWorkflow(
  session: Session,
  plan: OnGitHub,
  root: string,
  forgeVersion: string,
): Promise<PublishedWorkflow> {
  const verifyConfig = await maybeGenerateVerifyConfig(session, root, plan.spaces);
  const paths = [GITHUB_DEPLOY_WORKFLOW_PATH, ...(verifyConfig ? [verifyConfig.file.path] : [])];
  try {
    await writeGitHubDeployWorkflow(root, "oauth", forgeVersion, { overwrite: true });
    if (verifyConfig) {
      await writeFile(join(root, verifyConfig.file.path), verifyConfig.file.content, "utf8");
    }
    for (;;) {
      try {
        const delivered = await withProgress("Pushing the deploy workflow", () =>
          deliverDeployWorkflow(root, paths, plan.repository, defaultGitHubCli, undefined, {
            grantWorkflowScope: grantWorkflowPermission,
          }),
        );
        return { text: delivered.summary, url: delivered.url, problems: [] };
      } catch (error) {
        if (!(error instanceof WorkflowScopeError)) {
          throw error;
        }
        const choice = await vscode.window.showWarningMessage(
          WORKFLOW_SCOPE_MESSAGE,
          { modal: true },
          FIX_GITHUB_PERMISSION,
        );
        if (choice !== FIX_GITHUB_PERMISSION) {
          return { text: "The workflow is not on GitHub yet.", problems: [WORKFLOW_SCOPE_MESSAGE] };
        }
        await refreshWorkflowPermission();
        await defaultGitHubCli(["auth", "setup-git"]);
      }
    }
  } catch (error) {
    return { text: "The workflow is not on GitHub yet.", problems: [errorMessage(error)] };
  }
}

async function grantWorkflowPermission(): Promise<void> {
  await vscode.window.showInformationMessage(WORKFLOW_SCOPE_MESSAGE, { modal: true }, "Continue");
  await refreshWorkflowPermission();
}

/**
 * Non-blocking optional prompt to scan target/workspace apps and scaffold hypersmith.verify.json.
 * Returns undefined when skipped, when no targets/measures are found, or if scanning fails.
 */
async function maybeGenerateVerifyConfig(
  session: Session,
  root: string,
  spaces?: ClientSpace[],
): Promise<GeneratedVerifyConfig | undefined> {
  const localApps = await discoverDownloadedApps(root);
  const spaceIds = (spaces ?? []).map((space) => space.id).filter(Boolean);
  if (localApps.length === 0 && spaceIds.length === 0) {
    return undefined;
  }

  const configFile = verifyConfigFile(root);
  const hasExisting = await fileExists(join(root, configFile));
  const choice = await vscode.window.showQuickPick(
    [
      {
        label: hasExisting
          ? `Yes, update ${configFile}`
          : `Yes, generate ${configFile}`,
        description: "Recommended",
        detail: hasExisting
          ? `Scan apps and merge new Master Measure evals into ${configFile} without wiping existing rules`
          : `Scan apps for Master Measure evals and include ${configFile} with the deploy workflow`,
        generate: true,
      },
      {
        label: "Skip",
        detail: "Only add the deploy workflow (you can run `hypersmith verify-data init` later)",
        generate: false,
      },
    ],
    {
      title: "Sandbox Data Verification",
      placeHolder: `Also scan apps and generate ${configFile} Master Measure evals?`,
      ignoreFocusOut: true,
    },
  );

  if (!choice?.generate) {
    return undefined;
  }

  try {
    const result = await withProgress(`Scanning apps for ${configFile}`, (report) =>
      initVerifyConfig(session.cli(), root, {
        ...(localApps.length > 0
          ? { fromWorkspace: true }
          : { spaceIds, fromWorkspace: false }),
        merge: hasExisting,
        write: false,
        onProgress: (message) => {
          session.log(`Verify init: ${message}`);
          report(message);
        },
      }),
    );

    if (result.totalMeasures === 0) {
      session.log(`Verify init: no Master Measures found; skipping ${configFile}.`);
      return undefined;
    }

    session.log(
      `Verify init: generated ${configFile} with ${result.totalMeasures} measure(s) across ${result.apps.length} app(s).`,
    );
    return {
      file: { path: configFile, content: result.serialized },
      measureCount: result.totalMeasures,
      appCount: result.apps.length,
    };
  } catch (error) {
    session.log(`Verify init skipped due to scan error: ${errorMessage(error)}`);
    return undefined;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function confirmPlan(plan: DeploySetupPlan, canDoByHand: boolean): Promise<string | undefined> {
  const connected = Boolean(plan.existingClient) && isConnected(plan);
  const qlik = [
    describeClient(plan),
    ...plan.spaces.map((space) => `Give it access to ${space.name}: ${roleLabels(space)}.`),
  ];
  const warnings = deployWarnings(plan);
  const details = [
    ...(connected ? ["This repository is already set up. Set it up again after you add apps from other spaces, or to renew the secret. To get only the latest workflow, in a pull request, choose Update Workflow Only."] : []),
    `Qlik Cloud, ${plan.tenantHost} (${plan.contextName}):\n${bullets(qlik)}`,
    `GitHub, ${plan.repository.name}:\n${bullets(gitHubSteps(plan))}`,
    "Your own login on this computer stays as it is.",
    ...(warnings.length > 0 ? [`Note:\n${bullets(warnings)}`] : []),
  ].join("\n\n");
  for (;;) {
    const choice = await vscode.window.showWarningMessage(
      `Let GitHub deploy this repository to the tenant?`,
      {
        modal: true,
        detail: "Hypersmith will create the GitHub access this repository needs and put the deploy workflow on main. If main cannot be updated, it opens a pull request.",
      },
      ...(connected ? [RENEW, WORKFLOW_ONLY, "Details"] : [SET_UP, "Details", ...(canDoByHand ? [MANUAL] : [])]),
    );
    if (choice !== "Details") {
      return choice;
    }
    await vscode.window.showWarningMessage(`Let ${plan.repository.name} deploy to ${plan.tenantHost}?`, {
      modal: true,
      detail: details,
    });
  }
}

function replacedGitHubSecrets({ repository }: OnGitHub): string[] {
  return [...requiredGitHubVariables("oauth"), ...requiredGitHubSecrets("oauth"), ...legacyOauthSecretNames()].filter(
    (name, index, all) =>
      all.indexOf(name) === index &&
      (repository.secretNames.includes(name) || (repository.variableNames ?? []).includes(name)),
  );
}

/** Whether the repository has the OAuth credentials. GitHub does not tell for which tenant. */
function isConnected(plan: OnGitHub): boolean {
  const secrets = plan.repository.secretNames;
  const variables = plan.repository.variableNames ?? [];
  const has = (name: string) => secrets.includes(name) || variables.includes(name);
  return has("QLIK_OAUTH_CLIENT_SECRET") && has("QLIK_TENANT_URL") && has("QLIK_OAUTH_CLIENT_ID");
}

/** What the setup changes on GitHub, for a confirmation. */
function gitHubSteps(plan: DeploySetupPlan): string[] {
  const replaced = replacedGitHubSecrets(plan);
  return [
    `Save variables ${requiredGitHubVariables("oauth").join(", ")} and secret ${requiredGitHubSecrets("oauth").join(", ")}.${replaced.length > 0 ? ` This replaces ${replaced.join(", ")}.` : ""}`,
    `Commit and push ${GITHUB_DEPLOY_WORKFLOW_PATH} to main. If main cannot be updated, open a pull request.`,
    `Everyone who can push to the repository can use this access${isSharedClient(plan.clientName) ? ", which includes every space that the client is in" : ""}.`,
  ];
}

function deployWarnings({ repository: { defaultBranch }, warnings }: DeploySetupPlan): string[] {
  return defaultBranch && defaultBranch !== "main"
    ? [
        ...warnings,
        `The workflow deploys from the branch main, but the default branch is ${defaultBranch}. Change the branch in the workflow file.`,
      ]
    : warnings;
}

function describeClient({ clientName, existingClient, replacedSecrets }: DeploySetupPlan): string {
  if (!existingClient) {
    return `Create the trusted OAuth client "${clientName}" for GitHub. Its bot user takes one Professional license.`;
  }
  const secret = `Create a new secret for the OAuth client "${clientName}".`;
  if (isSharedClient(clientName)) {
    return `${secret} ${replacedSecrets.length > 0 ? "GitHub's old secret stops working. " : ""}Its other secrets keep working.`;
  }
  return `${secret} Its old secrets stop working.`;
}

async function handleBlocked(
  session: Session,
  root: string | undefined,
  forgeVersion: string,
  error: unknown,
  /** Create Both, which goes on without GitHub instead of by hand. */
  isBoth: boolean,
): Promise<void> {
  if (error instanceof NotTenantAdminError && root) {
    await offerPastedCredentials(session, root, forgeVersion, error.message);
    return;
  }
  if (error instanceof WrongFolderError) {
    await askForRightFolder(error.message, error.help, isBoth);
    return;
  }
  session.showError(error);
}

const PASTE = "Paste client ID and secret";

/** Non-admin path: copy a request for the admin, then write the credentials they send. */
async function offerPastedCredentials(
  session: Session,
  root: string,
  forgeVersion: string,
  reason?: string,
): Promise<void> {
  const tenant = session.tenant();
  const host = tenant?.server ? new URL(tenant.server).host : "your tenant";
  const request = `Please create a machine-to-machine OAuth client in ${host} for GitHub Actions. Give its bot user access to the spaces this repository deploys to, assign a Professional license, and send me the client ID and client secret. I will store the secret only in GitHub.`;
  await vscode.env.clipboard.writeText(request);
  const choice = await vscode.window.showInformationMessage(
    "Copied a request for your tenant admin. When they send the client ID and secret, paste them here.",
    { modal: true, detail: [reason, request].filter(Boolean).join("\n\n") },
    PASTE,
    MANUAL,
  );
  if (choice === MANUAL) {
    await writeWorkflowByHand(session, root, forgeVersion);
    return;
  }
  if (choice !== PASTE || !tenant?.server) {
    return;
  }
  const ready = await withGitHub(session, root, MANUAL, readGitHubRepository);
  if (!ready || ready === "skipped") {
    return;
  }
  const clientId = (
    await vscode.window.showInputBox({
      title: PASTE,
      prompt: "OAuth client ID",
      ignoreFocusOut: true,
    })
  )?.trim();
  const clientSecret =
    clientId &&
    (
      await vscode.window.showInputBox({
        title: PASTE,
        prompt: "OAuth client secret",
        password: true,
        ignoreFocusOut: true,
      })
    )?.trim();
  if (!clientId || !clientSecret) {
    return;
  }
  try {
    const problems = await savePastedGitHubCredentials(tenant.server, ready.value.name, clientId, clientSecret);
    const workflow = await publishWorkflow(session, { repository: ready.value }, root, forgeVersion);
    const text =
      problems.length === 0 && workflow.problems.length === 0 && workflow.url
        ? [
            `GitHub can now deploy this folder to ${new URL(tenant.server).host}.`,
            "Saved QLIK_TENANT_URL and QLIK_OAUTH_CLIENT_ID as GitHub variables and the client secret as a GitHub secret.",
            workflow.text,
          ].join(" ")
        : `${ready.value.name} is connected to ${new URL(tenant.server).host}. The client signed in.`;
    session.log(text);
    const choice = await vscode.window.showInformationMessage(
      problems.length > 0 || workflow.problems.length > 0
        ? `${text} ${[...problems, ...workflow.problems].join(" ")}`
        : text,
      ...(workflow.url ? [OPEN_IN_GITHUB] : []),
    );
    if (choice === OPEN_IN_GITHUB && workflow.url) {
      await vscode.env.openExternal(vscode.Uri.parse(workflow.url));
    }
  } catch (error) {
    session.showError(error);
  }
}

async function offerManualSetup(
  session: Session,
  root: string,
  forgeVersion: string,
  reason: string,
): Promise<void> {
  const choice = await vscode.window.showWarningMessage(
    "Hypersmith cannot set this up automatically.",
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
        detail: [...requiredGitHubVariables("oauth"), ...requiredGitHubSecrets("oauth")].join(", "),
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
    const verifyConfig = await maybeGenerateVerifyConfig(session, root);
    if (verifyConfig) {
      await writeFile(join(root, verifyConfig.file.path), verifyConfig.file.content, "utf8");
    }
    const writtenFiles = verifyConfig
      ? `${GITHUB_DEPLOY_WORKFLOW_PATH} and ${verifyConfig.file.path}`
      : GITHUB_DEPLOY_WORKFLOW_PATH;
    void vscode.window.showInformationMessage(
      `Wrote ${writtenFiles}. Configure GitHub secrets: ${requiredGitHubSecrets(auth.authMode).join(", ")}`,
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
