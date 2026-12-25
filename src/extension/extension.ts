import { delimiter } from "node:path";
import * as vscode from "vscode";
import { writeLaunchers } from "../core/agents/launcher";
import { AppChecks } from "./checks";
import { registerCommands } from "./commands";
import { disposeComparisons } from "./compare";
import { readConfig } from "./config";
import { Session } from "./session";
import { AutomationsProvider } from "./views/automationsProvider";
import { ContextsProvider } from "./views/contextsProvider";
import { DataProductsProvider, refreshDataProductsCapability } from "./views/dataProductsProvider";
import { LocalFilesProvider } from "./views/localFilesProvider";
import { SpacesAppsProvider } from "./views/spacesAppsProvider";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel("Qlik Forge");
  const session = new Session(output);
  const contextsProvider = new ContextsProvider(session);
  const spacesAppsProvider = new SpacesAppsProvider(session);
  const localFilesProvider = new LocalFilesProvider();
  const automationsProvider = new AutomationsProvider(session);
  const checks = new AppChecks(session);
  const dataProductsProvider = new DataProductsProvider(session);

  const refreshAll = async (): Promise<void> => {
    await session.refreshCliState();
    await refreshDataProductsCapability(session);
    contextsProvider.refresh();
    spacesAppsProvider.refresh();
    localFilesProvider.refresh();
    automationsProvider.refresh();
    dataProductsProvider.refresh();
  };

  context.subscriptions.push(
    output,
    checks,
    vscode.window.registerTreeDataProvider("qlikForge.contexts", contextsProvider),
    vscode.window.registerTreeDataProvider("qlikForge.spacesApps", spacesAppsProvider),
    localFilesProvider,
    vscode.window.registerTreeDataProvider("qlikForge.localFiles", localFilesProvider),
    vscode.window.registerTreeDataProvider("qlikForge.automations", automationsProvider),
    vscode.window.registerTreeDataProvider("qlikForge.dataProducts", dataProductsProvider),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("qlikForge")) {
        checks.restart();
        void refreshAll();
      }
    }),
  );

  checks.restart();
  await installCommandLine(context, session);
  registerCommands(context, { session, refreshAll });
  await vscode.commands.executeCommand("setContext", "qlikForge.hasDataProducts", false);
  await refreshAll();
}

/** Makes qlik-forge available to agents: in new terminals by name, and elsewhere in ~/.qlik-forge/bin. */
async function installCommandLine(context: vscode.ExtensionContext, session: Session): Promise<void> {
  try {
    const directory = await writeLaunchers({
      runtime: process.execPath,
      cliScript: context.asAbsolutePath("dist/cli.js"),
      qlikPath: readConfig().cliPath,
    });
    const environment = context.environmentVariableCollection;
    environment.description = "Adds the `qlik-forge` command";
    environment.append("PATH", `${delimiter}${directory}`);
  } catch (error) {
    session.log(`Could not install the qlik-forge command: ${String(error)}`);
  }
}

export function deactivate(): Promise<void> {
  return disposeComparisons();
}
