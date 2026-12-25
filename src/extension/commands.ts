import * as vscode from "vscode";
import { AGENTS_FILE, setUpAgents } from "../core/agents/setup";
import { downloadAllAutomations, downloadAutomation } from "../core/automations/download";
import { listDataProducts } from "../core/dataProducts/catalog";
import { downloadAllDataProducts, downloadDataProduct } from "../core/dataProducts/download";
import {
  downloadAppsInSpace,
  formatBatchSummary,
  updateAllDownloadedApps,
} from "../core/batch/apps";
import { publishSheet, publishUnpublishedSheets } from "../core/build/safeBuild";
import { reloadApp } from "../core/build/reload";
import { testInPersonalSandbox } from "../core/sandbox/personal";
import { findTenantMismatch, tenantHost } from "../core/context/mismatch";
import { useContext } from "../core/catalog";
import { connectTenant, formatConnectedUser, removeContext } from "../core/context/connect";
import {
  defaultContextNameFromTenantUrl,
  normalizeContextName,
  normalizeTenantUrl,
} from "../core/context/tenant";
import {
  buildAndRecord,
  compareScriptWithCloud,
  compareWithCloud,
  describeItem,
  filesToPush,
  overwrittenBy,
  pushScript,
  type CloudComparison,
  type CompareRequest,
  type ItemChange,
} from "../core/compare/cloud";
import { DirtyGitError } from "../core/errors";
import { resolveDownloadPaths } from "../core/layout/manifest";
import {
  requiredGitHubSecrets,
  type GitHubDeployAuthMode,
} from "../core/gitops/workflow";
import { WorkflowExistsError, writeGitHubDeployWorkflow } from "../core/gitops/write";
import { cleanUnbuild } from "../core/unbuild/pipeline";
import type { BatchSummary, QlikApp, QlikDataProduct } from "../core/types";
import { readConfig } from "./config";
import { reviewChanges } from "./compare";
import { InspectorPanel } from "./inspector/panel";
import {
  downloadedApps,
  findAnyUnbuiltDirectory,
  findAppForPath,
  findUnbuiltDirectoryForApp,
  findUnbuiltDirectoryForPath,
  layoutRoot,
  localRoot,
  workspaceRoot,
} from "./paths";
import type { Session } from "./session";
import type { AutomationItem } from "./views/automationsProvider";
import type { DataProductItem } from "./views/dataProductsProvider";
import type { AppItem, SpaceItem } from "./views/spacesAppsProvider";
import type { ContextItem as ContextTreeItem } from "./views/contextsProvider";

type AppSource = Pick<AppItem, "app"> | vscode.Uri;

export interface CommandHosts {
  session: Session;
  refreshAll: () => Promise<void>;
}

