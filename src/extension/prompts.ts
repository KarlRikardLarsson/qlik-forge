import * as vscode from "vscode";
import { formatBatchSummary } from "../core/batch/apps";
import { listSpacesWithApps } from "../core/catalog";
import type { ConnectTenantRequest } from "../core/context/connect";
import { parseTeamLogin, teamContext } from "../core/context/teamLogin";
import { defaultContextNameFromTenantUrl, normalizeContextName, normalizeTenantUrl } from "../core/context/tenant";
import type { BatchSummary, QlikApp, QlikContext } from "../core/types";
import { downloadedApps, findAppForPath } from "./paths";
import type { Session } from "./session";

type Report = (message: string, increment?: number) => void;

/** Shows progress while the task runs, and an error when it fails. Returns undefined after an error. */
export async function run<T>(
  session: Session,
  title: string,
  task: (report: Report) => Promise<T>,
): Promise<T | undefined> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, async (progress) => {
    try {
      return await task((message, increment) => progress.report({ message, increment }));
    } catch (error) {
      session.showError(error);
      return undefined;
    }
  });
}

/** Downloads several items, and tells how many succeeded. */
export async function runBatch(
  session: Session,
  title: string,
  task: (onProgress: (item: string | { name: string }, index: number, total: number) => void) => Promise<BatchSummary>,
): Promise<void> {
  const summary = await run(session, title, (report) =>
    task((item, index, total) =>
      report(`${typeof item === "string" ? item : item.name} (${index + 1}/${total})`, 100 / total),
    ),
  );
  if (summary) {
    const message = formatBatchSummary(title, summary);
    session.log(message);
    void vscode.window.showInformationMessage(message.split("\n")[0]);
  }
}

/** Lets the user choose an item by name. The list opens at once and fills when the items arrive. */
export async function pick<T extends { name: string; id: string }>(
  session: Session,
  title: string,
  items: Promise<T[]>,
  describe: (item: T) => string = (item) => item.id,
): Promise<T | undefined> {
  try {
    const choices = items.then((list) =>
      list.map((item) => ({ label: item.name, description: describe(item), item })),
    );
    return (await vscode.window.showQuickPick(choices, { title, matchOnDescription: true }))?.item;
  } catch (error) {
    session.showError(error);
    return undefined;
  }
}

/** An app in the active tenant. */
export async function pickCloudApp(
  session: Session,
  title: string,
): Promise<{ app: QlikApp; managed: boolean } | undefined> {
  const apps = listSpacesWithApps(session.cli()).then((spaces) =>
    spaces.flatMap((space) => space.apps.map((app) => ({ id: app.id, name: app.name, app, space }))),
  );
  const picked = await pick(session, title, apps, ({ space }) => space.name);
  return picked && { app: picked.app, managed: picked.space.type.toLowerCase() === "managed" };
}

/** A downloaded app. The one in the active editor comes first. */
export async function pickLocalApp(session: Session, title: string): Promise<QlikApp | undefined> {
  const apps = [...(await downloadedApps()).values()];
  if (apps.length === 0) {
    session.showError(new Error("No downloaded apps in this folder. Run Download App first."));
    return undefined;
  }
  const path = vscode.window.activeTextEditor?.document.uri.fsPath;
  const open = path ? (await findAppForPath(path))?.id : undefined;
  apps.sort((left, right) => Number(right.id === open) - Number(left.id === open));
  return pick(session, title, Promise.resolve(apps));
}

type TenantChoice = { action: "switch" | "remove"; name: string } | { action: "connect" };

/** The tenants, each with a button to remove it. */
export function pickTenant(contexts: QlikContext[]): Promise<TenantChoice | undefined> {
  const remove: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("trash"), tooltip: "Remove Tenant" };
  const picker = vscode.window.createQuickPick<vscode.QuickPickItem & { name?: string }>();
  picker.title = "Switch Tenant";
  picker.placeholder = "Choose the tenant to work in";
  picker.matchOnDetail = true;
  picker.items = [
    ...contexts.map(({ name, server, current }) => ({
      label: `${current ? "$(check)" : "$(cloud)"} ${name}`,
      description: current ? "active" : "",
      detail: server,
      buttons: [remove],
      name,
    })),
    { label: "$(add) Connect another tenant..." },
  ];
  return new Promise((resolve) => {
    const choose = (choice: TenantChoice): void => {
      resolve(choice);
      picker.hide();
    };
    picker.onDidAccept(() => {
      const [item] = picker.selectedItems;
      if (item) {
        choose(item.name ? { action: "switch", name: item.name } : { action: "connect" });
      }
    });
    picker.onDidTriggerItemButton(({ item }) => item.name && choose({ action: "remove", name: item.name }));
    picker.onDidHide(() => {
      resolve(undefined);
      picker.dispose();
    });
    picker.show();
  });
}

