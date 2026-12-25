import { isAbsolute } from "node:path";
import * as vscode from "vscode";
import {
  listEntries,
  listLocalAppFiles,
  listLocalFiles,
  type LocalApp,
  type LocalEntry,
} from "../../core/layout/localFiles";
import type { QlikApp } from "../../core/types";
import { readConfig } from "../config";
import { layoutRoot, workspaceRoot } from "../paths";

class GroupItem extends vscode.TreeItem {
  constructor(
    label: string,
    icon: string,
    readonly children: LocalNode[],
  ) {
    super(label, vscode.TreeItemCollapsibleState.Expanded);
    this.description = String(children.length);
    this.iconPath = new vscode.ThemeIcon(icon);
  }
}

export class LocalAppItem extends vscode.TreeItem {
  /** Same shape as the cloud app item, so app commands accept both. */
  readonly app: QlikApp;

  constructor(readonly local: LocalApp) {
    super(local.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.app = { id: local.id, name: local.name, spaceId: local.spaceId };
    this.contextValue = contextOf(local);
    this.description = local.srcDir ? "" : "load script only";
    this.tooltip = [local.name, local.id, local.srcDir ?? local.scriptPath].filter(Boolean).join("\n");
    this.iconPath = new vscode.ThemeIcon("graph");
  }
}

class EntryItem extends vscode.TreeItem {
  constructor(readonly entry: LocalEntry) {
    super(
      entry.label ?? entry.name,
      entry.isDirectory
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    // Gives the item its file icon, path tooltip, and git colors.
    this.resourceUri = vscode.Uri.file(entry.path);
    if (entry.label) {
      this.description = entry.name;
    }
    this.contextValue = entry.isDirectory ? "localFolder" : "localFile";
    if (!entry.isDirectory) {
      this.command = { command: "vscode.open", title: "Open", arguments: [this.resourceUri] };
    }
  }
}

type LocalNode = GroupItem | LocalAppItem | EntryItem;

/** Downloaded apps, automations, and data products. Works without qlik-cli or a tenant. */
export class LocalFilesProvider implements vscode.TreeDataProvider<LocalNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<LocalNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private watcher: vscode.FileSystemWatcher | undefined;
  private watchedRoot: string | undefined;
  private pending: NodeJS.Timeout | undefined;

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(element: LocalNode): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: LocalNode): Promise<LocalNode[]> {
    if (element instanceof GroupItem) {
      return element.children;
    }
    if (element instanceof LocalAppItem) {
      return (await listLocalAppFiles(element.local)).map((entry) => new EntryItem(entry));
    }
    if (element instanceof EntryItem) {
      return (await listEntries(element.entry.path)).map((entry) => new EntryItem(entry));
    }

    const root = localRoot();
    this.watch(root);
    if (!root) {
      return [];
    }
    const files = await listLocalFiles(root);
    return [
      new GroupItem("Apps", "graph", files.apps.map((app) => new LocalAppItem(app))),
      new GroupItem("Automations", "zap", files.automations.map((entry) => new EntryItem(entry))),
      new GroupItem("Data Products", "package", files.dataProducts.map((entry) => new EntryItem(entry))),
    ].filter((group) => group.children.length > 0);
  }

  dispose(): void {
    clearTimeout(this.pending);
    this.watcher?.dispose();
    this.emitter.dispose();
  }

  /** Shows new downloads without a manual refresh. */
  private watch(root: string | undefined): void {
    if (root === this.watchedRoot) {
      return;
    }
    this.watcher?.dispose();
    this.watcher = undefined;
    this.watchedRoot = root;
    if (!root) {
      return;
    }
    const pattern = new vscode.RelativePattern(
      vscode.Uri.file(root),
      "{apps,qlik cloud,automations,data-products,.qlik-forge}/**",
    );
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern, false, true, false);
    const refreshSoon = (): void => {
      clearTimeout(this.pending);
      this.pending = setTimeout(() => this.refresh(), 500);
    };
    this.watcher.onDidCreate(refreshSoon);
    this.watcher.onDidDelete(refreshSoon);
  }
}

function localRoot(): string | undefined {
  const { unbuildDirectory } = readConfig();
  return workspaceRoot() || isAbsolute(unbuildDirectory) ? layoutRoot(unbuildDirectory) : undefined;
}

function contextOf(app: LocalApp): string {
  if (!app.srcDir) {
    return "localScript";
  }
  return app.id ? "localApp" : "localAppUnlinked";
}