export function registerCommands(
  context: vscode.ExtensionContext,
  hosts: CommandHosts,
): void {
  const { session, refreshAll } = hosts;
  const { version: forgeVersion } = context.extension.packageJSON as { version: string };
  const confirmTenant = (appId?: string): Promise<boolean> => confirmFolderTenant(hosts, appId);

  context.subscriptions.push(
    vscode.commands.registerCommand("qlikForge.refresh", () => refreshAll()),
    vscode.commands.registerCommand("qlikForge.openSettings", () =>
      vscode.commands.executeCommand("workbench.action.openSettings", "qlikForge"),
    ),
    vscode.commands.registerCommand("qlikForge.setCliPath", async () => {
      const current = readConfig().cliPath;
      const value = await vscode.window.showInputBox({
        title: "Qlik Forge CLI path",
        prompt: "Path to the qlik executable",
        value: current,
      });
      if (!value) {
        return;
      }
      await vscode.workspace
        .getConfiguration("qlikForge")
        .update("cliPath", value.trim(), vscode.ConfigurationTarget.Global);
      await refreshAll();
    }),
    vscode.commands.registerCommand("qlikForge.useContext", async (item?: ContextTreeItem) => {
      const name = item?.context.name ?? (await promptContextName());
      if (!name) {
        return;
      }
      await runWithProgress(`Switching to context ${name}`, session, async () => {
        await useContext(session.cli(), name);
      });
      await refreshAll();
    }),
    vscode.commands.registerCommand("qlikForge.switchTenant", async () => {
      const connect = { label: "$(add) Connect another tenant...", name: undefined };
      const picked = await vscode.window.showQuickPick(
        [
          ...session.contexts().map((context) => ({
            label: `${context.current ? "$(check)" : "$(cloud)"} ${context.name}`,
            description: context.current ? "active" : "",
            detail: context.server,
            name: context.name,
          })),
          connect,
        ],
        { title: "Switch Tenant", placeHolder: "Choose the tenant to work in" },
      );
      if (!picked) {
        return;
      }
      const { name } = picked;
      if (!name) {
        await vscode.commands.executeCommand("qlikForge.connectTenant");
        return;
      }
      await runWithProgress(`Switching to ${name}`, session, () => useContext(session.cli(), name));
      await refreshAll();
    }),
    vscode.commands.registerCommand("qlikForge.connectTenant", async () => {
      const request = await promptConnectTenant();
      if (!request) {
        return;
      }
      await runWithProgress(`Connecting ${request.name}`, session, async () => {
        const result = await connectTenant(session.cli(), request);
        session.log(`Connected context ${result.name} as ${formatConnectedUser(result.user)}`);
        void vscode.window.showInformationMessage(
          `Connected ${result.name} as ${formatConnectedUser(result.user)}`,
        );
      });
      await refreshAll();
    }),
    vscode.commands.registerCommand("qlikForge.removeContext", async (item?: ContextTreeItem) => {
      const name = item?.context.name ?? (await promptContextName());
      if (!name) {
        return;
      }
      const choice = await vscode.window.showWarningMessage(
        `Remove context ${name}? This deletes the local qlik-cli context.`,
        { modal: true },
        "Remove",
      );
      if (choice !== "Remove") {
        return;
      }
      await runWithProgress(`Removing context ${name}`, session, async () => {
        await removeContext(session.cli(), name);
        void vscode.window.showInformationMessage(`Removed context ${name}`);
      });
      await refreshAll();
    }),
    vscode.commands.registerCommand("qlikForge.generateGitHubDeployWorkflow", async () => {
      const root = workspaceRoot();
      if (!root) {
        session.showError(new Error("Open a workspace folder before generating the GitHub deploy workflow."));
        return;
      }

      const auth = await vscode.window.showQuickPick(
        [
          {
            label: "OAuth M2M Secrets",
            description: "Recommended for CI",
            detail: "QLIK_TENANT_URL, QLIK_OAUTH_CLIENT_ID, QLIK_OAUTH_CLIENT_SECRET",
            authMode: "oauth" as const,
          },
          {
            label: "API Key Secret",
            description: "QLIK_TENANT_URL, QLIK_API_KEY",
            detail: "Uses a personal API key stored as a GitHub secret",
            authMode: "api-key" as const,
          },
        ],
        {
          title: "Generate GitHub Deploy Workflow",
          placeHolder: "Choose how GitHub Actions should authenticate to Qlik Cloud",
          ignoreFocusOut: true,
        },
      );
      if (!auth) {
        return;
      }

      try {
        await writeAndOpenWorkflow(root, auth.authMode, forgeVersion, false);
      } catch (error) {
        if (!(error instanceof WorkflowExistsError)) {
          session.showError(error);
          return;
        }
        const choice = await vscode.window.showWarningMessage(
          `${error.workflowPath} already exists. Overwrite it?`,
          { modal: true },
          "Overwrite",
        );
        if (choice !== "Overwrite") {
          return;
        }
        try {
          await writeAndOpenWorkflow(root, auth.authMode, forgeVersion, true);
        } catch (overwriteError) {
          session.showError(overwriteError);
        }
      }
    }),
    vscode.commands.registerCommand("qlikForge.setUpAgents", async () => {
      if (!workspaceRoot()) {
        session.showError(new Error("Open a workspace folder before setting up AI agents."));
        return;
      }
      const root = layoutRoot(readConfig().unbuildDirectory);
      try {
        const files = await setUpAgents(root);
        await vscode.window.showTextDocument(vscode.Uri.joinPath(vscode.Uri.file(root), AGENTS_FILE));
        const changed = files.filter((file) => file.status === "created" || file.status === "updated");
        const skipped = files.filter((file) => file.status === "skipped");
        for (const file of skipped) {
          void vscode.window.showWarningMessage(`${file.path}: ${file.reason}`);
        }
        void vscode.window.showInformationMessage(
          changed.length > 0
            ? `AI agents can now work in this repository. Commit ${changed.map((file) => file.path).join(", ")} to share this with colleagues.`
            : "The instructions for AI agents are already up to date.",
        );
      } catch (error) {
        session.showError(error);
      }
    }),
    vscode.commands.registerCommand("qlikForge.cleanUnbuild", async (item?: AppItem) => {
      const app = await resolveApp(item);
      if (!app) {
        return;
      }
      const root = requireWorkspace(session);
      if (!root) {
        return;
      }
      if (!(await confirmTenant(app.id))) {
        return;
      }
      const config = readConfig();
      await runWithProgress(`Download app: ${app.name}`, session, async () => {
        try {
          const paths = await resolveDownloadPaths(root, { appId: app.id, appName: app.name });
          const result = await cleanUnbuild(session.cli(), {
            appId: app.id,
            appName: app.name,
            spaceId: app.spaceId,
            workspaceRoot: root,
            directory: paths.srcDir,
            scriptPath: paths.scriptPath,
            requireCleanGit: config.requireCleanGit,
            cleanup: config.cleanup,
          });
          session.log(
            `Unbuilt ${app.name} to ${result.directory} and wrote ${result.scriptPath ?? "no script"}`,
          );
          void vscode.window.showInformationMessage(
            item?.managed
              ? `Downloaded the published copy of ${app.name} to ${result.directory}. To change the app, edit the development app and publish it again.`
              : `Downloaded ${app.name} to ${result.directory}`,
          );
        } catch (error) {
          if (error instanceof DirtyGitError) {
            const choice = await vscode.window.showWarningMessage(
              error.message,
              "Show git status",
            );
            if (choice === "Show git status") {
              session.log(error.entries.join("\n"));
              void vscode.window.showWarningMessage(error.entries.slice(0, 8).join("\n"));
            }
            return;
          }
          throw error;
        }
      });
    }),
    vscode.commands.registerCommand("qlikForge.downloadSpace", async (item?: SpaceItem) => {
      const space = item?.space;
      if (!space) {
        void vscode.window.showErrorMessage("Select a space to download its apps.");
        return;
      }
      const root = requireWorkspace(session);
      if (!root) {
        return;
      }
      if (!(await confirmTenant())) {
        return;
      }
      const config = readConfig();
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Download all apps in ${space.name}`,
          cancellable: false,
        },
        async (progress) => {
          try {
            const summary = await downloadAppsInSpace(session.cli(), space.id, {
              workspaceRoot: root,
              requireCleanGit: config.requireCleanGit,
              cleanup: config.cleanup,
              onProgress: (appName, index, total) => {
                progress.report({
                  message: `${appName} (${index + 1}/${total})`,
                  increment: total > 0 ? 100 / total : 0,
                });
              },
            });
            reportBatch(session, `Download all apps in ${space.name}`, summary);
          } catch (error) {
            session.showError(error);
          }
        },
      );
    }),
    vscode.commands.registerCommand("qlikForge.updateAllApps", async () => {
      const root = requireWorkspace(session);
      if (!root) {
        return;
      }
      if (!(await confirmTenant())) {
        return;
      }
      const config = readConfig();
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Update all downloaded apps",
          cancellable: false,
        },
        async (progress) => {
          try {
            const summary = await updateAllDownloadedApps(session.cli(), {
              workspaceRoot: root,
              requireCleanGit: config.requireCleanGit,
              cleanup: config.cleanup,
              onProgress: (appName, index, total) => {
                progress.report({
                  message: `${appName} (${index + 1}/${total})`,
                  increment: total > 0 ? 100 / total : 0,
                });
              },
            });
            reportBatch(session, "Update all downloaded apps", summary);
          } catch (error) {
            session.showError(error);
          }
        },
      );
    }),
    vscode.commands.registerCommand("qlikForge.compareWithCloud", async (source?: AppSource) => {
      const item = await resolveSource(session, source);
      if (source && !item) {
        return;
      }
      const target = await resolveCompareTarget(session, item);
      if (!target) {
        return;
      }
      await runWithProgress(`Compare with cloud: ${target.app.name}`, session, async () => {
        const comparison = await compareWithCloud(session.cli(), target.request);
        void reviewChanges(target.app.name, target.request, comparison);
      });
    }),
    vscode.commands.registerCommand("qlikForge.safeBuild", async (source?: AppSource) => {
      const item = await resolveSource(session, source);
      if (source && !item) {
        return;
      }
      const target = await resolveCompareTarget(session, item);
      if (target && (await confirmTenant(target.app.id))) {
        await confirmAndBuild(session, target);
      }
    }),
    vscode.commands.registerCommand("qlikForge.pushScript", async (source?: AppSource) => {
      const item = await resolveSource(session, source);
      if (source && !item) {
        return;
      }
      const target = await resolveCompareTarget(session, item);
      if (target && (await confirmTenant(target.app.id))) {
        await confirmAndPushScript(session, target);
      }
    }),
    vscode.commands.registerCommand(
      "qlikForge.testPersonalSandbox",
      async (target?: AppItem | vscode.Uri) => {
        const root = requireWorkspace(session);
        if (!root) {
          return;
        }
        const selector = await resolveSandboxSelector(target);
        const app = target && "app" in target ? target.app : await findAppForPath(selector ?? "");
        if (!selector || !(await confirmTenant(app?.id))) {
          return;
        }
        const config = readConfig();
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "Test in Personal Sandbox",
            cancellable: false,
          },
          async (progress) => {
            try {
              const result = await testInPersonalSandbox(session.cli(), root, selector, {
                reload: true,
                reloadOptions: {
                  pollIntervalMs: config.reloadPollIntervalMs,
                  timeoutMs: config.reloadTimeoutMs,
                  onProgress: (record) => {
                    progress.report({ message: `Reload ${record.status}` });
                  },
                },
                onProgress: (message) => {
                  progress.report({ message });
                  session.log(message);
                },
              });
              const openLabel = "Open in Qlik Cloud";
              const choice = await vscode.window.showInformationMessage(
                `Sandbox ${result.sandboxAppName} reloaded (${result.reload?.status ?? "skipped"}).`,
                ...(result.cloudUrl ? [openLabel] : []),
              );
              if (choice === openLabel && result.cloudUrl) {
                await vscode.env.openExternal(vscode.Uri.parse(result.cloudUrl));
              }
            } catch (error) {
              session.showError(error);
            }
          },
        );
      },
    ),
    vscode.commands.registerCommand("qlikForge.downloadPublishedApp", (item: AppItem) =>
      vscode.commands.executeCommand("qlikForge.cleanUnbuild", item),
    ),
    vscode.commands.registerCommand("qlikForge.reloadPublishedApp", (item: AppItem) =>
      vscode.commands.executeCommand("qlikForge.reloadApp", item),
    ),
    vscode.commands.registerCommand("qlikForge.showProblems", async (item?: AppItem) => {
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
    }),
    vscode.commands.registerCommand("qlikForge.reloadApp", async (item?: AppItem) => {
      const app = await resolveApp(item);
      if (!app) {
        return;
      }
      if (!(await confirmTenant(app.id))) {
        return;
      }
      if (item?.managed) {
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
      const config = readConfig();
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Reloading ${app.name} in ${tenantName(session)}`,
          cancellable: false,
        },
        async (progress) => {
          try {
            const record = await reloadApp(session.cli(), app.id, {
              pollIntervalMs: config.reloadPollIntervalMs,
              timeoutMs: config.reloadTimeoutMs,
              onProgress: (status) => {
                progress.report({ message: status.status });
                session.log(`Reload ${status.id}: ${status.status}`);
              },
            });
            void vscode.window.showInformationMessage(
              `Reload ${record.status.toLowerCase()} for ${app.name}`,
            );
          } catch (error) {
            session.showError(error);
          }
        },
      );
    }),
    vscode.commands.registerCommand("qlikForge.openInspector", async (source?: AppSource) => {
      try {
        const config = readConfig();
        let directory: string | undefined;
        const item = source instanceof vscode.Uri ? undefined : source;
        if (source instanceof vscode.Uri) {
          directory = await findUnbuiltDirectoryForPath(source.fsPath);
        } else if (item?.app) {
          directory = await findUnbuiltDirectoryForApp(
            item.app.id,
            item.app.name,
            config.unbuildDirectory,
          );
          if (!directory) {
            const choice = await vscode.window.showInformationMessage(
              `No local files found for ${item.app.name}. Download it first?`,
              "Download App",
            );
            if (choice === "Download App") {
              await vscode.commands.executeCommand("qlikForge.cleanUnbuild", item);
              directory = await findUnbuiltDirectoryForApp(
                item.app.id,
                item.app.name,
                config.unbuildDirectory,
              );
            }
          }
        } else {
          directory = await findAnyUnbuiltDirectory();
          if (!directory) {
            const picked = await vscode.window.showOpenDialog({
              canSelectFiles: false,
              canSelectFolders: true,
              canSelectMany: false,
              openLabel: "Inspect unbuilt app",
            });
            directory = picked?.[0]?.fsPath;
          }
        }
        if (!directory) {
          return;
        }
        await InspectorPanel.show(directory);
      } catch (error) {
        session.showError(error);
      }
    }),
    vscode.commands.registerCommand("qlikForge.showInExplorer", async (item?: AppItem) => {
      const app = item && (await downloadedApps()).get(item.app.id);
      if (app) {
        await vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(app.srcDir));
      }
    }),
    vscode.commands.registerCommand("qlikForge.publishSheet", async (item?: AppItem) => {
      const app = await resolveApp(item);
      if (!app) {
        return;
      }
      if (!(await confirmTenant(app.id))) {
        return;
      }
      const sheetId = await vscode.window.showInputBox({
        title: "Publish sheet",
        prompt: "Sheet object id. Leave empty to publish every unpublished sheet.",
      });
      if (sheetId === undefined) {
        return;
      }
      await runWithProgress(`Publishing sheets for ${app.name}`, session, async () => {
        if (sheetId.trim()) {
          await publishSheet(session.cli(), app.id, sheetId.trim());
          void vscode.window.showInformationMessage(`Published sheet ${sheetId.trim()}`);
          return;
        }
        const published = await publishUnpublishedSheets(session.cli(), app.id);
        void vscode.window.showInformationMessage(
          published.length
            ? `Published ${published.length} sheet(s)`
            : "No unpublished sheets found",
        );
      });
    }),
    vscode.commands.registerCommand("qlikForge.downloadAutomation", async (item?: AutomationItem) => {
      const root = requireWorkspace(session);
      if (!root) {
        return;
      }
      if (!(await confirmTenant())) {
        return;
      }
      const automation = item?.automation ?? (await promptAutomation());
      if (!automation) {
        return;
      }
      await runWithProgress(`Download automation: ${automation.name}`, session, async () => {
        const result = await downloadAutomation(session.cli(), root, automation);
        void vscode.window.showInformationMessage(`Downloaded ${result.automation.name}`);
      });
    }),
    vscode.commands.registerCommand("qlikForge.downloadAllAutomations", async () => {
      const root = requireWorkspace(session);
      if (!root) {
        return;
      }
      if (!(await confirmTenant())) {
        return;
      }
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Download all automations",
          cancellable: false,
        },
        async (progress) => {
          try {
            const summary = await downloadAllAutomations(
              session.cli(),
              root,
              (automation, index, total) => {
                progress.report({
                  message: `${automation.name} (${index + 1}/${total})`,
                  increment: total > 0 ? 100 / total : 0,
                });
              },
            );
            reportBatch(session, "Download all automations", summary);
          } catch (error) {
            session.showError(error);
          }
        },
      );
    }),
    vscode.commands.registerCommand("qlikForge.downloadDataProduct", async (item?: DataProductItem) => {
      const root = requireWorkspace(session);
      if (!root) {
        return;
      }
      if (!(await confirmTenant())) {
        return;
      }
      const product = item?.product ?? (await promptDataProduct(session));
      if (!product) {
        return;
      }
      await runWithProgress(`Download data product: ${product.name}`, session, async () => {
        const result = await downloadDataProduct(session.cli(), root, product);
        void vscode.window.showInformationMessage(`Downloaded ${result.product.name}`);
      });
    }),
    vscode.commands.registerCommand("qlikForge.downloadAllDataProducts", async () => {
      const root = requireWorkspace(session);
      if (!root) {
        return;
      }
      if (!(await confirmTenant())) {
        return;
      }
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Download all data products",
          cancellable: false,
        },
        async (progress) => {
          try {
            const summary = await downloadAllDataProducts(
              session.cli(),
              root,
              (product, index, total) => {
                progress.report({
                  message: `${product.name} (${index + 1}/${total})`,
                  increment: total > 0 ? 100 / total : 0,
                });
              },
            );
            reportBatch(session, "Download all data products", summary);
          } catch (error) {
            session.log(error instanceof Error ? error.message : String(error));
          }
        },
      );
    }),
  );
}

