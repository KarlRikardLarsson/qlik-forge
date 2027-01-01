import * as vscode from "vscode";
import { useContext } from "../core/catalog";
import { connectTenant } from "../core/context/connect";
import { findAdminContexts, findPersonalContexts, type AdminContexts } from "../core/context/adminContext";
import { AS_YOURSELF, askApiKey, freeContextName, run } from "./prompts";
import type { Session } from "./session";

/** Not a possible name of a context. */
const NEW_KEY = "";
const OPEN_FOLDER = "Open Another Folder";
export const WITHOUT_GITHUB = "Continue Without GitHub";

/** Something that needs no admin, for the list of logins. */
export interface OtherWay {
  label: string;
  detail: string;
  run: () => Promise<void>;
}

/** Runs the task with the name of a context that can create OAuth clients in the active tenant. */
export type AsAdmin = (title: string, task: (contextName: string) => Promise<void>, others?: OtherWay[]) => Promise<void>;

/**
 * Uses the active context when it is a tenant admin's. Otherwise it says so, and offers the ones on
 * this computer that are, before it asks for a key. The active context changes only if the task does it.
 */
export function asAdmin(session: Session, refreshAll: () => Promise<void>): AsAdmin {
  return async (title, task, others = []) => {
    const found = await run(session, "Checking your login", () => findAdminContexts(session.cli(), session.tenant()?.name));
    if (!found) {
      return;
    }
    if (found.admins[0] === found.active) {
      await task(found.active);
      return;
    }
    const choice = await chooseLogin(title, found, others);
    if (choice?.action === "use") {
      await task(choice.name);
    } else if (choice?.action === "other") {
      await choice.way.run();
    } else if (choice) {
      await withNewKey(session, refreshAll, title, found, task);
    }
  };
}

type LoginChoice = { action: "use"; name: string } | { action: "key" } | { action: "other"; way: OtherWay };

async function chooseLogin(
  title: string,
  { active, host, admins, isClient }: AdminContexts,
  others: OtherWay[],
): Promise<LoginChoice | undefined> {
  const items: Array<vscode.QuickPickItem & { choice: LoginChoice }> = [
    ...admins.map((name) => ({
      label: `Use ${name}`,
      detail: "A tenant admin's login for the same tenant, already on this computer",
      choice: { action: "use" as const, name },
    })),
    {
      label: "Use an API Key",
      detail: `A tenant admin of ${host} creates one, and pastes it once`,
      choice: { action: "key" },
    },
    ...others.map((way) => ({ label: way.label, detail: way.detail, choice: { action: "other" as const, way } })),
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title,
    placeHolder: `${active} is ${isClient ? "an OAuth client's login" : "not a tenant admin's login"}, so it cannot create OAuth clients`,
    ignoreFocusOut: true,
  });
  return picked?.choice;
}

/** Connects with a key for the task. The folder binding stays on the tenant already in use. */
async function withNewKey(
  session: Session,
  refreshAll: () => Promise<void>,
  title: string,
  _found: AdminContexts,
  task: (contextName: string) => Promise<void>,
): Promise<void> {
  const tenantUrl = session.tenant()?.server;
  const apiKey = tenantUrl && (await askApiKey(title, tenantUrl));
  if (!apiKey) {
    return;
  }
  const name = freeContextName(tenantUrl, session.contexts());
  const connected = await run(session, `Connecting ${name}`, () =>
    connectTenant(session.cli(), { name, tenantUrl, authMethod: "api-key", apiKey }),
  );
  if (connected) {
    await task(name);
  }
  await session.loadContexts().catch(() => undefined);
  await refreshAll();
}

/**
 * True when the active login is a person's, also after this switched to one. Uses a login for the same
 * tenant that is on this computer, or asks for the person's own API key.
 */
export async function connectAsYourself(
  session: Session,
  refreshAll: () => Promise<void>,
  /** Says why, before anything changes. False to stop. */
  explain: () => Promise<boolean> = () => Promise.resolve(true),
): Promise<boolean> {
  const login = await run(session, "Checking your login", () =>
    findPersonalContexts(session.cli(), session.tenant()?.name),
  );
  if (!login) {
    return false;
  }
  if (!login.isClient) {
    return true;
  }
  if (!(await explain())) {
    return false;
  }
  const name = login.personal.length > 0 ? await choosePersonal(login.personal) : NEW_KEY;
  if (name === undefined) {
    return false;
  }
  if (name !== NEW_KEY) {
    const switched = await run(session, `Switching to ${name}`, async () => {
      const chosen = session.contexts().find((context) => context.name === name);
      if (chosen?.server) {
        await session.bindFolder({ tenantUrl: chosen.server, context: chosen.name });
        return true;
      }
      await useContext(session.cli(), name);
      return true;
    });
    await refreshAll();
    return switched === true;
  }
  const apiKey = await askApiKey(AS_YOURSELF, login.server);
  if (!apiKey) {
    return false;
  }
  await session.loadContexts().catch(() => undefined);
  const request = {
    name: freeContextName(login.server, session.contexts()),
    tenantUrl: login.server,
    authMethod: "api-key" as const,
    apiKey,
  };
  const connected = await run(session, `Connecting ${request.name}`, async () => {
    const result = await connectTenant(session.cli(), request);
    await session.bindFolder({ tenantUrl: request.tenantUrl, context: request.name });
    return result;
  });
  await refreshAll();
  return connected !== undefined;
}

async function choosePersonal(names: string[]): Promise<string | undefined> {
  const picked = await vscode.window.showQuickPick(
    [
      ...names.map((name) => ({ label: `Use ${name}`, detail: "Your own login, already on this computer", name })),
      { label: "Use an API Key", detail: "Create one in your profile in Qlik Cloud, and paste it once", name: NEW_KEY },
    ],
    { title: AS_YOURSELF, placeHolder: "Choose your own login", ignoreFocusOut: true },
  );
  return picked?.name;
}

/** Nothing was created. True when the person goes on without GitHub. */
export async function askForRightFolder(reason: string, help: string, canSkipGitHub: boolean): Promise<boolean> {
  const choice = await vscode.window.showWarningMessage(
    "This folder belongs to another tenant.",
    {
      modal: true,
      detail: [
        reason,
        "Nothing was changed on GitHub. Open the folder of the tenant that you are setting up, and run the command again.",
        ...(help ? [help] : []),
      ].join("\n\n"),
    },
    OPEN_FOLDER,
    ...(canSkipGitHub ? [WITHOUT_GITHUB] : []),
  );
  if (choice === OPEN_FOLDER) {
    await vscode.commands.executeCommand("vscode.openFolder");
  }
  return choice === WITHOUT_GITHUB;
}
