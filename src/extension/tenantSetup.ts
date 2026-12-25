import * as vscode from "vscode";
import { NotTenantAdminError, roleLabels, SHARED_CLIENT_NAME, type ClientSpace } from "../core/cloud/oauthClient";
import { planTeamLogin, runTeamLogin, type TeamLoginPlan } from "../core/context/teamLogin";
import {
  NO_APPS_WARNING,
  planDeploySetup,
  runDeploySetup,
  withCurrentClient,
  WrongFolderError,
  type DeploySetupPlan,
} from "../core/gitops/deploySetup";
import { GitHubAccessError } from "../core/gitops/github";
import { askForRightFolder } from "./adminContext";
import {
  bullets,
  deployWarnings,
  describeClient,
  githubHelp,
  gitHubSteps,
  isConnected,
  publishWorkflow,
  VIEW_PULL_REQUEST,
  withProgress,
} from "./deploySetup";
import { workspaceRoot } from "./paths";
import type { Session } from "./session";
import { COPIED, COPY_LOGIN, describeLogin, HOW_TO_SHARE, pickSpaces, SHARED_ACCESS } from "./teamLogin";

/** What the admin chose. Without `team` or `github`, that part is left alone. */
interface Choice {
  team?: { plan: TeamLoginPlan; spaces: ClientSpace[] };
  github?: { plan: DeploySetupPlan; root: string };
}

/**
 * After a tenant admin connected: offers the team login, and with `withGitHub` the GitHub
 * integration, confirms everything at once, and runs it. False when there was nothing to offer
 * or the person stopped.
 */
export async function offerTenantSetup(
  session: Session,
  refreshAll: () => Promise<void>,
  forgeVersion: string,
  withGitHub: boolean,
  /** The admin's context. The active one, when a new one was just connected. */
  adminContext?: string,
): Promise<boolean> {
  let teamPlan: TeamLoginPlan;
  let github: Choice["github"] | string | WrongFolderError | undefined;
  try {
    [teamPlan, github] = await withProgress("Checking what you can set up", async () => {
      const plan = await planTeamLogin(session.cli(), adminContext);
      return [plan, withGitHub ? await planGitHub(session, plan) : undefined] as const;
    });
  } catch (error) {
    if (withGitHub) {
      session.showError(error);
    } else if (!(error instanceof NotTenantAdminError)) {
      // Most people are not admins, and connecting worked.
      session.log(`Could not check what to set up: ${errorText(error)}`);
    }
    return false;
  }

  if (github instanceof WrongFolderError) {
    if (!(await askForRightFolder(github.message, github.help, true))) {
      return false;
    }
    github = undefined;
  }

  const choice = await (github ? choose(teamPlan, github) : chooseTeamLogin(teamPlan));
  if (!choice || !(await confirm(teamPlan, choice))) {
    return false;
  }
  await runSetup(session, refreshAll, forgeVersion, teamPlan, choice, typeof github === "string" ? github : undefined);
  return true;
}

/** The plan for the open folder, or why GitHub cannot be set up from here. */
async function planGitHub(
  session: Session,
  { contextName }: TeamLoginPlan,
): Promise<{ plan: DeploySetupPlan; root: string } | WrongFolderError | string> {
  const root = workspaceRoot();
  if (!root) {
    return "No folder is open.";
  }
  try {
    return { plan: await planDeploySetup(session.cli(), root, undefined, contextName), root };
  } catch (error) {
    if (error instanceof WrongFolderError) {
      return error;
    }
    const help = error instanceof GitHubAccessError ? githubHelp(error)?.text : undefined;
    return [errorText(error), help].filter(Boolean).join(" ");
  }
}