interface CompareTarget {
  app: QlikApp;
  request: CompareRequest;
}

async function resolveCompareTarget(
  session: Session,
  item?: Pick<AppItem, "app">,
): Promise<CompareTarget | undefined> {
  const app = await resolveApp(item);
  if (!app) {
    return undefined;
  }
  const config = readConfig();
  const srcDir = await findUnbuiltDirectoryForApp(app.id, app.name, config.unbuildDirectory);
  if (!srcDir) {
    session.showError(new Error(`No local source found for ${app.name}. Run Download App on it first.`));
    return undefined;
  }
  const root = layoutRoot(config.unbuildDirectory);
  const { scriptPath } = await resolveDownloadPaths(root, { appId: app.id, appName: app.name });
  return {
    app,
    request: { appId: app.id, workspaceRoot: root, srcDir, scriptPath, cleanup: config.cleanup },
  };
}

async function confirmAndBuild(session: Session, target: CompareTarget): Promise<void> {
  const { app, request } = target;
  const { publishSheets } = readConfig();
  const tenant = await readTenantName(session);
  let comparison: CloudComparison | undefined;
  await runWithProgress(`Checking ${app.name} against the cloud`, session, async () => {
    comparison = await compareWithCloud(session.cli(), request);
  });
  if (!comparison) {
    return;
  }
  const files = filesToPush(comparison.changes);
  if (files.length === 0) {
    await comparison.dispose();
    void vscode.window.showInformationMessage(
      `Nothing to build for ${app.name}. ${
        comparison.changes.length > 0
          ? "The only differences are ones Safe Build does not push. Use Compare with Cloud to see them, or Push Load Script for the script."
          : "It matches the cloud app."
      }`,
    );
    return;
  }

  const overwritten = overwrittenBy(comparison.changes, files);
  const buildLabel = overwritten.length > 0 ? "Overwrite Cloud Changes" : "Build";
  const choice = await vscode.window.showWarningMessage(
    `Safe Build ${app.name} to ${tenant}?`,
    { modal: true, detail: buildSummary(comparison.changes, files, overwritten) },
    "Review Changes",
    buildLabel,
  );
  if (choice === "Review Changes") {
    await reviewChanges(app.name, request, comparison);
    return;
  }
  await comparison.dispose();
  if (choice !== buildLabel || !(await isStillTenant(session, tenant))) {
    return;
  }
  await runWithProgress(`Safe build: ${app.name}`, session, async () => {
    const result = await buildAndRecord(session.cli(), { ...request, files, publishSheets });
    const published =
      result.publishedSheetIds.length > 0
        ? ` Published ${result.publishedSheetIds.length} sheet(s).`
        : "";
    void vscode.window.showInformationMessage(`Built ${app.name} in ${tenant}.${published}`);
  });
}

