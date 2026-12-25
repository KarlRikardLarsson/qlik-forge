import * as vscode from "vscode";
import { AGENTS_FILE, setUpAgents } from "../core/agents/setup";
import { listAutomations } from "../core/automations/catalog";
import { downloadAllAutomations, downloadAutomation } from "../core/automations/download";
import { downloadAppsInSpace, updateAllDownloadedApps } from "../core/batch/apps";
import { reloadApp } from "../core/build/reload";
import { publishSheet, publishUnpublishedSheets } from "../core/build/safeBuild";
import { listSpaces, useContext } from "../core/catalog";
import { compareWithCloud } from "../core/compare/cloud";
import { connectTenant, formatConnectedUser, removeContext } from "../core/context/connect";
import { findTenantMismatch, tenantHost } from "../core/context/mismatch";
import { listDataProducts } from "../core/dataProducts/catalog";
import { downloadAllDataProducts, downloadDataProduct } from "../core/dataProducts/download";
import { DirtyGitError } from "../core/errors";
import { readGitHubRepository } from "../core/gitops/github";
import { resolveDownloadPaths } from "../core/layout/manifest";
import { testInPersonalSandbox } from "../core/sandbox/personal";
import type { QlikApp } from "../core/types";
import { cleanUnbuild } from "../core/unbuild/pipeline";
import { asAdmin, askForRightFolder, WITHOUT_GITHUB } from "./adminContext";
import { reviewChanges } from "./compare";
import { readConfig } from "./config";
import {
  confirmAndBuild,
  confirmBotSandbox,
  confirmAndPushScript,
  confirmFolderTenant,
  tenantName,
  type PushTarget,
} from "./confirm";
import { setUpGitHubDeploy } from "./deploySetup";
import { withGitHub as withGitHubAccess } from "./gitHubAccess";
import { InspectorPanel } from "./inspector/panel";
import {
  downloadedApps,
  findAppForPath,
  findUnbuiltDirectoryForApp,
  findUnbuiltDirectoryForPath,
  localRoot,
  workspaceRoot,
} from "./paths";
import { pick, pickCloudApp, pickLocalApp, pickTenant, pickTenantToSetUp, promptConnectTenant, run, runBatch } from "./prompts";
import type { Session } from "./session";
import { createTeamLogin } from "./teamLogin";
import { offerTenantSetup, type GitHubPart } from "./tenantSetup";
import type { AutomationItem } from "./views/automationsProvider";
import type { DataProductItem } from "./views/dataProductsProvider";
import type { AppItem, SpaceItem } from "./views/spacesAppsProvider";

/** A row in the list. The command palette passes nothing, and other commands pass only the app. */
type AppTarget = Pick<AppItem, "app"> & Partial<Pick<AppItem, "managed">>;
/** Menus pass a row in the list, or the file or folder clicked in the Explorer. */
type AppSource = AppTarget | vscode.Uri;

const CREATE_CONTEXT = "Create Context";
const CREATE_BOTH = "Create Both";

export interface CommandHosts {
  session: Session;
  refreshAll: () => Promise<void>;
}

