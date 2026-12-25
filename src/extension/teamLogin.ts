import * as vscode from "vscode";
import { roleLabels, SHARED_CLIENT_NAME, type ClientSpace } from "../core/cloud/oauthClient";
import { planTeamLogin, runTeamLogin, type TeamLoginPlan } from "../core/context/teamLogin";
import { bullets } from "./deploySetup";
import { run } from "./prompts";
import type { Session } from "./session";

const TITLE = "Create Team Login";
export const COPY_LOGIN = "Copy Team Login";
export const COPIED = "Copied the team login. Save it in the team's password manager.";
export const HOW_TO_SHARE = [
  "Copy the team login now and save it in the team's password manager. It holds the secret, which cannot be shown again. Do not send it in a chat or save it in git.",
  "Colleagues run Create Context, choose Team Login, and paste it.",
];

/**
 * Lets a tenant admin create the login that the team shares. It creates access to a tenant,
 * so a person confirms it in a dialog, and the qlik-forge command line does not offer it.
 */
export async function createTeamLogin(
  session: Session,
  refreshAll: () => Promise<void>,
  adminContext: string,
): Promise<void> {
  const plan = await run(session, "Checking Qlik Cloud", () => planTeamLogin(session.cli(), adminContext));
  if (!plan) {
    return;
  }
  const spacesOnly = plan.existingClient ? await askWhatToDo(plan) : false;
  if (spacesOnly === undefined) {
    return;
  }
  const spaces = await pickSpaces(plan);
  if (!spaces || (spacesOnly && spaces.length === 0) || !(await confirm(plan, spaces, spacesOnly))) {
    return;
  }

  const result = await run(session, TITLE, (report) =>
    runTeamLogin(session.cli(), plan, spaces, {
      spacesOnly,
      onProgress: (message) => {
        session.log(`Team login: ${message}`);
        report(message);
      },
    }),
  );
  if (!result) {
    return;
  }
  const { login, contextName, problems } = result;
  if (contextName) {
    await refreshAll();
  }
  const attention = problems.length > 0 ? [`Needs your attention:\n${bullets(problems)}`] : [];
  session.log([`Team login for ${plan.tenantHost}`, ...problems].join("\n"));
  if (!login) {
    const message = `"${SHARED_CLIENT_NAME}" is in the spaces you chose.`;
    void (problems.length > 0
      ? vscode.window.showWarningMessage("Some spaces need your attention.", {
          modal: true,
          detail: attention.join(""),
        })
      : vscode.window.showInformationMessage(message));
    return;
  }

  const choice = await vscode.window.showInformationMessage(
    `The team login for ${plan.tenantHost} is ready.`,
    {
      modal: true,
      detail: [
        ...(contextName ? [`This computer now uses it, as ${contextName}.`] : []),
        ...HOW_TO_SHARE,
        ...attention,
      ].join("\n\n"),
    },
    COPY_LOGIN,
  );
  if (choice === COPY_LOGIN) {
    await vscode.env.clipboard.writeText(login);
    void vscode.window.showInformationMessage(COPIED);
  }
}

/** Whether to only add spaces. Undefined when the person stops. */
async function askWhatToDo({ existingClient }: TeamLoginPlan): Promise<boolean | undefined> {
  const secrets = existingClient?.secretHints.length ?? 0;
  const choice = await vscode.window.showQuickPick(
    [
      { label: "Add It to More Spaces", detail: "Everyone keeps the login they have", spacesOnly: true },
      {
        label: "Create a New Secret",
        detail: `For a login that got lost. The other secrets keep working. ${secrets} of 5 are in use.`,
        spacesOnly: false,
      },
    ],
    { title: TITLE, placeHolder: "This tenant already has a team login", ignoreFocusOut: true },
  );
  return choice?.spacesOnly;
}

export async function pickSpaces(
  { spaces }: TeamLoginPlan,
  preselected: string[] = [],
): Promise<ClientSpace[] | undefined> {
  const picked = await vscode.window.showQuickPick(
    spaces.map((space) => ({ label: space.name, description: roleLabels(space), picked: preselected.includes(space.id), space })),
    {
      title: TITLE,
      placeHolder: "Choose the spaces the team works in. The login cannot see any other.",
      canPickMany: true,
      ignoreFocusOut: true,
      matchOnDescription: true,
    },
  );
  return picked?.map(({ space }) => space);
}

async function confirm(plan: TeamLoginPlan, spaces: ClientSpace[], spacesOnly: boolean): Promise<boolean> {
  const steps = [
    ...(spacesOnly ? [] : [describeLogin(plan)]),
    ...spaces.map((space) => `Give it access to ${space.name}: ${roleLabels(space)}.`),
    ...(spacesOnly ? [] : ["Connect this computer with it."]),
  ];
  const button = spacesOnly ? "Add" : "Create";
  const choice = await vscode.window.showWarningMessage(
    `${spacesOnly ? "Add the team login to spaces" : "Create a team login"} in ${plan.tenantHost}?`,
    {
      modal: true,
      detail: [
        `As ${plan.contextName}:\n${bullets(steps)}`,
        SHARED_ACCESS,
      ].join("\n\n"),
    },
    button,
  );
  return choice === button;
}

export const SHARED_ACCESS =
  "Everyone with the login has this access, and Qlik Cloud shows their changes as made by the bot user.";

export function describeLogin({ existingClient }: TeamLoginPlan): string {
  return existingClient
    ? `Create a new secret for the OAuth client "${SHARED_CLIENT_NAME}". The other secrets keep working.`
    : `Create the trusted OAuth client "${SHARED_CLIENT_NAME}". Its bot user takes one Professional license.`;
}