/** Menu commands get a sidebar row, or the file or folder clicked in the Explorer. */
async function resolveSource(
  session: Session,
  source?: AppSource,
): Promise<Pick<AppItem, "app"> | undefined> {
  if (!(source instanceof vscode.Uri)) {
    return source;
  }
  const app = await findAppForPath(source.fsPath);
  if (!app?.id) {
    session.showError(new Error("This file does not belong to a downloaded app. Run Download App on the app first."));
    return undefined;
  }
  return { app };
}

async function confirmAndPushScript(session: Session, target: CompareTarget): Promise<void> {
  const { app, request } = target;
  if (vscode.workspace.textDocuments.some((doc) => doc.isDirty && doc.uri.fsPath === request.scriptPath)) {
    session.showError(new Error("Save the load script before you push it."));
    return;
  }
  const tenant = await readTenantName(session);
  let comparison: CloudComparison | undefined;
  await runWithProgress(`Checking the load script of ${app.name}`, session, async () => {
    comparison = await compareScriptWithCloud(session.cli(), request);
  });
  if (!comparison) {
    return;
  }
  const [change] = comparison.changes;
  if (!change) {
    await comparison.dispose();
    void vscode.window.showInformationMessage(`The load script of ${app.name} already matches the cloud app.`);
    return;
  }
  const pushLabel = change.cloudChanged ? "Overwrite Cloud Script" : "Push";
  const warning = change.cloudChanged
    ? "The script in the cloud changed since your last download, and will be overwritten.\n\n"
    : "";
  const choice = await vscode.window.showWarningMessage(
    `Push the load script to ${app.name} in ${tenant}?`,
    {
      modal: true,
      detail: `${warning}This replaces the whole script. The data does not change until the app reloads.`,
    },
    "Review Changes",
    pushLabel,
  );
  if (choice === "Review Changes") {
    await reviewChanges(app.name, request, comparison);
    return;
  }
  await comparison.dispose();
  if (choice !== pushLabel || !(await isStillTenant(session, tenant))) {
    return;
  }
  let pushed = false;
  await runWithProgress(`Push load script: ${app.name}`, session, async () => {
    await pushScript(session.cli(), request);
    pushed = true;
  });
  if (!pushed) {
    return;
  }
  const next = await vscode.window.showInformationMessage(
    `Pushed the load script to ${app.name} in ${tenant}.`,
    "Reload App",
  );
  if (next === "Reload App") {
    await vscode.commands.executeCommand("qlikForge.reloadApp", { app });
  }
}

