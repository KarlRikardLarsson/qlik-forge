import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import {
  describeItem,
  type CloudComparison,
  type CompareRequest,
  type ItemChange,
} from "../core/compare/cloud";

const openComparisons = new Set<CloudComparison>();

/** Lists the differences and opens a diff for each one picked. The list stays open until dismissed. */
export async function reviewChanges(
  appName: string,
  request: CompareRequest,
  comparison: CloudComparison,
): Promise<void> {
  if (comparison.changes.length === 0) {
    await comparison.dispose();
    void vscode.window.showInformationMessage(`${appName} matches the cloud app.`);
    return;
  }
  // Open diff editors read the cloud copy, so it is removed when the extension stops.
  openComparisons.add(comparison);
  const missing = join(comparison.cloudSrcDir, "..", "missing");
  await writeFile(missing, "");

  const picker = vscode.window.createQuickPick<vscode.QuickPickItem & { change: ItemChange }>();
  picker.title = `${appName}: local and cloud differences`;
  picker.placeholder = "Select an item to see the cloud version next to yours";
  picker.ignoreFocusOut = true;
  picker.items = comparison.changes.map((change) => ({
    label: describeItem(change),
    description: describeChange(change),
    change,
  }));
  picker.onDidAccept(() => {
    const change = picker.selectedItems[0]?.change;
    if (!change) {
      return;
    }
    const cloud = pathOf(change.cloudFile, comparison.cloudSrcDir, comparison.cloudScriptPath);
    const local = pathOf(change.localFile, request.srcDir, request.scriptPath);
    void vscode.commands.executeCommand(
      "vscode.diff",
      vscode.Uri.file(cloud ?? missing),
      vscode.Uri.file(local ?? missing),
      `${change.title} (cloud ↔ local)`,
      { preserveFocus: true, preview: true },
    );
  });
  return new Promise((resolve) => {
    picker.onDidHide(() => {
      picker.dispose();
      resolve();
    });
    picker.show();
  });
}

export async function disposeComparisons(): Promise<void> {
  await Promise.all([...openComparisons].map((comparison) => comparison.dispose()));
  openComparisons.clear();
}

function describeChange(change: ItemChange): string {
  if (change.localFile === undefined) {
    return change.localChanged ? "deleted locally, still in the cloud" : "only in the cloud";
  }
  if (change.cloudFile === undefined) {
    return change.cloudChanged ? "deleted in the cloud" : "new, not in the cloud yet";
  }
  if (change.localChanged && change.cloudChanged) {
    return "changed locally and in the cloud";
  }
  return change.cloudChanged ? "changed in the cloud" : "changed locally";
}

function pathOf(file: string | undefined, srcDir: string, scriptPath: string): string | undefined {
  if (file === undefined) {
    return undefined;
  }
  return file === "" ? scriptPath : join(srcDir, file);
}
