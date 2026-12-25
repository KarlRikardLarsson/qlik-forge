import * as vscode from "vscode";
import { downloadAllAutomations, downloadAutomation } from "../core/automations/download";
import { listDataProducts } from "../core/dataProducts/catalog";
import { downloadAllDataProducts, downloadDataProduct } from "../core/dataProducts/download";
import {
  downloadAppsInSpace,
  formatBatchSummary,
  updateAllDownloadedApps,
} from "../core/batch/apps";
import { publishSheet, publishUnpublishedSheets, safeBuild } from "../core/build/safeBuild";
import { reloadApp } from "../core/build/reload";
import { testInPersonalSandbox } from "../core/sandbox/personal";
import { useContext } from "../core/catalog";
import { connectTenant, formatConnectedUser, removeContext } from "../core/context/connect";
import {
  defaultContextNameFromTenantUrl,
  normalizeContextName,
  normalizeTenantUrl,
} from "../core/context/tenant";
import { DirtyGitError } from "../core/errors";
import { resolveDownloadPaths } from "../core/layout/manifest";
import {
  requiredGitHubSecrets,
  type GitHubDeployAuthMode,
} from "../core/gitops/workflow";
import { WorkflowExistsError, writeGitHubDeployWorkflow } from "../core/gitops/write";
import {
  SemanticLayerExistsError,
  listDownloadedDataProducts,
  readDataProductFile,
  scaffoldSemanticLayer,
} from "../core/semantic/scaffold";
import { cleanUnbuild } from "../core/unbuild/pipeline";
import type { BatchSummary, QlikApp, QlikDataProduct } from "../core/types";
import { readConfig } from "./config";
import { InspectorPanel } from "./inspector/panel";
import {
  findAnyUnbuiltDirectory,
  findUnbuiltDirectoryForApp,
  layoutRoot,
  workspaceRoot,
} from "./paths";
import type { Session } from "./session";
import type { AutomationItem } from "./views/automationsProvider";
import type { DataProductItem } from "./views/dataProductsProvider";
import type { AppItem, SpaceItem } from "./views/spacesAppsProvider";
import type { ContextItem as ContextTreeItem } from "./views/contextsProvider";

export interface CommandHosts {
  session: Session;
  refreshAll: () => Promise<void>;
}