function tenantName(session: Session): string {
  return session.tenant()?.name ?? "Qlik Cloud";
}

async function readTenantName(session: Session): Promise<string> {
  await session.loadContexts().catch(() => undefined);
  return tenantName(session);
}

/**
 * Asks before working in one tenant with a folder downloaded from another.
 * Folders from before tenants were recorded are not questioned.
 */
async function confirmFolderTenant(hosts: CommandHosts, appId?: string): Promise<boolean> {
  const { session, refreshAll } = hosts;
  const active = await readTenantName(session);
  const root = localRoot();
  const recorded = root ? await findTenantMismatch(root, tenantHost(session.tenant()), appId) : [];
  if (recorded.length === 0) {
    return true;
  }
  const match = session.contexts().find((context) => recorded.includes(tenantHost(context) ?? ""));
  const switchLabel = match ? `Switch to ${match.name}` : undefined;
  const continueLabel = `Continue in ${active}`;
  const choice = await vscode.window.showWarningMessage(
    `This folder belongs to another tenant. Continue in ${active}?`,
    {
      modal: true,
      detail: `The apps in ${root} were downloaded from ${recorded.join(", ")}. The active tenant is ${active}.`,
    },
    ...(switchLabel ? [switchLabel] : []),
    continueLabel,
  );
  if (match && choice === switchLabel) {
    await runWithProgress(`Switching to ${match.name}`, session, () =>
      useContext(session.cli(), match.name),
    );
    await refreshAll();
    void vscode.window.showInformationMessage(`Switched to ${match.name}. Run the command again.`);
    return false;
  }
  return choice === continueLabel;
}

