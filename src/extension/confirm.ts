import * as vscode from "vscode";
import { useContext } from "../core/catalog";
import { userMeArgs } from "../core/cli/commands";
import {
  buildAndRecord,
  compareScriptWithCloud,
  compareWithCloud,
  describeItem,
  filesToPush,
  overwrittenBy,
  pushScript,
  type CompareRequest,
  type ItemChange,
} from "../core/compare/cloud";
import { findTenantMismatch, tenantHost } from "../core/context/mismatch";
import { isOauthBotSubject, parseUserMe } from "../core/parsers/user";
import type { QlikApp } from "../core/types";
import { reviewChanges } from "./compare";
import { readConfig } from "./config";
import { localRoot } from "./paths";
import { run } from "./prompts";
import type { Session } from "./session";

export interface PushTarget {
  app: QlikApp;
  request: CompareRequest;
}

export async function confirmAndBuild(session: Session, target: PushTarget): Promise<void> {
  const { app, request } = target;
  const { publishSheets } = readConfig();
  const tenant = await readTenantName(session);
  const comparison = await run(session, `Checking ${app.name} against the cloud`, () =>
    compareWithCloud(session.cli(), request),
  );
  if (!comparison) {
    return;
  }
  const files = filesToPush(comparison.changes);
  if (files.length === 0) {
    await comparison.dispose();
    void vscode.window.showInformationMessage(
      `Nothing to build for ${app.name}. ${
        comparison.changes.length > 0
          ? "The only differences are ones Safe Build does not push. Use Compare with Cloud to see them, or Push Load Script for the script."
          : "It matches the cloud app."
      }`,
    );
    return;
  }

  const overwritten = overwrittenBy(comparison.changes, files);
  const buildLabel = overwritten.length > 0 ? "Overwrite Cloud Changes" : "Build";
  const choice = await vscode.window.showWarningMessage(
    `Safe Build ${app.name} to ${tenant}?`,
    { modal: true, detail: buildSummary(comparison.changes, files, overwritten) },
    "Review Changes",
    buildLabel,
  );
  if (choice === "Review Changes") {
    await reviewChanges(app.name, request, comparison);
    return;
  }
  await comparison.dispose();
  if (choice !== buildLabel || !(await isStillTenant(session, tenant))) {
    return;
  }
  await run(session, `Safe build: ${app.name}`, async () => {
    const result = await buildAndRecord(session.cli(), { ...request, files, publishSheets });
    const published =
      result.publishedSheetIds.length > 0
        ? ` Published ${result.publishedSheetIds.length} sheet(s).`
        : "";
    void vscode.window.showInformationMessage(`Built ${app.name} in ${tenant}.${published}`);
  });
}

export async function confirmAndPushScript(session: Session, target: PushTarget): Promise<void> {
  const { app, request } = target;
  if (vscode.workspace.textDocuments.some((doc) => doc.isDirty && doc.uri.fsPath === request.scriptPath)) {
    session.showError(new Error("Save the load script before you push it."));
    return;
  }
  const tenant = await readTenantName(session);
  const comparison = await run(session, `Checking the load script of ${app.name}`, () =>
    compareScriptWithCloud(session.cli(), request),
  );
  if (!comparison) {
    return;
  }
  const [change] = comparison.changes;
  if (!change) {
    await comparison.dispose();
    void vscode.window.showInformationMessage(`The load script of ${app.name} already matches the cloud app.`);
    return;
  }
  const pushLabel = change.cloudChanged ? "Overwrite Cloud Script" : "Push";
  const warning = change.cloudChanged
    ? "The script in the cloud changed since your last download, and will be overwritten.\n\n"
    : "";
  const choice = await vscode.window.showWarningMessage(
    `Push the load script to ${app.name} in ${tenant}?`,
    {
      modal: true,
      detail: `${warning}This replaces the whole script. The data does not change until the app reloads.`,
    },
    "Review Changes",
    pushLabel,
  );
  if (choice === "Review Changes") {
    await reviewChanges(app.name, request, comparison);
    return;
  }
  await comparison.dispose();
  if (choice !== pushLabel || !(await isStillTenant(session, tenant))) {
    return;
  }
  const pushed = await run(session, `Push load script: ${app.name}`, async () => {
    await pushScript(session.cli(), request);
    return true;
  });
  if (!pushed) {
    return;
  }
  const next = await vscode.window.showInformationMessage(
    `Pushed the load script to ${app.name} in ${tenant}.`,
    "Reload App",
  );
  if (next === "Reload App") {
    await vscode.commands.executeCommand("qlikForge.reloadApp", { app });
  }
}

