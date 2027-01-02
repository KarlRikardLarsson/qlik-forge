import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { AGENTS_FILE, setUpAgents } from "../core/agents/setup";
import { listAutomations } from "../core/automations/catalog";
import { downloadAllAutomations, downloadAutomation } from "../core/automations/download";
import { downloadAppsInSpace, updateAllDownloadedApps } from "../core/batch/apps";
import { reloadApp } from "../core/build/reload";
import { listPrivateSheets, publishSheets } from "../core/build/sheets";
import { listSpaces, useContext } from "../core/catalog";
import { writeFolderTenant } from "../core/context/binding";
import { compareWithCloud } from "../core/compare/cloud";
import { installQlikCli } from "../core/cli/installQlik";
import { connectTenant, removeContext, type ConnectTenantRequest } from "../core/context/connect";
import { findTenantMismatch, tenantHost } from "../core/context/mismatch";
import { listDataProducts } from "../core/dataProducts/catalog";
import { downloadAllDataProducts, downloadDataProduct } from "../core/dataProducts/download";
import { CliNotFoundError, DirtyGitError } from "../core/errors";
import { readGitHubRepository } from "../core/gitops/github";
import { resolveDownloadPaths } from "../core/layout/manifest";
import { PACKAGE_ROOT } from "../core/packageRoot";
import { describePublishedCopies, recordPublishedCopies } from "../core/publishedCopies";
import { initVerifyConfig } from "../core/verify/init";
import { verifyConfigFile } from "../core/verify/config";
import { testInPersonalSandbox } from "../core/sandbox/personal";
import type { QlikApp } from "../core/types";
import { cleanUnbuild } from "../core/unbuild/pipeline";
import { describeLeftOut } from "../core/unbuild/privateSheets";
import { asAdmin, askForRightFolder, connectAsYourself, WITHOUT_GITHUB } from "./adminContext";
import { reviewChanges } from "./compare";
import { readConfig } from "./config";
import {
  confirmAndBuild,
  confirmAndPushScript,
  confirmFolderTenant,
  personalLoginForSandbox,
  tenantName,
  type PushTarget,
} from "./confirm";
import { connectRepository, setUpGitHubDeploy } from "./deploySetup";
import { gitHubAccessToken } from "./githubSession";
import { gitHubApi } from "../core/gitops/githubApi";
import { approveAndPublish, sendForReview } from "../core/review/send";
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
import { remindIfExpiring, warnIfShortLived } from "./keyExpiry";
import { pick, pickCloudApp, pickLocalApp, pickTenant, pickTenantToSetUp, promptConnectTenant, run, runBatch } from "./prompts";
import type { Session } from "./session";
import type { AutomationItem } from "./views/automationsProvider";
import type { DataProductItem } from "./views/dataProductsProvider";
import type { AppItem, SpaceItem } from "./views/spacesAppsProvider";

/** A row in the list. The command palette passes nothing, and other commands pass only the app. */
type AppTarget = Pick<AppItem, "app"> & Partial<Pick<AppItem, "managed">>;
/** Menus pass a row in the list, or the file or folder clicked in the Explorer. */
type AppSource = AppTarget | vscode.Uri;

const CREATE_CONTEXT = "Connect Tenant";
const CREATE_BOTH = "Create Both";

export interface CommandHosts {
  session: Session;
  refreshAll: () => Promise<void>;
  revealFirstSpace?: () => Promise<void>;
}