/** A terminal or another window can switch the active tenant while a confirmation is open. */
async function isStillTenant(session: Session, confirmed: string): Promise<boolean> {
  const current = await readTenantName(session);
  if (current === confirmed) {
    return true;
  }
  session.showError(
    new Error(`The active tenant changed from ${confirmed} to ${current}. Nothing was changed in Qlik Cloud.`),
  );
  return false;
}

function buildSummary(changes: ItemChange[], files: string[], overwritten: ItemChange[]): string {
  const pushed = changes.filter(
    (change) => change.localChanged && change.localFile && files.includes(change.localFile),
  );
  const sections = [`Your changes:\n${listItems(pushed)}`];
  if (overwritten.length > 0) {
    sections.unshift(
      `Changed in the cloud since your last download, and will be overwritten:\n${listItems(overwritten)}`,
    );
  }
  return sections.join("\n\n");
}

function listItems(items: ItemChange[]): string {
  const shown = items.slice(0, 12).map((item) => `• ${describeItem(item)}`);
  if (items.length > shown.length) {
    shown.push(`and ${items.length - shown.length} more`);
  }
  return shown.join("\n");
}

async function writeAndOpenWorkflow(
  root: string,
  authMode: GitHubDeployAuthMode,
  forgeVersion: string,
  overwrite: boolean,
): Promise<void> {
  const result = await writeGitHubDeployWorkflow(root, authMode, forgeVersion, { overwrite });
  const document = await vscode.workspace.openTextDocument(result.path);
  await vscode.window.showTextDocument(document);
  const secrets = requiredGitHubSecrets(authMode).join(", ");
  void vscode.window.showInformationMessage(
    `Wrote ${result.relativePath}. Configure GitHub secrets: ${secrets}`,
  );
}

