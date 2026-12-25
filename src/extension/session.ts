import * as vscode from "vscode";
import { detectCli } from "../core/cli/detect";
import { QlikCliRunner } from "../core/cli/runner";
import { QlikForgeError } from "../core/errors";
import { readConfig } from "./config";

export class Session {
  private runner: QlikCliRunner;
  private cliAvailable = false;

  constructor(private readonly output: vscode.OutputChannel) {
    this.runner = new QlikCliRunner(readConfig().cliPath);
  }

  cli(): QlikCliRunner {
    return this.runner;
  }

  async refreshCliState(): Promise<boolean> {
    const config = readConfig();
    this.runner = new QlikCliRunner(config.cliPath);
    const detection = await detectCli(config.cliPath);
    this.cliAvailable = detection.found;
    await vscode.commands.executeCommand("setContext", "qlikForge.cliMissing", !detection.found);
    if (detection.found) {
      this.output.appendLine(
        `qlik-cli found at ${detection.resolvedPath}${detection.version ? ` (${detection.version})` : ""}`,
      );
    } else {
      this.output.appendLine(`qlik-cli not found at "${config.cliPath}"`);
    }
    return detection.found;
  }

  async isCliAvailable(): Promise<boolean> {
    return this.cliAvailable;
  }

  log(message: string): void {
    this.output.appendLine(message);
  }

  showError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.output.appendLine(message);
    if (error instanceof QlikForgeError) {
      void vscode.window.showErrorMessage(message);
      return;
    }
    void vscode.window.showErrorMessage(`Qlik Forge: ${message}`);
  }
}
