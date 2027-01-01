import { delimiter } from "node:path";
import * as vscode from "vscode";
import { writeLaunchers } from "../core/agents/launcher";
import { AppChecks } from "./checks";
import { registerCommands } from "./commands";
import { offerRenewOnUnauthorized, remindIfExpiring } from "./keyExpiry";
import { disposeComparisons } from "./compare";
import { LEGACY_SECTION, readConfig } from "./config";
import { replaceQlikForge } from "./replaceQlikForge";
import { readGitHubRepoName } from "../core/review/status";
import { gitHubSignedIn } from "./githubSession";
import { localRoot } from "./paths";
import { Session } from "./session";
import { DownloadsWatcher } from "./downloadsWatcher";
import { TenantStatus } from "./tenantStatus";
import { Updates } from "./updates";
import { AutomationsProvider } from "./views/automationsProvider";
import { DataProductsProvider, hasDataProducts } from "./views/dataProductsProvider";
import { SpacesAppsProvider } from "./views/spacesAppsProvider";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel("Hypersmith");
  const session = new Session(output);
  const checks = new AppChecks(session);
  const spacesAppsProvider = new SpacesAppsProvider(session, (srcDir) => checks.problems(srcDir));
  const automationsProvider = new AutomationsProvider(session);
  const dataProductsProvider = new DataProductsProvider(session);

  const spacesView = vscode.window.createTreeView("hypersmith.spacesApps", {
    treeDataProvider: spacesAppsProvider,
  });
  const tenantStatus = new TenantStatus(session, spacesView);

  const updates = new Updates(context, session);

  const downloads = new DownloadsWatcher(() => {
    spacesAppsProvider.refreshDownloaded();
    void tenantStatus.update();
  });

  let refreshes = 0;
  let askedForMissingFolderTenant = false;
  let askedForGitHubSignIn = false;
  const offerGitHubSignIn = async (): Promise<void> => {
    const root = localRoot();
    if (!root || askedForGitHubSignIn || !(await readGitHubRepoName(root)) || (await gitHubSignedIn())) {
      return;
    }
    askedForGitHubSignIn = true;
    const choice = await vscode.window.showInformationMessage("Sign in to GitHub to send changes for review.", "Sign in to GitHub");
    if (choice === "Sign in to GitHub") {
      await vscode.commands.executeCommand("hypersmith.signInGitHub");
    }
  };
  const refreshAll = async (): Promise<void> => {
    refreshes += 1;
    const current = refreshes;
    downloads.update();
    await session.refreshCliState();
    await session.loadContexts().catch((error: unknown) => session.showError(error));
    await tenantStatus.update();
    if (session.needsFolderConnect() && !askedForMissingFolderTenant) {
      askedForMissingFolderTenant = true;
      void vscode.commands.executeCommand("hypersmith.signInQlik");
    }
    if (!session.needsFolderConnect() && session.folderBinding()) {
      void offerGitHubSignIn();
    }
    if (!session.needsFolderConnect()) {
      askedForMissingFolderTenant = false;
    }
    spacesAppsProvider.refresh();
    automationsProvider.refresh();
    // Several calls to Qlik Cloud, only to decide whether to show one section, so nothing waits for them.
    void hasDataProducts(session).then(async (available) => {
      if (current === refreshes) {
        await vscode.commands.executeCommand("setContext", "hypersmith.hasDataProducts", available);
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
    vscode.commands.registerCommand("hypersmith.checkForUpdates", () => updates.checkNow()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void refreshAll()),
    // VS Code remembers which sections are open by view id. These ids are newer than 0.10.0,
    // where the sections started open, so that they start collapsed for everyone.
    vscode.window.registerTreeDataProvider("hypersmith.automationList", automationsProvider),
    vscode.window.registerTreeDataProvider("hypersmith.dataProductList", dataProductsProvider),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("hypersmith") || event.affectsConfiguration(LEGACY_SECTION)) {
        checks.restart();
        void refreshAll();
      }
    }),
  );

  checks.restart();
  void replaceQlikForge(session);
  void updates.checkInBackground();
  registerCommands(context, {
    session,
    refreshAll,
    revealFirstSpace: async () => {
      const spaces = await spacesAppsProvider.spaces();
      const first =
        spaces.find((space) => space.apps.length > 0 && space.space.type.toLowerCase() === "shared") ??
        spaces.find((space) => space.apps.length > 0) ??
        spaces[0];
      if (first) {
        await spacesView.reveal(first, { expand: true, select: false, focus: false }).then(
          () => undefined,
          () => undefined,
        );
      }
    },
  });
  await vscode.commands.executeCommand("setContext", "hypersmith.hasDataProducts", false);
  await vscode.commands.executeCommand(
    "setContext",
    "hypersmith.hasBuilt",
    context.globalState.get("hypersmith.hasBuilt") === true,
  );
  await Promise.all([installCommandLine(context, session), refreshAll()]);
  session.renewOnUnauthorized = (error) => offerRenewOnUnauthorized(session, refreshAll, error);
  void remindIfExpiring(session, refreshAll);
}

/** Makes hypersmith available to agents: in new terminals by name, and elsewhere in ~/.hypersmith/bin. */
async function installCommandLine(context: vscode.ExtensionContext, session: Session): Promise<void> {
  try {
    const directories = await writeLaunchers({
      runtime: process.execPath,
      cliScript: context.asAbsolutePath("dist/cli.js"),
      qlikPath: readConfig().cliPath,
    });
    const environment = context.environmentVariableCollection;
    environment.description = "Adds the `hypersmith` command";
    environment.append("PATH", directories.map((directory) => `${delimiter}${directory}`).join(""));
  } catch (error) {
    session.log(`Could not install the hypersmith command: ${String(error)}`);
  }
}

export function deactivate(): Promise<void> {
  return disposeComparisons();
}
