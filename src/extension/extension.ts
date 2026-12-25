import { delimiter } from "node:path";
import * as vscode from "vscode";
import { writeLaunchers } from "../core/agents/launcher";
import { testBrowserLogin } from "./browserLoginTest";
import { AppChecks } from "./checks";
import { registerCommands } from "./commands";
import { disposeComparisons } from "./compare";
import { readConfig } from "./config";
import { Session } from "./session";
import { DownloadsWatcher } from "./downloadsWatcher";
import { TenantStatus } from "./tenantStatus";
import { Updates } from "./updates";
import { AutomationsProvider } from "./views/automationsProvider";
import { DataProductsProvider, hasDataProducts } from "./views/dataProductsProvider";
import { SpacesAppsProvider } from "./views/spacesAppsProvider";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel("Qlik Forge");
  const session = new Session(output);
  const checks = new AppChecks(session);
  const spacesAppsProvider = new SpacesAppsProvider(session, (srcDir) => checks.problems(srcDir));
  const automationsProvider = new AutomationsProvider(session);
  const dataProductsProvider = new DataProductsProvider(session);

  const spacesView = vscode.window.createTreeView("qlikForge.spacesApps", {
    treeDataProvider: spacesAppsProvider,
  });
  const tenantStatus = new TenantStatus(session, spacesView);

  const updates = new Updates(context, session);

  const downloads = new DownloadsWatcher(() => {
    spacesAppsProvider.refreshDownloaded();
    void tenantStatus.update();
  });

  let refreshes = 0;
  const refreshAll = async (): Promise<void> => {
    refreshes += 1;
    const current = refreshes;
    downloads.update();
    await session.refreshCliState();
    await session.loadContexts().catch((error: unknown) => session.showError(error));
    await tenantStatus.update();
    spacesAppsProvider.refresh();
    automationsProvider.refresh();
    // Several calls to Qlik Cloud, only to decide whether to show one section, so nothing waits for them.
    void hasDataProducts(session).then(async (available) => {
      if (current === refreshes) {
        await vscode.commands.executeCommand("setContext", "qlikForge.hasDataProducts", available);
        dataProductsProvider.refresh();
      }
    });
  };

  /** Another window or a terminal may have switched the active context. */
  const checkTenant = async (): Promise<void> => {
    const before = session.tenant()?.name;
    await session.loadContexts().catch(() => undefined);
    if (session.tenant()?.name !== before) {
      await refreshAll();
    }
  };

  context.subscriptions.push(
    output,
    checks,
    checks.onDidChange(() => spacesAppsProvider.refreshDownloaded()),
    spacesView,
    tenantStatus,
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        void checkTenant();
      }
    }),
    downloads,
    vscode.commands.registerCommand("qlikForge.testBrowserLogin", () => testBrowserLogin(session)),
    vscode.commands.registerCommand("qlikForge.checkForUpdates", () => updates.checkNow()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void refreshAll()),
    // VS Code remembers which sections are open by view id. These ids are newer than 0.10.0,
    // where the sections started open, so that they start collapsed for everyone.
    vscode.window.registerTreeDataProvider("qlikForge.automationList", automationsProvider),
    vscode.window.registerTreeDataProvider("qlikForge.dataProductList", dataProductsProvider),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("qlikForge")) {
        checks.restart();
        void refreshAll();
      }
    }),
  );

  checks.restart();
  void updates.checkInBackground();
  registerCommands(context, { session, refreshAll });
  await vscode.commands.executeCommand("setContext", "qlikForge.hasDataProducts", false);
  await Promise.all([installCommandLine(context, session), refreshAll()]);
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
