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
import { askForRightFolder, WITHOUT_GITHUB } from "./adminContext";
import {
  deployWarnings,
  describeClient,
  gitHubSteps,
  publishWorkflow,
  secretsPage,
  VIEW_PULL_REQUEST,
  VIEW_SECRETS,
} from "./deploySetup";
import { withGitHub } from "./gitHubAccess";
import { workspaceRoot } from "./paths";
import { bullets, withProgress } from "./progress";
import type { Session } from "./session";
import { COPIED, COPY_LOGIN, describeLogin, HOW_TO_SHARE, pickSpaces, SHARED_ACCESS } from "./teamLogin";

const RETRY = "Try GitHub Again";

/** What the admin chose. Without `team` or `github`, that part is left alone. */
interface Choice {
  team?: { plan: TeamLoginPlan; spaces: ClientSpace[] };
  github?: { plan: DeploySetupPlan; root: string };
}

/** Whether GitHub is part of the setup. "skipped" when the person asked for it, and then went on without it. */
export type GitHubPart = "included" | "skipped" | "not-offered";

/**
 * After a tenant admin connected: offers the team login, and includes the GitHub integration when
 * asked to. Confirms everything at once, and runs it. False when there was nothing to offer or the
 * person stopped.
 */
export async function offerTenantSetup(
  session: Session,
  refreshAll: () => Promise<void>,
  forgeVersion: string,
  gitHubPart: GitHubPart,
  /** The admin's context. The active one, when a new one was just connected. */
  adminContext?: string,
): Promise<boolean> {
  let teamPlan: TeamLoginPlan;
  try {
    teamPlan = await withProgress("Checking what you can set up", () => planTeamLogin(session.cli(), adminContext));
  } catch (error) {
    if (gitHubPart !== "not-offered") {
      await showStopped(session, errorText(error));
    } else if (!(error instanceof NotTenantAdminError)) {
      // Most people are not admins, and connecting worked.
      session.log(`Could not check what to set up: ${errorText(error)}`);
    }
    return false;
  }

  const planned = gitHubPart === "included" ? await planGitHub(session, teamPlan) : "skipped";
  if (!planned) {
    return false;
  }
  const github = planned === "skipped" ? undefined : planned;
  const choice = await choose(teamPlan, github, gitHubPart === "not-offered" ? "Create Context" : "Create Both");
  if (!choice || !(await confirm(teamPlan, choice))) {
    return false;
  }
  await runSetup(session, refreshAll, forgeVersion, teamPlan, choice, gitHubPart !== "not-offered");
  return true;
}

async function showStopped(session: Session, reason: string): Promise<void> {
  session.log(`The setup stopped: ${reason}`);
  await vscode.window.showErrorMessage("The setup stopped.", {
    modal: true,
    detail: `${reason}\n\nThe team login and the GitHub integration are not set up.`,
  });
}

/** The plan for the open folder. "skipped" when the person chose to go on without GitHub, and undefined when they stopped. */
async function planGitHub(
  session: Session,
  { contextName }: TeamLoginPlan,
): Promise<NonNullable<Choice["github"]> | "skipped" | undefined> {
  try {
    const planned = await withGitHub(session, workspaceRoot(), WITHOUT_GITHUB, async (root) => ({
      plan: await planDeploySetup(session.cli(), root, undefined, contextName),
      root,
    }));
    return typeof planned === "object" ? planned.value : planned;
  } catch (error) {
    if (error instanceof WrongFolderError) {
      return (await askForRightFolder(error.message, error.help, true)) ? "skipped" : undefined;
    }
    await showStopped(session, errorText(error));
    return undefined;
  }
}

