import * as vscode from "vscode";
import { formatBatchSummary } from "../core/batch/apps";
import { listSpacesWithApps } from "../core/catalog";
import type { ConnectTenantRequest } from "../core/context/connect";
import { defaultContextNameFromTenantUrl, normalizeContextName, normalizeTenantUrl } from "../core/context/tenant";
import { errorMessage } from "../core/errors";
import type { BatchSummary, QlikApp, QlikContext } from "../core/types";
import { downloadedApps, findAppForPath } from "./paths";
import type { Session } from "./session";

export const AS_YOURSELF = "Connect as Yourself";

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

type TenantChoice = { action: "switch" | "remove"; name: string } | { action: "connect" } | { action: "as-yourself" };

/** What earlier versions called the contexts of the login that a team shared. */
const TEAM_CONTEXT = /-team(-\d+)?$/;

/** The tenants, each with a button to remove it. */
export function pickTenant(contexts: QlikContext[]): Promise<TenantChoice | undefined> {
  const remove: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("trash"), tooltip: "Remove Tenant" };
  const picker = vscode.window.createQuickPick<vscode.QuickPickItem & { name?: string; asYourself?: boolean }>();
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
    ...(contexts.some(({ name, current }) => current && TEAM_CONTEXT.test(name))
      ? [{ label: `$(account) ${AS_YOURSELF}...`, detail: "Instead of the login that the team shared", asYourself: true }]
      : []),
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
        choose(item.name ? { action: "switch", name: item.name } : { action: item.asYourself ? "as-yourself" : "connect" });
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

  let method: "api-key" | "oauth" = "api-key";
  let url: string | undefined;
  if (adminOnly) {
    url = await ask(
      "You need to be a tenant admin, and to paste an API key in the next step. Tenant URL, for example https://my-tenant.eu.qlikcloud.com",
      normalizeTenantUrl,
      { placeHolder: "https://my-tenant.eu.qlikcloud.com" },
    );
  } else {
    const asked = await askTenantUrl(title);
    if (!asked) {
      return undefined;
    }
    url = asked.url;
    method = asked.method;
  }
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

/** Asks for the tenant URL. Personal API key is the default; Client ID and Secret is the Advanced button. */
function askTenantUrl(title: string): Promise<{ url: string; method: "api-key" | "oauth" } | undefined> {
  const input = vscode.window.createInputBox();
  input.title = title;
  input.prompt = "Tenant URL, for example https://my-tenant.eu.qlikcloud.com";
  input.placeholder = "https://my-tenant.eu.qlikcloud.com";
  input.ignoreFocusOut = true;
  input.buttons = [{ iconPath: new vscode.ThemeIcon("settings-gear"), tooltip: "Client ID and Secret" }];
  return new Promise((resolve) => {
    const finish = (method: "api-key" | "oauth") => {
      try {
        resolve({ url: normalizeTenantUrl(input.value), method });
        input.hide();
      } catch (error) {
        input.validationMessage = errorMessage(error);
      }
    };
    input.onDidTriggerButton(() => finish("oauth"));
    input.onDidChangeValue(() => (input.validationMessage = undefined));
    input.onDidAccept(() => finish("api-key"));
    input.onDidHide(() => {
      resolve(undefined);
      input.dispose();
    });
    input.show();
  });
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
