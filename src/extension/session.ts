import * as vscode from "vscode";
import { listContexts } from "../core/catalog";
import { pinContext } from "../core/cloud/oauthClient";
import { findCli } from "../core/cli/detect";
import { QlikCliRunner } from "../core/cli/runner";
import { readFolderTenant, resolveFolderContext, writeFolderTenant, type FolderTenantBinding } from "../core/context/binding";
import { errorMessage, HypersmithError, ReloadFailedError } from "../core/errors";
import type { CliExecutor, QlikContext } from "../core/types";
import { readConfig } from "./config";
import { localRoot } from "./paths";

export class Session {
  private runner: QlikCliRunner;
  private cliAvailable = false;
  private knownContexts: QlikContext[] = [];
  private binding: FolderTenantBinding | undefined;
  private missingBoundContext = false;

  constructor(private readonly output: vscode.OutputChannel) {
    this.runner = new QlikCliRunner(readConfig().cliPath);
  }

  cli(): CliExecutor {
    const name = this.tenant()?.name;
    return name && this.binding ? pinContext(this.runner, name) : this.runner;
  }

  contexts(): QlikContext[] {
    return this.knownContexts;
  }

  /** The folder's tenant when the folder is bound, otherwise the global current context. */
  tenant(): QlikContext | undefined {
    if (this.binding) {
      return resolveFolderContext(this.binding, this.knownContexts);
    }
    return this.knownContexts.find((context) => context.current);
  }

  folderBinding(): FolderTenantBinding | undefined {
    return this.binding;
  }

  /** True when the open folder names a tenant that this computer cannot use yet. */
  needsFolderConnect(): boolean {
    return this.missingBoundContext;
  }

  async bindFolder(binding: FolderTenantBinding): Promise<void> {
    const root = localRoot();
    if (!root) {
      return;
    }
    await writeFolderTenant(root, binding);
    this.binding = binding;
    this.missingBoundContext = false;
  }

  /**
   * Reads the contexts from qlik-cli. The active one is shared with terminals and
   * other windows, so it can change without this extension.
   */
  async loadContexts(): Promise<void> {
    this.knownContexts = this.cliAvailable ? await listContexts(this.runner) : [];
    const root = localRoot();
    this.binding = root ? await readFolderTenant(root) : undefined;
    const matched = this.binding ? resolveFolderContext(this.binding, this.knownContexts) : undefined;
    if (root && this.binding && matched && matched.name !== this.binding.context) {
      this.binding = { tenantUrl: this.binding.tenantUrl, context: matched.name };
      await writeFolderTenant(root, this.binding);
    }
    this.missingBoundContext = Boolean(this.binding && !matched);
    await vscode.commands.executeCommand(
      "setContext",
      "hypersmith.noContexts",
      this.cliAvailable && this.knownContexts.length === 0,
    );
  }

  async refreshCliState(): Promise<void> {
    const config = readConfig();
    this.runner = new QlikCliRunner(config.cliPath);
    const path = await findCli(config.cliPath);
    this.cliAvailable = path !== undefined;
    await vscode.commands.executeCommand("setContext", "hypersmith.cliMissing", !path);
    this.output.appendLine(path ? `qlik-cli found at ${path}` : `qlik-cli not found at "${config.cliPath}"`);
    if (path) {
      // Only for the log, so nothing waits for it.
      void this.runner.run(["version"], { timeoutMs: 8000 }).then(
        ({ stdout }) => this.output.appendLine(`qlik-cli version: ${stdout.trim().split(/\r?\n/)[0]}`),
        () => undefined,
      );
    }
  }

  async isCliAvailable(): Promise<boolean> {
    return this.cliAvailable;
  }

  log(message: string): void {
    this.output.appendLine(message);
  }

  /** Set by the extension so a 401 starts the Renew flow instead of a raw error. */
  renewOnUnauthorized?: (error: unknown) => Promise<boolean>;

  showError(error: unknown): void {
    if (this.renewOnUnauthorized) {
      void this.renewOnUnauthorized(error).then((handled) => {
        if (!handled) {
          this.showErrorNow(error);
        }
      });
      return;
    }
    this.showErrorNow(error);
  }

  private showErrorNow(error: unknown): void {
    if (error instanceof ReloadFailedError) {
      this.output.appendLine([error.summary, ...error.logLines].join("\n"));
      void vscode.window.showErrorMessage(error.summary, "Show Log").then((choice) => {
        if (choice) {
          this.output.show();
        }
      });
      return;
    }
    const message = errorMessage(error);
    this.output.appendLine(message);
    if (error instanceof HypersmithError) {
      void vscode.window.showErrorMessage(message);
      return;
    }
    void vscode.window.showErrorMessage(`Hypersmith: ${message}`);
  }
}