/** For a context without GitHub, where the team login is the only thing to add. */
async function chooseTeamLogin(plan: TeamLoginPlan): Promise<Choice | undefined> {
  const { existingClient } = plan;
  const create = {
    label: existingClient ? "Create One More Secret for the Team Login" : "Create the Team Login",
    description: existingClient ? "" : "Recommended",
    detail: existingClient
      ? "This tenant already has a team login. The other secrets keep working."
      : "One login that everyone who works on the apps shares. Your private sheets stay out of downloads.",
    create: true,
  };
  const keep = {
    label: "Use Only My API Key",
    description: "",
    detail: "This computer is connected as your own user",
    create: false,
  };
  const picked = await vscode.window.showQuickPick(existingClient ? [keep, create] : [create, keep], {
    title: "Create Context",
    placeHolder: "You are a tenant admin, so you can create a login for the team",
    ignoreFocusOut: true,
  });
  const spaces = picked?.create ? await pickSpaces(plan) : undefined;
  return spaces && { team: { plan, spaces } };
}

async function choose(teamPlan: TeamLoginPlan, github: NonNullable<Choice["github"]> | string): Promise<Choice | undefined> {
  const { existingClient } = teamPlan;
  const items: Array<vscode.QuickPickItem & { part: "team" | "github" }> = [
    {
      label: "Team login",
      detail: existingClient
        ? "This tenant already has one. Choose it to create one more secret for it."
        : "One login that everyone who works on the apps shares",
      picked: !existingClient,
      part: "team",
    },
  ];
  if (typeof github === "object") {
    const connected = isConnected(github.plan);
    const { existingClient: client } = github.plan;
    const ownClient = client && client.name !== SHARED_CLIENT_NAME;
    items.push({
      label: `GitHub integration for ${github.plan.repository.name}`,
      detail: ownClient
        ? "This repository has a client of its own. Moves it to the team login, so that you can free a license."
        : connected
        ? "This repository already has the secrets. Choose it to replace them."
        : "Uses the same login to deploy the apps when you merge to main",
      picked: !connected || Boolean(ownClient),
      part: "github",
    });
  }
  if (typeof github === "string") {
    // The list has no room for the reason, and a notification without a button is cut to one line.
    void vscode.window.showInformationMessage(`The GitHub integration is not available: ${github}`, "OK");
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: "Create Both",
    placeHolder: "Choose what to set up, or press Escape to stop",
    canPickMany: true,
    ignoreFocusOut: true,
  });
  const parts = picked?.map(({ part }) => part) ?? [];
  const choice: Choice = {};
  if (parts.includes("github") && typeof github === "object") {
    choice.github = github;
  }
  if (parts.includes("team")) {
    const spaces = await pickSpaces(teamPlan, choice.github?.plan.spaces.map(({ id }) => id));
    if (!spaces) {
      return undefined;
    }
    choice.team = { plan: teamPlan, spaces };
  }
  return choice.team || choice.github ? choice : undefined;
}

async function confirm({ tenantHost, contextName }: TeamLoginPlan, { team, github }: Choice): Promise<boolean> {
  const spaces = [...(team?.spaces ?? [])];
  for (const space of github?.plan.spaces ?? []) {
    const chosen = spaces.find(({ id }) => id === space.id);
    if (!space.roles.every((role) => chosen?.roles.includes(role))) {
      spaces.push(space);
    }
  }
  const qlik = [
    ...(team ? [describeLogin(team.plan)] : []),
    ...(github
      ? [team ? "Create a secret of its own for GitHub, for the same client." : describeClient(github.plan)]
      : []),
    ...spaces.map((space) => `Give it access to ${space.name}: ${roleLabels(space)}.`),
    ...(team ? ["Connect this computer with the team login."] : []),
  ];
  const warnings = github ? warningsFor(github.plan, team) : [];
  const answer = await vscode.window.showWarningMessage(
    `Set up ${tenantHost}?`,
    {
      modal: true,
      detail: [
        `Qlik Cloud (${contextName}):\n${bullets(qlik)}`,
        ...(github
          ? [
              `GitHub, ${github.plan.repository.name}:\n${bullets(
                gitHubSteps(github.plan, team ? SHARED_CLIENT_NAME : github.plan.clientName),
              )}`,
            ]
          : []),
        ...(team ? [SHARED_ACCESS] : []),
        ...(warnings.length > 0 ? [`Note:\n${bullets(warnings)}`] : []),
      ].join("\n\n"),
    },
    "Set Up",
  );
  return answer === "Set Up";
}