export function tenantName(session: Session): string {
  return session.tenant()?.name ?? "Qlik Cloud";
}

async function readTenantName(session: Session): Promise<string> {
  await session.loadContexts().catch(() => undefined);
  return tenantName(session);
}

/**
 * Asks before working in one tenant with a folder downloaded from another.
 * Folders from before tenants were recorded are not questioned.
 */
export async function confirmFolderTenant(
  session: Session,
  refreshAll: () => Promise<void>,
  appId?: string,
  canContinue = true,
): Promise<boolean> {
  const active = await readTenantName(session);
  const root = localRoot();
  const recorded = root ? await findTenantMismatch(root, tenantHost(session.tenant()), appId) : [];
  if (recorded.length === 0) {
    return true;
  }
  const match = session.contexts().find((context) => recorded.includes(tenantHost(context) ?? ""));
  const switchLabel = match ? `Switch to ${match.name}` : undefined;
  const continueLabel = canContinue ? `Continue in ${active}` : "Open Another Folder";
  const choice = await vscode.window.showWarningMessage(
    `This folder belongs to another tenant.${canContinue ? ` Continue in ${active}?` : ""}`,
    {
      modal: true,
      detail: `The apps in ${root} were downloaded from ${recorded.join(", ")}. The active tenant is ${active}.`,
    },
    ...(switchLabel ? [switchLabel] : []),
    continueLabel,
  );
  if (match && choice === switchLabel) {
    await run(session, `Switching to ${match.name}`, () => useContext(session.cli(), match.name));
    await refreshAll();
    void vscode.window.showInformationMessage(`Switched to ${match.name}. Run the command again.`);
    return false;
  }
  if (!canContinue) {
    if (choice === continueLabel) {
      await vscode.commands.executeCommand("vscode.openFolder");
    }
    return false;
  }
  return choice === continueLabel;
}

/** A terminal or another window can switch the active tenant while a confirmation is open. */
async function isStillTenant(session: Session, confirmed: string): Promise<boolean> {
  const current = await readTenantName(session);
  if (current === confirmed) {
    return true;
  }
  session.showError(
    new Error(`The active tenant changed from ${confirmed} to ${current}. Nothing was changed in Qlik Cloud.`),
  );
  return false;
}

function buildSummary(changes: ItemChange[], files: string[], overwritten: ItemChange[]): string {
  const pushed = changes.filter(
    (change) => change.localChanged && change.localFile && files.includes(change.localFile),
  );
  const sections = [`Your changes:\n${listItems(pushed)}`];
  if (overwritten.length > 0) {
    sections.unshift(
      `Changed in the cloud since your last download, and will be overwritten:\n${listItems(overwritten)}`,
    );
  }
  return sections.join("\n\n");
}

function listItems(items: ItemChange[]): string {
  const shown = items.slice(0, 12).map((item) => `• ${describeItem(item)}`);
  if (items.length > shown.length) {
    shown.push(`and ${items.length - shown.length} more`);
  }
  return shown.join("\n");
}

/** A sandbox is in the personal space of whoever is signed in, and nobody can open a bot's. */
export async function confirmBotSandbox(session: Session): Promise<boolean> {
  const user = await session
    .cli()
    .run(userMeArgs(), { timeoutMs: 20_000 })
    .then(({ stdout }) => parseUserMe(stdout))
    .catch(() => undefined);
  if (!isOauthBotSubject(user?.subject)) {
    return true;
  }
  const choice = await vscode.window.showWarningMessage(
    "Nobody can open this sandbox in Qlik Cloud.",
    {
      modal: true,
      detail:
        "You are connected with a team login, so the sandbox goes to the personal space of its bot user. The build and reload still show whether they work. To look at the app yourself, connect with a personal API key first.",
    },
    "Test Anyway",
  );
  return choice === "Test Anyway";
}