export function registerCommands(context: vscode.ExtensionContext, { session, refreshAll }: CommandHosts): void {
  const { version: forgeVersion } = context.extension.packageJSON as { version: string };
  const inform = (message: string): void => void vscode.window.showInformationMessage(message);
  const withAdmin = asAdmin(session, refreshAll);
  const confirmTenant = (appId?: string): Promise<boolean> => confirmFolderTenant(session, refreshAll, appId);

  /** The folder to download to, once the user agrees to use it with the active tenant. */
  const downloadRoot = async (appId?: string): Promise<string | undefined> => {
    const root = localRoot();
    if (!root) {
      session.showError(new Error("Open a folder before you download from Qlik Cloud."));
      return undefined;
    }
    return (await confirmTenant(appId)) ? root : undefined;
  };

  const switchTo = async (name: string): Promise<void> => {
    await run(session, `Switching to ${name}`, () => useContext(session.cli(), name));
    await refreshAll();
  };

  const remove = async (name: string): Promise<void> => {
    const choice = await vscode.window.showWarningMessage(
      `Remove ${name}?`,
      { modal: true, detail: "This deletes the qlik-cli context on this computer. Nothing changes in Qlik Cloud." },
      "Remove",
    );
    if (choice) {
      await run(session, `Removing ${name}`, async () => {
        await removeContext(session.cli(), name);
        inform(`Removed ${name}`);
      });
      await refreshAll();
    }
  };

  /** Works in the connected tenant or in another one. An admin can create the team login, and with `withGitHub` the GitHub integration. */
  const createContext = async (withGitHub: boolean): Promise<void> => {
    await session.loadContexts().catch(() => undefined);
    const title = withGitHub ? CREATE_BOTH : CREATE_CONTEXT;
    let github: GitHubPart = withGitHub ? "included" : "not-offered";
    if (withGitHub) {
      // First, so that nothing is created before GitHub is ready.
      const ready = await withGitHubAccess(session, workspaceRoot(), WITHOUT_GITHUB, (root) => readGitHubRepository(root)).catch(
        (error: unknown) => session.showError(error),
      );
      if (!ready) {
        return;
      }
      github = ready === "skipped" ? "skipped" : "included";
    }
    const active = session.tenant();
    const tenant = active ? await pickTenantToSetUp(title, active) : "another";
    if (!tenant) {
      return;
    }

    /** Asks before anything is created when the open folder is another tenant's. */
    const acceptTenant = async (host: string | undefined): Promise<boolean> => {
      const root = workspaceRoot();
      const recorded = github === "included" && root ? await findTenantMismatch(root, host) : [];
      if (recorded.length === 0) {
        return true;
      }
      github = "skipped";
      return askForRightFolder(`Its apps were downloaded from ${recorded.join(", ")}, not from ${host}.`, "", true);
    };

    if (tenant === "connected") {
      if (await acceptTenant(tenantHost(active))) {
        await withAdmin(title, async (contextName) => {
          await (withGitHub
            ? offerTenantSetup(session, refreshAll, forgeVersion, github, contextName)
            : createTeamLogin(session, refreshAll, contextName));
        });
      }
      return;
    }

    const request = await promptConnectTenant(session.contexts(), title, withGitHub, (url) =>
      acceptTenant(tenantHost({ name: "", current: false, server: url })),
    );
    if (!request) {
      return;
    }
    const message = await run(session, `Connecting ${request.name}`, async () => {
      const { name, user } = await connectTenant(session.cli(), request);
      return `Connected ${name} as ${formatConnectedUser(user)}`;
    });
    await refreshAll();
    if (message) {
      session.log(message);
      // Only a person's own login can be an admin's.
      const setUp =
        request.authMethod === "api-key" && (await offerTenantSetup(session, refreshAll, forgeVersion, github));
      if (!setUp && !(await warnWithoutSpaces(request.authMethod === "oauth", message))) {
        inform(message);
      }
    }
  };

  /** A client's user starts without any space, and an empty list does not say why. */
  const warnWithoutSpaces = async (isClient: boolean, connected: string): Promise<boolean> => {
    const spaces = isClient ? await listSpaces(session.cli()).catch(() => undefined) : undefined;
    if (spaces?.length !== 0) {
      return false;
    }
    void vscode.window.showWarningMessage(`${connected}, but it cannot see any spaces.`, {
      modal: true,
      detail:
        "The client has a user of its own in Qlik Cloud. Ask someone who manages a space to add that user as a member, with the role Can edit to build apps. It may also need a Professional license, which a tenant admin assigns under Administration > Users.\n\nThen click Refresh above the list.",
    });
    return true;
  };

  /** False when no tenant is connected. Then it offers the command that connects one. */
  const hasContext = async (what: string, button: string, command: string): Promise<boolean> => {
    await session.loadContexts().catch(() => undefined);
    // Without qlik-cli, the commands say so themselves.
    if (session.contexts().length > 0 || !(await session.isCliAvailable())) {
      return true;
    }
    const choice = await vscode.window.showInformationMessage(
      `${what} needs a context first.`,
      {
        modal: true,
        detail:
          button === CREATE_BOTH
            ? "No Qlik Cloud tenant is connected on this computer. Create Both connects one and creates the GitHub integration in one go. You need to be a tenant admin."
            : "No Qlik Cloud tenant is connected on this computer. Create Context connects one, and lets a tenant admin create the team login too.",
      },
      button,
    );
    if (choice) {
      await vscode.commands.executeCommand(`qlikForge.${command}`);
    }
    return false;
  };

  /** The downloaded app that a command is about. Asks when the command was not run on one. */
  const localApp = async (title: string, source?: AppSource): Promise<QlikApp | undefined> => {
    if (!(source instanceof vscode.Uri)) {
      return source?.app ?? pickLocalApp(session, title);
    }
    const app = await findAppForPath(source.fsPath);
    if (!app?.id) {
      session.showError(new Error("This file does not belong to a downloaded app. Run Download App on the app first."));
      return undefined;
    }
    return app;
  };

  const pushTarget = async (title: string, source?: AppSource): Promise<PushTarget | undefined> => {
    const app = await localApp(title, source);
    const root = localRoot();
    if (!app || !root) {
      return undefined;
    }
    const srcDir = await findUnbuiltDirectoryForApp(app.id, app.name);
    if (!srcDir) {
      session.showError(new Error(`No local source found for ${app.name}. Run Download App on it first.`));
      return undefined;
    }
    const { scriptPath } = await resolveDownloadPaths(root, { appId: app.id, appName: app.name });
    return {
      app,
      request: { appId: app.id, workspaceRoot: root, srcDir, scriptPath },
    };
  };

  const downloadApp = async (item?: AppTarget): Promise<void> => {
    const target = item ?? (await pickCloudApp(session, "Download App"));
    const root = target && (await downloadRoot(target.app.id));
    if (!root) {
      return;
    }
    const { app, managed } = target;
    const { requireCleanGit } = readConfig();
    await run(session, `Download app: ${app.name}`, async () => {
      try {
        const paths = await resolveDownloadPaths(root, { appId: app.id, appName: app.name });
        const { directory, scriptPath } = await cleanUnbuild(session.cli(), {
          appId: app.id,
          appName: app.name,
          spaceId: app.spaceId,
          workspaceRoot: root,
          directory: paths.srcDir,
          scriptPath: paths.scriptPath,
          requireCleanGit,
        });
        session.log(`Unbuilt ${app.name} to ${directory} and wrote ${scriptPath ?? "no script"}`);
        inform(
          managed
            ? `Downloaded the published copy of ${app.name} to ${directory}. To change the app, edit the development app and publish it again.`
            : `Downloaded ${app.name} to ${directory}`,
        );
      } catch (error) {
        if (!(error instanceof DirtyGitError)) {
          throw error;
        }
        const status = "Show git status";
        // Not awaited, so that the progress ends.
        void vscode.window.showWarningMessage(error.message, status).then((choice) => {
          if (choice === status) {
            session.log(error.entries.join("\n"));
            void vscode.window.showWarningMessage(error.entries.slice(0, 8).join("\n"));
          }
        });
      }
    });
  };

  const reload = async (item?: AppTarget): Promise<void> => {
    const target = item ?? (await pickCloudApp(session, "Reload App"));
    if (!target || !(await confirmTenant(target.app.id))) {
      return;
    }
    const { app, managed } = target;
    if (managed) {
      const choice = await vscode.window.showWarningMessage(
        `Reload the published app ${app.name} in ${tenantName(session)}?`,
        {
          modal: true,
          detail: "This app is in a managed space, so other people may be using it. The reload replaces its data.",
        },
        "Reload",
      );
      if (choice !== "Reload") {
        return;
      }
    }
    await run(session, `Reloading ${app.name} in ${tenantName(session)}`, async (report) => {
      const { status } = await reloadApp(session.cli(), app.id, {
        onProgress: (record) => {
          report(record.status);
          session.log(`Reload ${record.id}: ${record.status}`);
        },
      });
      inform(`Reload ${status.toLowerCase()} for ${app.name}`);
    });
  };

  // The names are part of the extension's interface: package.json, keybindings, and other extensions use them.
  const commands: Record<string, (...args: never[]) => unknown> = {
    refresh: refreshAll,
    setCliPath: async () => {
      const value = await vscode.window.showInputBox({
        title: "Qlik Forge CLI path",
        prompt: "Path to the qlik executable",
        value: readConfig().cliPath,
      });
      if (value) {
        await vscode.workspace
          .getConfiguration("qlikForge")
          .update("cliPath", value.trim(), vscode.ConfigurationTarget.Global);
        await refreshAll();
      }
    },

    switchTenant: async () => {
      const choice = await pickTenant(session.contexts());
      if (!choice) {
        return;
      }
      if (choice.action === "connect") {
        await vscode.commands.executeCommand("qlikForge.connectTenant");
        return;
      }
      await (choice.action === "remove" ? remove(choice.name) : switchTo(choice.name));
    },
    connectTenant: () => createContext(false),
    createContextAndGitHub: () => createContext(true),

    createTeamLogin: async () => {
      if (await hasContext("The team login", CREATE_CONTEXT, "connectTenant")) {
        await withAdmin("Create Team Login", (contextName) => createTeamLogin(session, refreshAll, contextName));
      }
    },
    generateGitHubDeployWorkflow: async () => {
      const root = workspaceRoot();
      if (!root) {
        session.showError(new Error("Open a workspace folder before you create the GitHub integration."));
        return;
      }
      if (!(await hasContext("The GitHub integration", CREATE_BOTH, "createContextAndGitHub"))) {
        return;
      }
      await setUpGitHubDeploy(session, root, forgeVersion, () => confirmFolderTenant(session, refreshAll, undefined, false), withAdmin);
    },
    setUpAgents: async () => {
      const root = localRoot();
      if (!workspaceRoot() || !root) {
        session.showError(new Error("Open a workspace folder before setting up AI agents."));
        return;
      }
      try {
        const files = await setUpAgents(root);
        await vscode.window.showTextDocument(vscode.Uri.joinPath(vscode.Uri.file(root), AGENTS_FILE));
        for (const file of files.filter(({ status }) => status === "skipped")) {
          void vscode.window.showWarningMessage(`${file.path}: ${file.reason}`);
        }
        const changed = files.filter(({ status }) => status === "created" || status === "updated");
        inform(
          changed.length > 0
            ? `AI agents can now work in this repository. Commit ${changed.map((file) => file.path).join(", ")} to share this with colleagues.`
            : "The instructions for AI agents are already up to date.",
        );
      } catch (error) {
        session.showError(error);
      }
    },

    cleanUnbuild: downloadApp,
    downloadPublishedApp: downloadApp,
    downloadSpace: async (item?: SpaceItem) => {
      if (!item?.space) {
        void vscode.window.showErrorMessage("Select a space to download its apps.");
        return;
      }
      const { id, name } = item.space;
      const workspaceRoot = await downloadRoot();
      if (workspaceRoot) {
        await runBatch(session, `Download all apps in ${name}`, (onProgress) =>
          downloadAppsInSpace(session.cli(), id, { ...readConfig(), workspaceRoot, onProgress }),
        );
      }
    },
    updateAllApps: async () => {
      const workspaceRoot = await downloadRoot();
      if (workspaceRoot) {
        await runBatch(session, "Update all downloaded apps", (onProgress) =>
          updateAllDownloadedApps(session.cli(), { ...readConfig(), workspaceRoot, onProgress }),
        );
      }
    },

    compareWithCloud: async (source?: AppSource) => {
      const target = await pushTarget("Compare with Cloud", source);
      if (target) {
        await run(session, `Compare with cloud: ${target.app.name}`, async () => {
          void reviewChanges(target.app.name, target.request, await compareWithCloud(session.cli(), target.request));
        });
      }
    },
    safeBuild: async (source?: AppSource) => {
      const target = await pushTarget("Safe Build", source);
      if (target && (await confirmTenant(target.app.id))) {
        await confirmAndBuild(session, target);
      }
    },
    pushScript: async (source?: AppSource) => {
      const target = await pushTarget("Push Load Script", source);
      if (target && (await confirmTenant(target.app.id))) {
        await confirmAndPushScript(session, target);
      }
    },
    testPersonalSandbox: async (source?: AppSource) => {
      const app = await localApp("Test in Personal Sandbox", source);
      const root = app && (await downloadRoot(app.id));
      if (!root || !(await confirmBotSandbox(session))) {
        return;
      }
      const result = await run(session, "Test in Personal Sandbox", (report) =>
        testInPersonalSandbox(session.cli(), root, app.id || app.name, {
          reload: true,
          reloadOptions: { onProgress: (record) => report(`Reload ${record.status}`) },
          onProgress: (message) => {
            report(message);
            session.log(message);
          },
        }),
      );
      if (!result) {
        return;
      }
      const choice = await vscode.window.showInformationMessage(
        `Sandbox ${result.sandboxAppName} reloaded (${result.reload?.status ?? "skipped"}).`,
        ...(result.cloudUrl ? ["Open in Qlik Cloud"] : []),
      );
      if (choice && result.cloudUrl) {
        await vscode.env.openExternal(vscode.Uri.parse(result.cloudUrl));
      }
    },
    reloadApp: reload,
    reloadPublishedApp: reload,
    publishSheet: async (item?: AppTarget) => {
      const app = (item ?? (await pickCloudApp(session, "Publish Sheet")))?.app;
      if (!app || !(await confirmTenant(app.id))) {
        return;
      }
      const sheetId = (
        await vscode.window.showInputBox({
          title: "Publish sheet",
          prompt: "Sheet object id. Leave empty to publish every unpublished sheet.",
        })
      )?.trim();
      if (sheetId === undefined) {
        return;
      }
      await run(session, `Publishing sheets for ${app.name}`, async () => {
        if (sheetId) {
          await publishSheet(session.cli(), app.id, sheetId);
          inform(`Published sheet ${sheetId}`);
          return;
        }
        const published = await publishUnpublishedSheets(session.cli(), app.id);
        inform(published.length ? `Published ${published.length} sheet(s)` : "No unpublished sheets found");
      });
    },

    showProblems: async (item?: AppItem) => {
      if (!item?.problems) {
        return;
      }
      const { uri, line } = item.problems.first;
      try {
        await vscode.window.showTextDocument(uri, { selection: new vscode.Range(line, 0, line, 0) });
      } catch (error) {
        session.showError(error);
      }
      await vscode.commands.executeCommand("workbench.actions.view.problems");
    },
    openInspector: async (source?: AppSource) => {
      try {
        let directory: string | undefined;
        if (source instanceof vscode.Uri) {
          directory = await findUnbuiltDirectoryForPath(source.fsPath);
        } else {
          const app = await localApp("Open Inspector", source);
          directory = app && (await findUnbuiltDirectoryForApp(app.id, app.name));
        }
        if (directory) {
          await InspectorPanel.show(directory);
        }
      } catch (error) {
        session.showError(error);
      }
    },
    showInExplorer: async (item?: AppItem) => {
      const app = item && (await downloadedApps()).get(item.app.id);
      if (app) {
        await vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(app.srcDir));
      }
    },

    downloadAutomation: async (item?: AutomationItem) => {
      const root = await downloadRoot();
      const automation =
        root && (item?.automation ?? (await pick(session, "Download Automation", listAutomations(session.cli()))));
      if (automation) {
        await run(session, `Download automation: ${automation.name}`, async () => {
          inform(`Downloaded ${(await downloadAutomation(session.cli(), root, automation)).automation.name}`);
        });
      }
    },
    downloadAllAutomations: async () => {
      const root = await downloadRoot();
      if (root) {
        await runBatch(session, "Download all automations", (onProgress) =>
          downloadAllAutomations(session.cli(), root, onProgress),
        );
      }
    },
    downloadDataProduct: async (item?: DataProductItem) => {
      const root = await downloadRoot();
      const products = async () => (await listDataProducts(session.cli())).products;
      const product = root && (item?.product ?? (await pick(session, "Download Data Product", products())));
      if (product) {
        await run(session, `Download data product: ${product.name}`, async () => {
          inform(`Downloaded ${(await downloadDataProduct(session.cli(), root, product)).product.name}`);
        });
      }
    },
    downloadAllDataProducts: async () => {
      const root = await downloadRoot();
      if (root) {
        await runBatch(session, "Download all data products", (onProgress) =>
          downloadAllDataProducts(session.cli(), root, onProgress),
        );
      }
    },
  };

  context.subscriptions.push(
    ...Object.entries(commands).map(([name, command]) =>
      vscode.commands.registerCommand(`qlikForge.${name}`, command as (...args: unknown[]) => unknown),
    ),
  );
}