/** GitHub is always part of the choice when it was planned. A team login that exists can stay as it is. */
async function choose(plan: TeamLoginPlan, github: Choice["github"], title: string): Promise<Choice | undefined> {
  const { existingClient } = plan;
  const create = {
    label: existingClient ? "Create One More Secret for the Team Login" : "Create the Team Login",
    description: existingClient ? "" : "Recommended",
    detail: existingClient
      ? "This tenant already has a team login. This connects your computer with it. The other secrets keep working."
      : "One login that everyone who works on the apps shares. Your private sheets stay out of downloads.",
    create: true,
  };
  const keep = {
    label: github ? "Set Up Only GitHub" : "Use Only My API Key",
    description: "",
    detail: github ? "This tenant already has a team login, which GitHub uses too" : "This computer is connected as your own user",
    create: false,
  };
  let team = true;
  if (existingClient || !github) {
    const picked = await vscode.window.showQuickPick(existingClient ? [keep, create] : [create, keep], {
      title,
      placeHolder: existingClient
        ? "This tenant already has a team login"
        : "You are a tenant admin, so you can create a login for the team",
      ignoreFocusOut: true,
    });
    if (!picked) {
      return undefined;
    }
    team = picked.create;
  }
  if (!team) {
    return github && { github };
  }
  const spaces = await pickSpaces(plan, github?.plan.spaces.map(({ id }) => id));
  return spaces && { team: { plan, spaces }, github };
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

interface GitHubResult {
  isDone: boolean;
  text: string;
  problems: string[];
  /** Pages on GitHub, by the button that opens them. */
  links: Record<string, string>;
}

async function runSetup(
  session: Session,
  refreshAll: () => Promise<void>,
  forgeVersion: string,
  teamPlan: TeamLoginPlan,
  { team, github }: Choice,
  /** Whether to say that GitHub was left out. */
  mentionsGitHub: boolean,
): Promise<void> {
  const report = (show: (message: string) => void) => (message: string) => {
    session.log(`Setup: ${message}`);
    show(message);
  };
  const lines: string[] = [];
  const problems: string[] = [];
  let login: string | undefined;
  let usesTeamLogin = false;

  if (team) {
    try {
      const result = await withProgress("Creating the team login", (show) =>
        runTeamLogin(session.cli(), team.plan, team.spaces, { onProgress: report(show) }),
      );
      ({ login } = result);
      problems.push(...result.problems);
      lines.push(`Team login: done.${result.contextName ? ` This computer uses it, as ${result.contextName}.` : ""}`);
      lines.push(...HOW_TO_SHARE);
      usesTeamLogin = Boolean(result.contextName);
    } catch (error) {
      // GitHub would use the same client, so it would most likely fail too.
      await refreshAll();
      if (github) {
        session.log(`The setup stopped: ${errorText(error)}`);
        await vscode.window.showErrorMessage("The setup stopped.", {
          modal: true,
          detail: `Team login: not done. ${errorText(error)}\n\nGitHub integration: not started. Run Create Both again to do both.`,
        });
      } else {
        session.showError(error);
      }
      return;
    }
  }

  const connect = async ({ plan: planned, root }: NonNullable<Choice["github"]>): Promise<GitHubResult> => {
    const links = { [VIEW_SECRETS]: secretsPage(planned) };
    try {
      const plan = await withCurrentClient(session.cli(), planned);
      const result = await withProgress("Setting up GitHub deployment", (show) =>
        runDeploySetup(session.cli(), plan, { onProgress: report(show) }),
      );
      const { text, url, problems: unfinished } = await publishWorkflow(plan, root, forgeVersion);
      return {
        isDone: true,
        text: `${unfinished.length > 0 ? "the secrets are saved, but not the workflow." : "done."} ${plan.repository.name} is connected. ${text}`,
        // Both parts check the license of the same client.
        problems: [...result.problems, ...unfinished, ...warningsFor(plan, team)],
        links: { ...(url ? { [VIEW_PULL_REQUEST]: url } : {}), ...links },
      };
    } catch (error) {
      return { isDone: false, text: `not done. ${errorText(error)}`, problems: [], links };
    }
  };

  let result = github && (await connect(github));
  await refreshAll();
  let retry = false;
  do {
    if (retry) {
      const planned = await planGitHub(session, teamPlan);
      result = typeof planned === "object" ? await connect(planned) : result;
    }
    const gitHubText = result?.text ?? "not done, as you chose. Run Create GitHub Integration when you want it.";
    retry = await showResult(session, {
      message: !result && mentionsGitHub
        ? `${teamPlan.tenantHost} is set up, without GitHub.`
        : result && !result.isDone
          ? "GitHub is not connected yet."
          : `${teamPlan.tenantHost} is set up.`,
      lines: [
        ...(result || mentionsGitHub ? [`GitHub integration: ${gitHubText}`] : []),
        ...lines,
        // Trying GitHub again needs the key.
        ...(usesTeamLogin && result?.isDone !== false
          ? [
              `Qlik Forge needs your API key only to change this setup. When you are done, you can delete the key in Qlik Cloud, in your profile's settings, and remove ${teamPlan.contextName} with Switch Tenant.`,
            ]
          : []),
      ],
      problems: [...new Set([...problems, ...(result?.problems ?? [])])],
      login,
      links: result?.links ?? {},
      canRetry: result?.isDone === false,
    });
  } while (retry);
}

/** Stays until the person closes it, so that each button can be used. True to try GitHub again. */
async function showResult(
  session: Session,
  result: {
    message: string;
    lines: string[];
    problems: string[];
    login?: string;
    links: Record<string, string>;
    canRetry: boolean;
  },
): Promise<boolean> {
  const { message, lines, problems, login, links, canRetry } = result;
  session.log([message, ...lines, ...problems, ...Object.values(links)].join("\n"));
  const detail = [...lines, ...(problems.length > 0 ? [`Needs your attention:\n${bullets(problems)}`] : [])];
  const show =
    problems.length > 0 || canRetry ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  let buttons = [...(canRetry ? [RETRY] : []), ...(login ? [COPY_LOGIN] : []), ...Object.keys(links)];
  let isCopied = false;
  while (buttons.length > 0) {
    const choice = await show(
      message,
      { modal: true, detail: [...(isCopied ? [COPIED] : []), ...detail].join("\n\n") },
      ...buttons,
    );
    if (!choice || choice === RETRY) {
      return choice === RETRY;
    }
    if (choice === COPY_LOGIN && login) {
      await vscode.env.clipboard.writeText(login);
      isCopied = true;
    } else if (links[choice]) {
      await vscode.env.openExternal(vscode.Uri.parse(links[choice]));
    }
    buttons = buttons.filter((button) => button !== choice);
  }
  if (isCopied) {
    void vscode.window.showInformationMessage(COPIED);
  }
  return false;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
