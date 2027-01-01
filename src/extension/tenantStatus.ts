import * as vscode from "vscode";
import { findTenantMismatch, tenantHost } from "../core/context/mismatch";
import { downloadedApps, localRoot } from "./paths";
import type { Session } from "./session";

/** Shows the active tenant and the open folder, in the status bar and above the list of spaces. */
export class TenantStatus implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    "hypersmith.tenant",
    vscode.StatusBarAlignment.Left,
    50,
  );

  constructor(
    private readonly session: Session,
    private readonly view: Pick<vscode.TreeView<unknown>, "message">,
  ) {
    this.item.name = "Hypersmith Tenant";
  }

  async update(): Promise<void> {
    const root = localRoot();
    await vscode.commands.executeCommand(
      "setContext",
      "hypersmith.hasDownloads",
      (await downloadedApps()).size > 0,
    );
    if (!(await this.session.isCliAvailable())) {
      this.view.message = undefined;
      this.item.hide();
      return;
    }

    const tenant = this.session.tenant();
    const connected = this.session.contexts().length > 0 || Boolean(this.session.folderBinding());
    const folder = root ? vscode.workspace.workspaceFolders?.[0]?.name : undefined;
    const mismatch = root ? await findTenantMismatch(root, tenantHost(tenant)) : [];

    const warning = mismatch.length
      ? `⚠ The apps in ${folder ?? "this folder"} were downloaded from ${mismatch.join(", ")}, but the active tenant is ${tenant?.name}.`
      : undefined;
    const place = [
      tenant ? `Tenant: ${tenant.name}` : "",
      folder ? `Folder: ${folder}` : "",
    ].filter(Boolean);
    // Not in the view title, where the toolbar buttons would cover it.
    this.view.message = warning ?? (tenant ? place.join("  ·  ") : undefined);
    this.item.text = [
      `$(cloud) ${tenant?.name ?? this.session.folderBinding()?.context ?? (connected ? "Choose tenant" : "Connect Tenant")}`,
      folder ? `$(folder) ${folder}` : "",
    ]
      .filter(Boolean)
      .join("  ");
    this.item.tooltip = [
      "Hypersmith",
      tenant ? `Active tenant: ${tenant.name}${tenant.server ? ` (${tenant.server})` : ""}` : "",
      folder ? `Open folder: ${root}` : "",
      warning ?? "",
      connected ? "Click to switch tenant" : "",
    ]
      .filter(Boolean)
      .join("\n");
    this.item.backgroundColor = mismatch.length
      ? new vscode.ThemeColor("statusBarItem.warningBackground")
      : undefined;
    this.item.command = connected ? "hypersmith.switchTenant" : "hypersmith.connectTenant";
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}
