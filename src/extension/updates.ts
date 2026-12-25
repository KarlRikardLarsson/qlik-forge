import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import { downloadRelease, isNewer, latestRelease, type Release } from "../core/update/release";
import { readConfig } from "./config";
import type { Session } from "./session";

const LAST_CHECK_KEY = "updates.lastCheck";
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Tells the user about new GitHub Releases, which VS Code does not do for packages installed from a file. */
export class Updates {
  private readonly current: string;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly session: Session,
  ) {
    this.current = (context.extension.packageJSON as { version: string }).version;
  }

  /** Runs at most once a day, and reports problems only in the output log. */
  async checkInBackground(): Promise<void> {
    const state = this.context.globalState;
    const lastCheck = state.get<number>(LAST_CHECK_KEY);
    if (
      !readConfig().updatesEnabled ||
      this.context.extensionMode !== vscode.ExtensionMode.Production ||
      Date.now() - (lastCheck ?? 0) < CHECK_INTERVAL_MS
    ) {
      return;
    }
    // Saved first, so that other windows opening now do not check too.
    await state.update(LAST_CHECK_KEY, Date.now());
    let release: Release;
    try {
      release = await latestRelease();
    } catch (error) {
      this.session.log(`Could not check for updates: ${String(error)}`);
      await state.update(LAST_CHECK_KEY, lastCheck);
      return;
    }
    if (isNewer(release.version, this.current)) {
      await this.offer(release);
    }
  }

  async checkNow(): Promise<void> {
    try {
      const release = await latestRelease();
      await this.context.globalState.update(LAST_CHECK_KEY, Date.now());
      if (isNewer(release.version, this.current)) {
        await this.offer(release);
      } else {
        void vscode.window.showInformationMessage(`Qlik Forge ${this.current} is the latest version.`);
      }
    } catch (error) {
      this.session.showError(error);
    }
  }

  private async offer(release: Release): Promise<void> {
    if (await this.isInstalled(release.version)) {
      await this.offerReload(release.version);
      return;
    }
    const choice = await vscode.window.showInformationMessage(
      `Qlik Forge ${release.version} is available. You have ${this.current}.`,
      "Update",
      "What's New",
    );
    if (choice === "What's New") {
      await vscode.env.openExternal(vscode.Uri.parse(release.pageUrl));
      await this.offer(release);
    } else if (choice === "Update") {
      await this.install(release);
    }
  }

  private async install(release: Release): Promise<void> {
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Updating Qlik Forge to ${release.version}` },
        async () => {
          // VS Code installs packages only from file: URIs, and the storage URI has its own scheme.
          const folder = vscode.Uri.file(this.context.globalStorageUri.fsPath);
          const file = vscode.Uri.joinPath(folder, `qlik-forge-${release.version}.vsix`);
          await vscode.workspace.fs.createDirectory(folder);
          await vscode.workspace.fs.writeFile(file, await downloadRelease(release));
          try {
            await vscode.commands.executeCommand("workbench.extensions.installExtension", file);
          } finally {
            await vscode.workspace.fs.delete(file);
          }
        },
      );
    } catch (error) {
      this.session.showError(error);
      return;
    }
    if (await this.isInstalled(release.version)) {
      await this.offerReload(release.version);
      return;
    }
    const choice = await vscode.window.showErrorMessage(
      `Qlik Forge ${release.version} was not installed. You still have ${this.current}.`,
      "Open Download Page",
    );
    if (choice) {
      await vscode.env.openExternal(vscode.Uri.parse(release.pageUrl));
    }
  }

  private async offerReload(version: string): Promise<void> {
    const choice = await vscode.window.showInformationMessage(
      `Qlik Forge ${version} is installed. Reload the window to use it.`,
      "Reload Window",
    );
    if (choice) {
      await vscode.commands.executeCommand("workbench.action.reloadWindow");
    }
  }

  /** Looks on disk, because VS Code reports the running version until the window is reloaded. */
  private async isInstalled(version: string): Promise<boolean> {
    const folder = join(dirname(this.context.extensionPath), `${this.context.extension.id}-${version}`);
    try {
      const manifest = JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as { version?: string };
      return manifest.version === version;
    } catch {
      return false;
    }
  }
}
