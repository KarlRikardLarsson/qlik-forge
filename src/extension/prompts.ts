import * as vscode from "vscode";
import { formatBatchSummary } from "../core/batch/apps";
import { listSpacesWithApps } from "../core/catalog";
import type { ConnectTenantRequest } from "../core/context/connect";
import { parseTeamLogin, teamContext } from "../core/context/teamLogin";
import { defaultContextNameFromTenantUrl, normalizeContextName, normalizeTenantUrl } from "../core/context/tenant";
import { errorMessage } from "../core/errors";
import type { BatchSummary, QlikApp, QlikContext } from "../core/types";
import { downloadedApps, findAppForPath } from "./paths";
import type { Session } from "./session";

const OAUTH_CLIENT_HELP =
  "https://help.qlik.com/en-US/cloud-services/Subsystems/Hub/Content/Sense_Hub/Admin/mc-create-oauth-client.htm";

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
    { label: "$(add) Create Context..." },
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

/**
 * Asks for each part of a new tenant connection. Undefined when the user stops.
 * With `adminOnly`, it asks for an API key at once, because no other login can be an admin's.
 */
export async function promptConnectTenant(
  contexts: QlikContext[],
  title: string,
  adminOnly: boolean,
  /** Says whether to go on with this tenant, before the person enters a key. */
  acceptTenant: (tenantUrl: string) => Promise<boolean>,
): Promise<ConnectTenantRequest | undefined> {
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
          return errorMessage(error);
        }
      },
      ...options,
    });
  const required = (what: string) => (value: string): void => {
    if (!value.trim()) {
      throw new Error(`${what} is required.`);
    }
  };

  let method = adminOnly ? "api-key" : await askAuthMethod(title);
  if (method === "none") {
    method = await explainFirstLogin();
  }
  if (!method) {
    return undefined;
  }
  if (method === "team") {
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

  const url = await ask(
    `${adminOnly ? "You need to be a tenant admin, and to paste an API key in the next step. " : ""}Tenant URL, for example https://my-tenant.eu.qlikcloud.com`, normalizeTenantUrl, {
    placeHolder: "https://my-tenant.eu.qlikcloud.com",
  });
  if (!url) {
    return undefined;
  }
  const tenantUrl = normalizeTenantUrl(url);
  if (!(await acceptTenant(tenantUrl))) {
    return undefined;
  }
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
          { value: freeContextName(tenantUrl, contexts) },
        )
      )?.trim()
    : suggested;
  if (!name) {
    return undefined;
  }
  if (method === "api-key") {
    const apiKey = await askApiKey(title, tenantUrl);
    return apiKey ? { name, tenantUrl, authMethod: "api-key", apiKey } : undefined;
  }
  const clientId = await ask("OAuth client ID", required("Client ID"));
  const clientSecret =
    clientId && (await ask("OAuth client secret", required("Client secret"), { password: true }));
  return clientSecret ? { name, tenantUrl, authMethod: "oauth", clientId, clientSecret } : undefined;
}

async function askAuthMethod(title: string): Promise<"team" | "api-key" | "oauth" | "none" | undefined> {
  const auth = await vscode.window.showQuickPick(
    [
      {
        label: "Team Login",
        description: "Recommended",
        detail: "Paste the line that an admin gave you. Your private sheets stay out of downloads.",
        method: "team" as const,
      },
      {
        label: "Client ID and Secret",
        detail: "For a machine-to-machine (M2M) OAuth client that you already have in Qlik Cloud",
        method: "oauth" as const,
      },
      {
        label: "Personal API Key",
        detail: "Your own user. A tenant admin can then let Qlik Forge create a client ID and secret.",
        method: "api-key" as const,
      },
      {
        label: "I Have None of These",
        detail: "Shows how to get a client ID and secret",
        method: "none" as const,
      },
    ],
    { title, placeHolder: "Choose how to sign in", ignoreFocusOut: true },
  );
  return auth?.method;
}

/** For someone without any login. Continues with an API key, or opens Qlik's instructions. */
async function explainFirstLogin(): Promise<"api-key" | undefined> {
  const useKey = "Use an API Key";
  const instructions = "Open Qlik's Instructions";
  const choice = await vscode.window.showInformationMessage(
    "How to get a client ID and secret",
    {
      modal: true,
      detail: [
        "Only a tenant admin can create them. If you are not one, ask an admin for the team login.",
        "Let Qlik Forge do it: you paste an API key once. Qlik Forge then creates the client, and uses its ID and secret from then on. You can delete the key afterwards.",
        "Or by hand: in Qlik Cloud, open Administration > OAuth and create a client of the type Web. Allow machine-to-machine (M2M), and set the consent method to Trusted. Then run Create Context again and choose Client ID and Secret.",
      ].join("\n\n"),
    },
    useKey,
    instructions,
  );
  if (choice === instructions) {
    await vscode.env.openExternal(vscode.Uri.parse(OAUTH_CLIENT_HELP));
  }
  return choice === useKey ? "api-key" : undefined;
}

/** A name for a new context, after the tenant. */
export function freeContextName(tenantUrl: string, contexts: QlikContext[]): string {
  const base = defaultContextNameFromTenantUrl(tenantUrl);
  for (let next = 1; ; next += 1) {
    const name = next === 1 ? base : `${base}-${next}`;
    if (!contexts.some((context) => context.name === name)) {
      return name;
    }
  }
}

/** The connected tenant, or another one. Undefined when the user stops. */
export async function pickTenantToSetUp(
  title: string,
  { name, server }: QlikContext,
): Promise<"connected" | "another" | undefined> {
  const picked = await vscode.window.showQuickPick(
    [
      {
        label: `Use the Connected Tenant (${name})`,
        detail: [server, "Uses the login that you already have"].filter(Boolean).join(" · "),
        choice: "connected" as const,
      },
      {
        label: "Connect Another Tenant",
        detail: "Asks for the tenant and how to sign in",
        choice: "another" as const,
      },
    ],
    { title, placeHolder: "Choose the tenant", ignoreFocusOut: true },
  );
  return picked?.choice;
}

/** Asks for an API key, with a button that opens the tenant to create one. */
export function askApiKey(title: string, tenantUrl: string): Promise<string | undefined> {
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