function requireWorkspace(session: Session): string | undefined {
  const config = readConfig();
  const root = layoutRoot(config.unbuildDirectory);
  if (!root) {
    session.showError(new Error("Open a workspace folder before downloading apps."));
    return undefined;
  }
  return root;
}

function reportBatch(session: Session, title: string, summary: BatchSummary): void {
  const message = formatBatchSummary(title, summary);
  session.log(message);
  void vscode.window.showInformationMessage(
    `${title}: ${summary.succeeded.length} succeeded, ${summary.skipped.length} skipped, ${summary.failed.length} failed`,
  );
}

async function resolveSandboxSelector(
  target?: AppItem | vscode.Uri,
): Promise<string | undefined> {
  if (target && "app" in target && target.app) {
    return target.app.id || target.app.name;
  }
  if (target instanceof vscode.Uri) {
    return (await findAppForPath(target.fsPath))?.id || target.fsPath;
  }
  return vscode.window.showInputBox({
    title: "Test in Personal Sandbox",
    prompt: "App id, app name, apps/<App>/src path, or qlik cloud/<App>.app.qvs path",
  });
}

async function resolveApp(item?: Pick<AppItem, "app">): Promise<QlikApp | undefined> {
  if (item?.app) {
    return item.app;
  }
  const id = await vscode.window.showInputBox({
    title: "App id",
    prompt: "Qlik app id",
  });
  if (!id) {
    return undefined;
  }
  const name =
    (await vscode.window.showInputBox({
      title: "App name",
      prompt: "Used for the apps/<App name>/ folder",
      value: id,
    })) ?? id;
  return { id: id.trim(), name: name.trim() };
}