export function registerCommands(
  context: vscode.ExtensionContext,
  { session, refreshAll, revealFirstSpace }: CommandHosts,
): void {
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
    if (!(await confirmTenant(appId))) {
      return undefined;
    }
    const tenant = session.tenant();
    if (tenant?.server && !session.folderBinding()) {
      await session.bindFolder({ tenantUrl: tenant.server, context: tenant.name });
    }
    return root;
  };

  const switchTo = async (name: string): Promise<void> => {
    const chosen = session.contexts().find((context) => context.name === name);
    const root = localRoot();
    if (root && chosen?.server) {
      await run(session, `Switching to ${name}`, () =>
        writeFolderTenant(root, { tenantUrl: chosen.server!, context: chosen.name }),
      );
    } else {
      await run(session, `Switching to ${name}`, () => useContext(session.cli(), name));
    }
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

  /** Connects a tenant. The person says how to sign in. */
  const createContext = async (): Promise<void> => {
    if (!(await requireCli())) {
      return;
    }
    await session.loadContexts().catch(() => undefined);
    const binding = session.folderBinding();
    const request = await promptConnectTenant(
      session.contexts(),
      session.needsFolderConnect() ? "Sign in to Qlik" : CREATE_CONTEXT,
      false,
      () => Promise.resolve(true),
      session.needsFolderConnect() && binding ? { tenantUrl: binding.tenantUrl, contextName: binding.context } : undefined,
    );
    const message = request && (await connect(request));
    if (message && !(await warnWithoutSpaces(request.authMethod === "oauth", message))) {
      void vscode.window.setStatusBarMessage(`${message}. Click Download on an app.`, 8_000);
    }
  };

  const requireCli = async (): Promise<boolean> => ensureCli(session);

  /** What to tell the person, or undefined after an error. */
  const connect = async (request: ConnectTenantRequest): Promise<string | undefined> => {
    const message = await run(session, `Connecting ${request.name}`, async () => {
      const { user } = await connectTenant(session.cli(), request);
      await session.bindFolder({ tenantUrl: request.tenantUrl, context: request.name });
      return `Connected as ${user.name || user.subject || user.id}`;
    });
    await refreshAll();
    if (message) {
      session.log(message);
      if (request.apiKey) {
        await warnIfShortLived(request.apiKey, request.name);
      }
      await revealFirstSpace?.();
    }
    return message;
  };

  /** Connects the person as themselves, and gives the open folder's repository a client of its own to deploy with. */
  const createBoth = async (): Promise<void> => {
    await session.loadContexts().catch(() => undefined);
    let includesGitHub = true;
    /** Asks before anything is created when the open folder is another tenant's. */
    const acceptTenant = async (host: string | undefined): Promise<boolean> => {
      const root = workspaceRoot();
      const recorded = includesGitHub && root ? await findTenantMismatch(root, host) : [];
      if (recorded.length === 0) {
        return true;
      }
      includesGitHub = false;
      return askForRightFolder(`Its apps were downloaded from ${recorded.join(", ")}, not from ${host}.`, "", true);
    };

    const active = session.tenant();
    const tenant = active ? await pickTenantToSetUp(CREATE_BOTH, active) : "another";
    if (tenant === "connected") {
      if (!(await acceptTenant(tenantHost(active))) || !(await connectAsYourself(session, refreshAll))) {
        return;
      }
    } else {
      const request =
        tenant &&
        (await promptConnectTenant(session.contexts(), CREATE_BOTH, true, (url) =>
          acceptTenant(tenantHost({ name: "", current: false, server: url })),
        ));
      if (!request || !(await connect(request))) {
        return;
      }
    }

    const name = session.tenant()?.name ?? "";
    const connected = `You are connected as yourself, with ${name}. Your sandboxes land in your own personal space.`;
    let isShown = false;
    const ready = await withGitHubAccess(session, workspaceRoot(), WITHOUT_GITHUB, (root) => readGitHubRepository(root)).catch(
      (error: unknown) => session.showError(error),
    );
    includesGitHub = ready !== undefined && ready !== "skipped";
    if (includesGitHub) {
      await withAdmin(
        CREATE_BOTH,
        async (contextName) => {
          isShown = await connectRepository(session, workspaceRoot(), forgeVersion, contextName, connected);
        },
        [
          {
            label: "Paste client ID and secret",
            detail: "A tenant admin creates the OAuth client and sends you the credentials",
            run: async () => {
              const root = workspaceRoot();
              if (root) {
                await vscode.commands.executeCommand("hypersmith.generateGitHubDeployWorkflow");
              }
            },
          },
        ],
      );
    }
    if (!isShown) {
      await vscode.window.showWarningMessage(`${name} is connected, but GitHub is not.`, {
        modal: true,
        detail: `${connected}\n\nNothing deploys from GitHub yet. Run Connect GitHub when you want it.`,
      });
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
            ? "No Qlik Cloud tenant is connected on this computer. Create Both connects one as yourself, and creates the GitHub integration in one go. You need to be a tenant admin."
            : "No Qlik Cloud tenant is connected on this computer. Connect Tenant connects one.",
      },
      button,
    );
    if (choice) {
      await vscode.commands.executeCommand(`hypersmith.${command}`);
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
        const { directory, scriptPath, leftOutSheets } = await cleanUnbuild(session.cli(), {
          appId: app.id,
          appName: app.name,
          spaceId: app.spaceId,
          workspaceRoot: root,
          directory: paths.srcDir,
          scriptPath: paths.scriptPath,
          requireCleanGit,
        });
        session.log(`Unbuilt ${app.name} to ${directory} and wrote ${scriptPath ?? "no script"}`);
        const leftOut = describeLeftOut(leftOutSheets);
        if (leftOut) {
          session.log(leftOut);
        }
        const publishedCopies = await recordPublishedCopies(session.cli(), root, [app.id]);
        describePublishedCopies(publishedCopies).forEach((line) => session.log(line));
        const measuresFile = join(directory, "measures.json");
        if (!managed && (await fileExists(measuresFile))) {
          await vscode.window.showTextDocument(vscode.Uri.file(measuresFile));
        }
        inform(
          managed
            ? `Downloaded the published copy of ${app.name} to ${directory}. To change the app, edit the development app and publish it again.`
            : [`Downloaded ${app.name}. Edit a measure, then Test in dev`, leftOut, ...publishedCopies.warnings].filter(Boolean).join(". "),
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

  const markBuilt = async (): Promise<void> => {
    await context.globalState.update("hypersmith.hasBuilt", true);
    await vscode.commands.executeCommand("setContext", "hypersmith.hasBuilt", true);
  };

  const offerGitHubAfterBuild = async (): Promise<void> => {
    const root = workspaceRoot();
    if (!root || context.globalState.get("hypersmith.offeredGitHub") === true) {
      return;
    }
    if (await fileExists(join(root, ".github", "workflows", "qlik-deploy.yml"))) {
      return;
    }
    await context.globalState.update("hypersmith.offeredGitHub", true);
    const choice = await vscode.window.showInformationMessage(
      "Connect GitHub so a reviewer can publish these changes.",
      "Connect",
      "Later",
    );
    if (choice === "Connect") {
      await vscode.commands.executeCommand("hypersmith.generateGitHubDeployWorkflow");
    }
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
        title: "Hypersmith CLI path",
        prompt: "Path to the qlik executable",
        value: readConfig().cliPath,
      });
      if (value) {
        await vscode.workspace
          .getConfiguration("hypersmith")
          .update("cliPath", value.trim(), vscode.ConfigurationTarget.Global);
        await refreshAll();
      }
    },

    signInQlik: async () => {
      await vscode.commands.executeCommand("hypersmith.connectTenant");
    },
    signInGitHub: async () => {
      const token = await gitHubAccessToken(true);
      if (!token) {
        void vscode.window.showWarningMessage("Sign in to GitHub to send changes for review.");
        return;
      }
      inform("Signed in to GitHub.");
      await refreshAll();
    },
    connectGitHub: async () => {
      await vscode.commands.executeCommand("hypersmith.generateGitHubDeployWorkflow");
    },

    switchTenant: async () => {
      const choice = await pickTenant(session.contexts());
      if (!choice) {
        return;
      }
      if (choice.action === "connect") {
        await vscode.commands.executeCommand("hypersmith.connectTenant");
      } else if (choice.action === "as-yourself") {
        await connectAsYourself(session, refreshAll);
      } else {
        await (choice.action === "remove" ? remove(choice.name) : switchTo(choice.name));
      }
    },
    getStarted: async () => {
      if (!(await ensureCli(session))) {
        return;
      }
      if (session.contexts().length === 0) {
        await createContext();
        return;
      }
      await revealFirstSpace?.();
      inform("Click Download on an app, edit a measure, then Test in dev.");
    },
    openGetStarted: async () => {
      await vscode.commands.executeCommand(
        "workbench.action.openWalkthrough",
        "hypersmith.hypersmith#hypersmith.getStarted",
        false,
      );
    },
    installCli: async () => {
      const installed = await run(session, "Installing qlik-cli", () => installQlikCli());
      if (!installed) {
        return;
      }
      await vscode.workspace.getConfiguration("hypersmith").update("cliPath", installed, vscode.ConfigurationTarget.Global);
      await refreshAll();
    },
    connectTenant: createContext,
    createContextAndGitHub: async () => {
      if (!(await requireCli())) {
        return;
      }
      await createBoth();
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
    setUpDataChecks: async () => {
      const root = workspaceRoot();
      if (!root) {
        session.showError(new Error("Open a workspace folder before you set up data checks."));
        return;
      }
      if (!(await requireCli())) {
        return;
      }
      const result = await run(session, "Setting up data checks", () =>
        initVerifyConfig(session.cli(), root, { fromWorkspace: true, merge: true }),
      );
      if (!result) {
        return;
      }
      const file = join(root, verifyConfigFile(root));
      await vscode.window.showTextDocument(vscode.Uri.file(file));
      const choice = await vscode.window.showInformationMessage(
        `Wrote ${verifyConfigFile(root)}.`,
        "Run data checks",
      );
      if (choice === "Run data checks") {
        await vscode.commands.executeCommand("hypersmith.runDataChecks");
      }
    },
    runDataChecks: async () => {
      const root = workspaceRoot();
      if (!root) {
        session.showError(new Error("Open a workspace folder before you run data checks."));
        return;
      }
      if (!(await requireCli())) {
        return;
      }
      if (!(await confirmTenant())) {
        return;
      }
      const result = await run(session, "Running data checks", (progress) =>
        runVerifyDataCli(root, (message) => {
          progress(message);
          session.log(message);
        }),
      );
      if (!result) {
        return;
      }
      if (result.code === 0) {
        inform("Data checks passed.");
      } else {
        session.showError(new Error("Data checks failed. Open the Hypersmith log for the details."));
      }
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
            ? `AI agents can now work in this repository. Save ${changed.map((file) => file.path).join(", ")} to share this with colleagues.`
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
    sendForReview: async () => {
      const root = workspaceRoot();
      if (!root) {
        return;
      }
      const token = await gitHubAccessToken(true);
      if (!token) {
        void vscode.window.showWarningMessage("Sign in to GitHub to send changes for review.");
        return;
      }
      try {
        const sent = await sendForReview({ root, token, api: gitHubApi(token) });
        const open = "Open";
        const choice = await vscode.window.showInformationMessage(`Sent for review. ${sent.url}`, open);
        if (choice === open) {
          await vscode.env.openExternal(vscode.Uri.parse(sent.url));
        }
        await refreshAll();
      } catch (error) {
        session.showError(error);
      }
    },
    approveAndPublish: async () => {
      const root = workspaceRoot();
      if (!root) {
        return;
      }
      const token = await gitHubAccessToken(true);
      if (!token) {
        void vscode.window.showWarningMessage("Sign in to GitHub to approve and publish.");
        return;
      }
      try {
        const published = await approveAndPublish({ root, api: gitHubApi(token) });
        inform(`Published. ${published.url}`);
        await refreshAll();
      } catch (error) {
        session.showError(error);
      }
    },
    safeBuild: async (source?: AppSource) => {
      const target = await pushTarget("Test in dev", source);
      if (target && (await confirmTenant(target.app.id)) && (await confirmAndBuild(session, target))) {
        await markBuilt();
        void offerGitHubAfterBuild();
      }
    },
    pushScript: async (source?: AppSource) => {
      const target = await pushTarget("Update Load Script", source);
      if (target && (await confirmTenant(target.app.id)) && (await confirmAndPushScript(session, target))) {
        await markBuilt();
        void offerGitHubAfterBuild();
      }
    },
    testPersonalSandbox: async (source?: AppSource) => {
      const app = await localApp("Test in Personal Sandbox", source);
      const root = app && (await downloadRoot(app.id));
      if (!root || !(await personalLoginForSandbox(session, refreshAll))) {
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
      const sheets = await run(session, `Checking the sheets of ${app.name}`, () => listPrivateSheets(session.cli(), app.id));
      if (!sheets) {
        return;
      }
      if (sheets.length === 0) {
        inform(`${app.name} has no private sheets that you can publish`);
        return;
      }
      const picked = await vscode.window.showQuickPick(
        sheets.map(({ id, title }) => ({ label: title, description: id, id })),
        { title: "Publish Sheet", placeHolder: "Choose the sheets that everyone in the space can see", canPickMany: true },
      );
      if (picked && picked.length > 0) {
        await run(session, `Publishing sheets for ${app.name}`, async () => {
          await publishSheets(session.cli(), app.id, picked.map(({ id }) => id));
          inform(`Published ${picked.map(({ label }) => label).join(", ")}`);
        });
      }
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

  const skipExpiry = new Set(["setCliPath", "installCli", "connectTenant", "getStarted", "openGetStarted", "switchTenant"]);
  context.subscriptions.push(
    ...Object.entries(commands).map(([name, command]) =>
      vscode.commands.registerCommand(`hypersmith.${name}`, async (...args: unknown[]) => {
        if (!skipExpiry.has(name) && !(await remindIfExpiring(session, refreshAll))) {
          return;
        }
        return (command as (...inner: unknown[]) => unknown)(...args);
      }),
    ),
  );
}

/** One prompt when qlik-cli is missing: install it, or point at an existing copy. */
export async function ensureCli(session: Session): Promise<boolean> {
  if (await session.isCliAvailable()) {
    return true;
  }
  const choice = await vscode.window.showErrorMessage(
    new CliNotFoundError("qlik").message,
    "Install qlik-cli",
    "Set CLI Path",
  );
  if (choice === "Install qlik-cli") {
    await vscode.commands.executeCommand("hypersmith.installCli");
  } else if (choice === "Set CLI Path") {
    await vscode.commands.executeCommand("hypersmith.setCliPath");
  }
  return session.isCliAvailable();
}

/** Runs the packaged verify-data command, so the editor bundle stays small. */
function runVerifyDataCli(
  root: string,
  onProgress: (message: string) => void,
): Promise<{ code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(PACKAGE_ROOT, "dist", "cli.js"), "verify-data"], {
      cwd: root,
      env: process.env,
    });
    const take = (chunk: Buffer): void => {
      const line = chunk.toString("utf8").trim().split(/\r?\n/).filter(Boolean).at(-1);
      if (line) {
        onProgress(line);
      }
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1 }));
  });
}

async function fileExists(filePath: string): Promise<boolean> {
  return access(filePath).then(
    () => true,
    () => false,
  );
}