export function registerCommands(
  context: vscode.ExtensionContext,
  hosts: CommandHosts,
): void {
  const { session, refreshAll } = hosts;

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
        await writeAndOpenWorkflow(root, auth.authMode, false);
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
          await writeAndOpenWorkflow(root, auth.authMode, true);
        } catch (overwriteError) {
          session.showError(overwriteError);
        }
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
            `Downloaded ${app.name} to ${result.directory}`,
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
    vscode.commands.registerCommand("qlikForge.safeBuild", async (item?: AppItem) => {
      const app = await resolveApp(item);
      if (!app) {
        return;
      }
      const config = readConfig();
      const directory = await findUnbuiltDirectoryForApp(app.id, app.name, config.unbuildDirectory);
      if (!directory) {
        session.showError(
          new Error(`No local source found for ${app.name}. Run Clean Unbuild on it before Safe Build.`),
        );
        return;
      }
      await runWithProgress(`Safe build: ${app.name}`, session, async () => {
        const result = await safeBuild(session.cli(), {
          appId: app.id,
          directory,
          noReload: true,
          publishSheets: config.publishSheets,
        });
        const published =
          result.publishedSheetIds.length > 0
            ? ` Published ${result.publishedSheetIds.length} sheet(s).`
            : "";
        void vscode.window.showInformationMessage(`Built ${app.name}.${published}`);
      });
    }),
    vscode.commands.registerCommand(
      "qlikForge.testPersonalSandbox",
      async (target?: AppItem | vscode.Uri) => {
        const root = requireWorkspace(session);
        if (!root) {
          return;
        }
        const selector = await resolveSandboxSelector(target);
        if (!selector) {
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
    vscode.commands.registerCommand("qlikForge.reloadApp", async (item?: AppItem) => {
      const app = await resolveApp(item);
      if (!app) {
        return;
      }
      const config = readConfig();
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Reloading ${app.name}`,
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
    vscode.commands.registerCommand("qlikForge.openInspector", async (item?: AppItem) => {
      try {
        const config = readConfig();
        let directory: string | undefined;
        if (item?.app) {
          directory = await findUnbuiltDirectoryForApp(
            item.app.id,
            item.app.name,
            config.unbuildDirectory,
          );
          if (!directory) {
            const choice = await vscode.window.showInformationMessage(
              `No local unbuild found for ${item.app.name}. Download it first?`,
              "Clean Unbuild",
            );
            if (choice === "Clean Unbuild") {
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
    vscode.commands.registerCommand("qlikForge.publishSheet", async (item?: AppItem) => {
      const app = await resolveApp(item);
      if (!app) {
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
    vscode.commands.registerCommand("qlikForge.createSemanticLayer", async (item?: DataProductItem) => {
      const root = requireWorkspace(session);
      if (!root) {
        return;
      }
      const product = item?.product ?? (await promptSemanticLayerProduct(session, root));
      if (!product) {
        return;
      }
      try {
        await writeSemanticLayer(session, root, product, false);
      } catch (error) {
        if (error instanceof SemanticLayerExistsError) {
          const choice = await vscode.window.showWarningMessage(
            `Semantic layer files already exist for ${product.name}. Overwrite them?`,
            { modal: true },
            "Overwrite",
          );
          if (choice !== "Overwrite") {
            return;
          }
          await writeSemanticLayer(session, root, product, true);
          return;
        }
        session.showError(error);
      }
    }),
  );
}

async function writeSemanticLayer(
  session: Session,
  root: string,
  product: QlikDataProduct,
  overwrite: boolean,
): Promise<void> {
  const result = await scaffoldSemanticLayer(root, product, { overwrite });
  const document = await vscode.workspace.openTextDocument(result.modelPath);
  await vscode.window.showTextDocument(document);
  session.log(`Created semantic layer for ${product.name}`);
  void vscode.window.showInformationMessage(`Created semantic layer for ${product.name}`);
}

async function writeAndOpenWorkflow(
  root: string,
  authMode: GitHubDeployAuthMode,
  overwrite: boolean,
): Promise<void> {
  const result = await writeGitHubDeployWorkflow(root, authMode, { overwrite });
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
    return target.fsPath;
  }
  return vscode.window.showInputBox({
    title: "Test in Personal Sandbox",
    prompt: "App id, app name, apps/<App>/src path, or qlik cloud/<App>.app.qvs path",
  });
}

async function resolveApp(item?: AppItem): Promise<QlikApp | undefined> {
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

async function promptSemanticLayerProduct(
  session: Session,
  root: string,
): Promise<QlikDataProduct | undefined> {
  const downloaded = await listDownloadedDataProducts(root);
  const tenantProducts =
    (await session.isCliAvailable())
      ? await listTenantDataProductsQuietly(session)
      : [];
  const byId = new Map<string, QlikDataProduct>();
  for (const product of [...downloaded, ...tenantProducts]) {
    byId.set(product.id, product);
  }
  const products = [...byId.values()].sort((left, right) => left.name.localeCompare(right.name));
  if (products.length > 0) {
    const picked = await vscode.window.showQuickPick(
      [
        ...products.map((product) => ({
          label: product.name,
          description: product.id,
          product,
        })),
        { label: "Open product.json…", description: "Choose a downloaded data product file", product: undefined },
      ],
      { title: "Create semantic layer from data product" },
    );
    if (!picked) {
      return undefined;
    }
    if (picked.product) {
      return picked.product;
    }
  }

  const selected = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: "Use data product",
    filters: { JSON: ["json"] },
  });
  const filePath = selected?.[0]?.fsPath;
  if (!filePath) {
    return undefined;
  }
  return readDataProductFile(filePath);
}

async function listTenantDataProductsQuietly(session: Session): Promise<QlikDataProduct[]> {
  try {
    const listed = await listDataProducts(session.cli());
    return listed.available ? listed.products : [];
  } catch {
    return [];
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
