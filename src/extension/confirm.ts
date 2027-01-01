import { join } from "node:path";
import * as vscode from "vscode";
import { useContext } from "../core/catalog";
import { writeFolderTenant } from "../core/context/binding";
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
import type { QlikApp } from "../core/types";
import { connectAsYourself } from "./adminContext";
import { reviewChanges } from "./compare";
import { readConfig } from "./config";
import { localRoot } from "./paths";
import { AS_YOURSELF, run } from "./prompts";
import type { Session } from "./session";

export interface PushTarget {
  app: QlikApp;
  request: CompareRequest;
}

export async function confirmAndBuild(session: Session, target: PushTarget): Promise<boolean> {
  const { app, request } = target;
  const { publishSheets } = readConfig();
  const tenant = await readTenantName(session);
  const comparison = await run(session, `Checking ${app.name} against the cloud`, () =>
    compareWithCloud(session.cli(), request),
  );
  if (!comparison) {
    return false;
  }
  const files = filesToPush(comparison.changes);
  if (files.length === 0) {
    await comparison.dispose();
    const openFiles = "Open Files";
    const message =
      comparison.changes.length > 0
        ? `Nothing to test for ${app.name}. The only differences are ones Test in dev does not send. Use Compare with Cloud to see them, or Update Load Script for the script.`
        : `Nothing to test for ${app.name}. Edit a file, then Test in dev.`;
    void vscode.window.showInformationMessage(message, openFiles).then(async (choice) => {
      if (choice !== openFiles) {
        return;
      }
      const measures = join(request.srcDir, "measures.json");
      try {
        await vscode.window.showTextDocument(vscode.Uri.file(measures));
      } catch {
        await vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(request.srcDir));
      }
    });
    return false;
  }

  const overwritten = overwrittenBy(comparison.changes, files);
  const buildLabel = overwritten.length > 0 ? "Overwrite Cloud Changes" : "Build";
  const choice = await vscode.window.showWarningMessage(
    `Test in dev ${app.name} to ${tenant}?`,
    { modal: true, detail: buildSummary(comparison.changes, files, overwritten) },
    buildLabel,
    "Review Changes",
  );
  if (choice === "Review Changes") {
    await reviewChanges(app.name, request, comparison);
    const again = await vscode.window.showWarningMessage(
      `You reviewed the changes. Build ${app.name} to ${tenant} now?`,
      { modal: true, detail: buildSummary(comparison.changes, files, overwritten) },
      buildLabel,
      "Review Changes",
    );
    if (again === "Review Changes") {
      await reviewChanges(app.name, request, comparison);
      return false;
    }
    await comparison.dispose();
    if (again !== buildLabel || !(await isStillTenant(session, tenant))) {
      return false;
    }
  } else {
    await comparison.dispose();
    if (choice !== buildLabel || !(await isStillTenant(session, tenant))) {
      return false;
    }
  }
  const built = await run(session, `Test in dev: ${app.name}`, async () => {
    const result = await buildAndRecord(session.cli(), { ...request, files, publishSheets });
    const published =
      result.publishedSheetIds.length > 0
        ? ` Published ${result.publishedSheetIds.length} sheet(s).`
        : "";
    void vscode.window.showInformationMessage(`Tested ${app.name} in ${tenant}.${published}`);
    return true;
  });
  return built === true;
}

export async function confirmAndPushScript(session: Session, target: PushTarget): Promise<boolean> {
  const { app, request } = target;
  if (vscode.workspace.textDocuments.some((doc) => doc.isDirty && doc.uri.fsPath === request.scriptPath)) {
    session.showError(new Error("Save the load script before you send it."));
    return false;
  }
  const tenant = await readTenantName(session);
  const comparison = await run(session, `Checking the load script of ${app.name}`, () =>
    compareScriptWithCloud(session.cli(), request),
  );
  if (!comparison) {
    return false;
  }
  const [change] = comparison.changes;
  if (!change) {
    await comparison.dispose();
    void vscode.window.showInformationMessage(`The load script of ${app.name} already matches the cloud app.`);
    return false;
  }
  const pushLabel = change.cloudChanged ? "Overwrite Cloud Script" : "Send";
  const warning = change.cloudChanged
    ? "The script in the cloud changed since your last download, and will be overwritten.\n\n"
    : "";
  const choice = await vscode.window.showWarningMessage(
    `Send the load script to ${app.name} in ${tenant}?`,
    {
      modal: true,
      detail: `${warning}This replaces the whole script. The data does not change until the app reloads.`,
    },
    "Review Changes",
    pushLabel,
  );
  if (choice === "Review Changes") {
    await reviewChanges(app.name, request, comparison);
    return false;
  }
  await comparison.dispose();
  if (choice !== pushLabel || !(await isStillTenant(session, tenant))) {
    return false;
  }
  const pushed = await run(session, `Update load script: ${app.name}`, async () => {
    await pushScript(session.cli(), request);
    return true;
  });
  if (!pushed) {
    return false;
  }
  const next = await vscode.window.showInformationMessage(
    `Sent the load script to ${app.name} in ${tenant}.`,
    "Reload App",
  );
  if (next === "Reload App") {
    await vscode.commands.executeCommand("hypersmith.reloadApp", { app });
  }
  return true;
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
    await run(session, `Switching to ${match.name}`, async () => {
      const root = localRoot();
      if (root && match.server) {
        await writeFolderTenant(root, { tenantUrl: match.server, context: match.name });
        return;
      }
      await useContext(session.cli(), match.name);
    });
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
export function personalLoginForSandbox(session: Session, refreshAll: () => Promise<void>): Promise<boolean> {
  return connectAsYourself(session, refreshAll, async () => {
    const choice = await vscode.window.showWarningMessage(
      "Connect as yourself to test this app.",
      {
        modal: true,
        detail:
          "You are connected with the login that GitHub uses. A sandbox would land in the personal space of its bot user, where nobody can open it.\n\nWith your own login, the sandbox lands in your personal space.",
      },
      AS_YOURSELF,
    );
    return choice === AS_YOURSELF;
  });
}