async function promptDataProduct(session: Session): Promise<QlikDataProduct | undefined> {
  if (!(await session.isCliAvailable())) {
    return undefined;
  }
  try {
    const listed = await listDataProducts(session.cli());
    if (!listed.available || listed.products.length === 0) {
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      listed.products.map((product) => ({
        label: product.name,
        description: product.id,
        product,
      })),
      { title: "Download data product" },
    );
    return picked?.product;
  } catch (error) {
    session.log(error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

async function promptAutomation(): Promise<{ id: string; name: string } | undefined> {
  const id = await vscode.window.showInputBox({
    title: "Automation id",
    prompt: "Qlik automation id",
  });
  if (!id) {
    return undefined;
  }
  const name =
    (await vscode.window.showInputBox({
      title: "Automation name",
      prompt: "Used for automations/<name>.json",
      value: id,
    })) ?? id;
  return { id: id.trim(), name: name.trim() };
}

async function promptContextName(): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title: "Use context",
    prompt: "qlik-cli context name",
  });
}

async function promptConnectTenant(): Promise<
  | {
      name: string;
      tenantUrl: string;
      authMethod: "api-key" | "oauth";
      apiKey?: string;
      clientId?: string;
      clientSecret?: string;
    }
  | undefined
> {
  const tenantInput = await vscode.window.showInputBox({
    title: "Connect Tenant",
    prompt: "Tenant URL, for example https://my-tenant.eu.qlikcloud.com",
    placeHolder: "https://my-tenant.eu.qlikcloud.com",
    ignoreFocusOut: true,
    validateInput: (value) => {
      try {
        normalizeTenantUrl(value);
        return undefined;
      } catch (error) {
        return error instanceof Error ? error.message : "Tenant URL is not valid.";
      }
    },
  });
  if (!tenantInput) {
    return undefined;
  }

  const tenantUrl = normalizeTenantUrl(tenantInput);
  const defaultName = defaultContextNameFromTenantUrl(tenantUrl);
  const name = await vscode.window.showInputBox({
    title: "Connect Tenant",
    prompt: "Context name",
    value: defaultName,
    ignoreFocusOut: true,
    validateInput: (value) => {
      try {
        normalizeContextName(value);
        return undefined;
      } catch (error) {
        return error instanceof Error ? error.message : "Context name is not valid.";
      }
    },
  });
  if (!name) {
    return undefined;
  }

  const auth = await vscode.window.showQuickPick(
    [
      {
        label: "Personal API Key",
        description: "Recommended",
        detail: "Works with Section Access and acts as your own user",
        authMethod: "api-key" as const,
      },
      {
        label: "OAuth M2M Client",
        description: "Client ID + Client Secret",
        detail: "Uses a machine-to-machine OAuth client",
        authMethod: "oauth" as const,
      },
    ],
    {
      title: "Connect Tenant",
      placeHolder: "Choose an authentication method",
      ignoreFocusOut: true,
    },
  );
  if (!auth) {
    return undefined;
  }

  if (auth.authMethod === "api-key") {
    const apiKey = await vscode.window.showInputBox({
      title: "Connect Tenant",
      prompt: "Personal API key",
      password: true,
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : "API key is required."),
    });
    if (!apiKey) {
      return undefined;
    }
    return { name: name.trim(), tenantUrl, authMethod: "api-key", apiKey };
  }

  const clientId = await vscode.window.showInputBox({
    title: "Connect Tenant",
    prompt: "OAuth client ID",
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : "Client ID is required."),
  });
  if (!clientId) {
    return undefined;
  }
  const clientSecret = await vscode.window.showInputBox({
    title: "Connect Tenant",
    prompt: "OAuth client secret",
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : "Client secret is required."),
  });
  if (!clientSecret) {
    return undefined;
  }
  return {
    name: name.trim(),
    tenantUrl,
    authMethod: "oauth",
    clientId,
    clientSecret,
  };
}

async function runWithProgress(
  title: string,
  session: Session,
  task: () => Promise<void>,
): Promise<void> {
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: false },
    async () => {
      try {
        await task();
      } catch (error) {
        session.showError(error);
      }
    },
  );
}