/** Asks for each part of a new tenant connection. Undefined when the user stops. */
export async function promptConnectTenant(contexts: QlikContext[]): Promise<ConnectTenantRequest | undefined> {
  const title = "Connect Tenant";
  const ask = (
    prompt: string,
    check: (value: string) => unknown,
    options: vscode.InputBoxOptions = {},
  ): Thenable<string | undefined> =>
    vscode.window.showInputBox({
      title,
      prompt,
      ignoreFocusOut: true,
      validateInput: (value) => {
        try {
          check(value);
          return undefined;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
      ...options,
    });
  const required = (what: string) => (value: string): void => {
    if (!value.trim()) {
      throw new Error(`${what} is required.`);
    }
  };

  const auth = await vscode.window.showQuickPick(
    [
      {
        label: "Team Login",
        description: "Recommended",
        detail: "Paste the line that an admin gave you. Your private sheets stay out of downloads.",
        method: "team",
      },
      {
        label: "Personal API Key",
        detail: "Acts as your own user. A tenant admin can set up the team login and GitHub deploys right after.",
        method: "api-key",
      },
      {
        label: "OAuth M2M Client",
        description: "Client ID + Client Secret",
        detail: "Uses a machine-to-machine OAuth client that you already have",
        method: "oauth",
      },
    ],
    { title, placeHolder: "Choose how to sign in", ignoreFocusOut: true },
  );
  if (!auth) {
    return undefined;
  }
  if (auth.method === "team") {
    const line = await ask("Team login: the tenant's URL, client ID, and secret on one line", parseTeamLogin, {
      password: true,
    });
    if (!line) {
      return undefined;
    }
    const login = parseTeamLogin(line);
    const context = teamContext(contexts, { ...login, tenantHost: new URL(login.tenantUrl).host });
    return { ...login, ...context, authMethod: "oauth" };
  }

  const url = await ask("Tenant URL, for example https://my-tenant.eu.qlikcloud.com", normalizeTenantUrl, {
    placeHolder: "https://my-tenant.eu.qlikcloud.com",
  });
  if (!url) {
    return undefined;
  }
  const tenantUrl = normalizeTenantUrl(url);
  const names = contexts.map((context) => context.name);
  const suggested = defaultContextNameFromTenantUrl(tenantUrl);
  // Only a name that is taken needs an answer.
  const name = names.includes(suggested)
    ? (
        await ask(
          `You already have a context named ${suggested}. Name for the new one`,
          (value) => {
            if (names.includes(normalizeContextName(value))) {
              throw new Error(`You already have a context named ${value.trim()}.`);
            }
          },
          { value: `${suggested}-2` },
        )
      )?.trim()
    : suggested;
  if (!name) {
    return undefined;
  }
  if (auth.method === "api-key") {
    const apiKey = await askApiKey(title, tenantUrl);
    return apiKey ? { name, tenantUrl, authMethod: "api-key", apiKey } : undefined;
  }
  const clientId = await ask("OAuth client ID", required("Client ID"));
  const clientSecret =
    clientId && (await ask("OAuth client secret", required("Client secret"), { password: true }));
  return clientSecret ? { name, tenantUrl, authMethod: "oauth", clientId, clientSecret } : undefined;
}

/** Asks for an API key, with a button that opens the tenant to create one. */
function askApiKey(title: string, tenantUrl: string): Promise<string | undefined> {
  const input = vscode.window.createInputBox();
  input.title = title;
  input.prompt =
    "Paste an API key. To create one, open the tenant with the button above, click your profile icon, then Settings, API keys, and Generate new key.";
  input.password = true;
  input.ignoreFocusOut = true;
  input.buttons = [{ iconPath: new vscode.ThemeIcon("link-external"), tooltip: "Open Tenant" }];
  return new Promise((resolve) => {
    input.onDidTriggerButton(() => void vscode.env.openExternal(vscode.Uri.parse(new URL(tenantUrl).origin)));
    input.onDidChangeValue(() => (input.validationMessage = undefined));
    input.onDidAccept(() => {
      const key = input.value.trim();
      if (!key) {
        input.validationMessage = "API key is required.";
        return;
      }
      resolve(key);
      input.hide();
    });
    input.onDidHide(() => {
      resolve(undefined);
      input.dispose();
    });
    input.show();
  });
}
