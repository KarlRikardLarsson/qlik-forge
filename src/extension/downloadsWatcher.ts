import * as vscode from "vscode";
import { MANIFEST_GLOBS } from "../core/layout/paths";
import { localRoot } from "./paths";

/** Calls back when downloaded apps appear in or disappear from the open folder. */
export class DownloadsWatcher implements vscode.Disposable {
  private watcher: vscode.FileSystemWatcher | undefined;
  private root: string | undefined;
  private pending: NodeJS.Timeout | undefined;

  constructor(private readonly onChange: () => void) {}

  /** Follows the open folder and the download directory setting. */
  update(): void {
    const root = localRoot();
    if (root === this.root) {
      return;
    }
    this.watcher?.dispose();
    this.watcher = undefined;
    this.root = root;
    if (!root) {
      return;
    }
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(root), `{apps/*/src/config.yml,${MANIFEST_GLOBS.join(",")}}`),
    );
    const changeSoon = (): void => {
      clearTimeout(this.pending);
      this.pending = setTimeout(this.onChange, 500);
    };
    this.watcher.onDidCreate(changeSoon);
    this.watcher.onDidChange(changeSoon);
    this.watcher.onDidDelete(changeSoon);
  }

  dispose(): void {
    clearTimeout(this.pending);
    this.watcher?.dispose();
  }
}
