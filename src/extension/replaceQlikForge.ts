import * as vscode from "vscode";
import type { Session } from "./session";

const OLD_EXTENSION_ID = "qlik-forge.qlik-forge";

/**
 * Hypersmith was called Qlik Forge before 0.23.0. The new name gives it a new id, so VS Code
 * installs it next to the old one instead of over it.
 */
export async function replaceQlikForge(session: Session): Promise<void> {
  if (!vscode.extensions.getExtension(OLD_EXTENSION_ID)) {
    return;
  }
  try {
    await vscode.commands.executeCommand("workbench.extensions.uninstallExtension", OLD_EXTENSION_ID);
  } catch (error) {
    session.log(`Could not uninstall ${OLD_EXTENSION_ID}: ${String(error)}`);
    void vscode.window.showWarningMessage(
      "Qlik Forge is now called Hypersmith. Uninstall the old Qlik Forge extension, so that you do not have both.",
    );
    return;
  }
  const choice = await vscode.window.showInformationMessage(
    "Qlik Forge is now called Hypersmith. Your settings and apps work as before. Reload the window to remove the old extension.",
    "Reload Window",
  );
  if (choice) {
    await vscode.commands.executeCommand("workbench.action.reloadWindow");
  }
}