function warningsFor(plan: DeploySetupPlan, team: Choice["team"]): string[] {
  return deployWarnings(plan).filter((warning) => warning !== NO_APPS_WARNING || !team?.spaces.length);
}

async function runSetup(
  session: Session,
  refreshAll: () => Promise<void>,
  forgeVersion: string,
  { tenantHost, contextName: adminContext }: TeamLoginPlan,
  { team, github }: Choice,
  noGitHub: string | undefined,
): Promise<void> {
  const report = (show: (message: string) => void) => (message: string) => {
    session.log(`Setup: ${message}`);
    show(message);
  };
  const done: string[] = [];
  const problems: string[] = [];
  let login: string | undefined;
  let teamContextName: string | undefined;
  let url: string | undefined;

  if (team) {
    try {
      const result = await withProgress("Creating the team login", (show) =>
        runTeamLogin(session.cli(), team.plan, team.spaces, { onProgress: report(show) }),
      );
      ({ login, contextName: teamContextName } = result);
      problems.push(...result.problems);
      done.push(
        teamContextName
          ? `The team login is ready, and this computer uses it, as ${teamContextName}.`
          : "The team login is ready.",
      );
    } catch (error) {
      // GitHub would use the same client, so it would most likely fail too.
      session.showError(error);
      await refreshAll();
      return;
    }
  }
  if (github) {
    try {
      const plan = await withCurrentClient(session.cli(), github.plan);
      const result = await withProgress("Setting up GitHub deployment", (show) =>
        runDeploySetup(session.cli(), plan, { onProgress: report(show) }),
      );
      const workflow = await publishWorkflow(plan, github.root, forgeVersion);
      url = workflow.url;
      done.push(`${plan.repository.name} is connected. ${workflow.text}`);
      // Both parts check the license of the same client.
      problems.push(...result.problems, ...workflow.problems, ...warningsFor(plan, team));
    } catch (error) {
      problems.push(`${errorText(error)} To try again, switch to ${adminContext} and run Create GitHub Integration.`);
    }
  } else if (noGitHub) {
    done.push(`The GitHub integration is not set up: ${noGitHub}`);
  }
  await refreshAll();
  await showResult(session, tenantHost, { done, problems: [...new Set(problems)], login, url, teamContextName, adminContext });
}

async function showResult(
  session: Session,
  host: string,
  result: {
    done: string[];
    problems: string[];
    login?: string;
    url?: string;
    teamContextName?: string;
    adminContext: string;
  },
): Promise<void> {
  const { done, problems, login, url, teamContextName, adminContext } = result;
  const message = `${host} is set up.`;
  session.log([message, ...done, ...problems, ...(url ? [url] : [])].join("\n"));
  const detail = [
    ...done,
    ...(login ? HOW_TO_SHARE : []),
    ...(teamContextName
      ? [
          `Qlik Forge needs your API key only to change this setup. When you are done, you can delete the key in Qlik Cloud, in your profile's settings, and remove ${adminContext} with Switch Tenant.`,
        ]
      : []),
    ...(problems.length > 0 ? [`Needs your attention:\n${bullets(problems)}`] : []),
  ].join("\n\n");
  const show = problems.length > 0 ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  let choice = await show(message, { modal: true, detail }, ...(login ? [COPY_LOGIN] : []), ...(url ? [VIEW_PULL_REQUEST] : []));
  if (choice === COPY_LOGIN && login) {
    await vscode.env.clipboard.writeText(login);
    choice = await vscode.window.showInformationMessage(COPIED, ...(url ? [VIEW_PULL_REQUEST] : []));
  }
  if (choice === VIEW_PULL_REQUEST && url) {
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
