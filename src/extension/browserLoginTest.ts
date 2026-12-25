import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { listApps, listSpaces } from "../core/catalog";
import { appUnbuildArgs } from "../core/cli/commands";
import { runChecked } from "../core/cli/runner";
import { acceptsMetadataDocument, logIn, loginOrigin, renew, type RegisteredClient, type Tokens } from "../core/cloud/browserLogin";
import { withToken } from "../core/cloud/tokenCli";
import { normalizeTenantUrl } from "../core/context/tenant";
import type { CliExecutor } from "../core/types";
import { sortPrivateSheets } from "../core/unbuild/privateSheets";
import type { Session } from "./session";

const TITLE = "Test Browser Login (Preview)";
const LOG_IN = "Log In";
const COPY = "Copy Result";

/** A preview of a login without a key: logs in as the person, and reads with qlik-cli. The report names no tenant, space, or app. */
export async function testBrowserLogin(session: Session): Promise<void> {
  const report: string[] = [];
  let passed = false;
  try {
    await session.loadContexts().catch(() => undefined);
    const url = await vscode.window.showInputBox({
      title: TITLE,
      prompt: "Tenant URL",
      value: session.tenant()?.server,
      placeHolder: "https://my-tenant.eu.qlikcloud.com",
      ignoreFocusOut: true,
    });
    if (!url?.trim()) {
      return;
    }
    const origin = loginOrigin(normalizeTenantUrl(url));
    const go = await vscode.window.showInformationMessage(
      `Log in to ${new URL(origin).host}?`,
      {
        modal: true,
        detail: [
          'This adds an app named "Qlik Forge (login test)" to the tenant. A tenant admin has to approve it, so log in as one.',
          "Qlik Cloud will ask you to approve access to your own account and content. This test only lists spaces and downloads one app to a temporary folder, which it deletes.",
          "The login is not kept. Your contexts and the open folder are not changed.",
        ].join("\n\n"),
      },
      LOG_IN,
    );
    if (go !== LOG_IN) {
      return;
    }

    const metadata = await acceptsMetadataDocument(origin);
    report.push(`Accepts a public app address: ${metadata === undefined ? "not stated" : metadata ? "yes" : "no"}`);
    const login = await progress("Log in and approve in your browser", (cancelled) =>
      logIn(origin, async (link) => vscode.env.openExternal(vscode.Uri.parse(link)), cancelled),
    );
    if (!login) {
      report.push("Stopped before the login finished");
    } else {
      report.push(`Logged in: yes (${login.client.secret ? "with" : "without"} a client secret)`);
      passed = await readWithLogin(session, origin, login, report);
    }
  } catch (error) {
    report.push(error instanceof Error ? error.message : String(error));
  }

  const message = passed ? "The browser login works." : "The browser login did not work all the way.";
  const text = [message, ...report].join("\n");
  session.log(text);
  const show = passed ? vscode.window.showInformationMessage : vscode.window.showWarningMessage;
  const cleanup = 'You can delete "Qlik Forge (login test)" in Qlik Cloud under Administration > OAuth.';
  if ((await show(message, { modal: true, detail: `${report.join("\n")}\n\n${cleanup}` }, COPY)) === COPY) {
    await vscode.env.clipboard.writeText(text);
  }
}

async function readWithLogin(
  session: Session,
  origin: string,
  { client, tokens }: { client: RegisteredClient; tokens: Tokens },
  report: string[],
): Promise<boolean> {
  let { access } = tokens;
  if (tokens.refresh) {
    try {
      ({ access } = await renew(origin, client, tokens.refresh));
      report.push("Stays logged in: yes");
    } catch (error) {
      report.push(`Stays logged in: no. ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    report.push("Stays logged in: no, the tenant gave no refresh token");
  }

  return withToken(session.cli(), origin, access, async (cli, folder) => {
    const [spaces, apps] = await progress("Listing spaces and apps", () => Promise.all([listSpaces(cli), listApps(cli)]));
    report.push(`Spaces: ${spaces.length}`, `Apps: ${apps.length}`);
    const names = new Map(spaces.map(({ id, name }) => [id, name]));
    const picked = await vscode.window.showQuickPick(
      apps.map((app) => ({ label: app.name, description: names.get(app.spaceId ?? "") ?? "Personal", id: app.id })),
      { title: TITLE, placeHolder: "Choose an app to download as a test", ignoreFocusOut: true },
    );
    if (!picked) {
      report.push("Downloaded an app: not tried");
      return false;
    }
    const { files, privateSheets } = await progress("Downloading the app", () => download(cli, picked.id, folder));
    report.push(`Downloaded an app: ${files > 0 ? "yes" : "no"}, ${files} files`, `Private sheets left out: ${privateSheets}`);
    return files > 0;
  });
}

/** Without a user, every unpublished sheet counts as private, also the person's own. */
async function download(cli: CliExecutor, appId: string, folder: string): Promise<{ files: number; privateSheets: number }> {
  const src = join(folder, "src");
  await mkdir(src);
  await runChecked(cli, "qlik app unbuild", appUnbuildArgs(appId, src), 180_000);
  const moves = await sortPrivateSheets({
    objectsDir: join(src, "objects"),
    otherPrivateDir: join(folder, "other-private"),
    cliPrivateDir: join(folder, "cli-private"),
    user: undefined,
  });
  const entries = await readdir(src, { recursive: true, withFileTypes: true });
  return { files: entries.filter((entry) => entry.isFile()).length, privateSheets: moves.length };
}

function progress<T>(title: string, task: (cancelled: AbortSignal) => Promise<T>): Thenable<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: true },
    (_progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      return task(controller.signal);
    },
  );
}
