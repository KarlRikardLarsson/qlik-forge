import * as vscode from "vscode";
import { useContext } from "../core/catalog";
import { connectTenant } from "../core/context/connect";
import { findAdminContexts, type AdminContexts } from "../core/context/adminContext";
import { askApiKey, freeContextName, run } from "./prompts";
import type { Session } from "./session";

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
    const found = await run(session, "Checking your login", () => findAdminContexts(session.cli()));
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
    placeHolder: `${active} is ${isClient ? "a team login" : "not a tenant admin's login"}, so it cannot create OAuth clients`,
    ignoreFocusOut: true,
  });
  return picked?.choice;
}

/** Connects with a key for the task, and then goes back to the context that was active. */
async function withNewKey(
  session: Session,
  refreshAll: () => Promise<void>,
  title: string,
  { active }: AdminContexts,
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
  if (session.tenant()?.name === name) {
    await run(session, `Switching back to ${active}`, () => useContext(session.cli(), active));
  }
  await refreshAll();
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
