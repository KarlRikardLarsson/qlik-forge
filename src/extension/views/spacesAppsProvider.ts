import { join } from "node:path";
import * as vscode from "vscode";
import { listSpacesWithApps } from "../../core/catalog";
import type { QlikApp, QlikSpace } from "../../core/types";
import { downloadedApps } from "../paths";
import type { Session } from "../session";

const SPACE_ICONS_DIR = join(__dirname, "..", "..", "..", "media", "spaces");
const SPACE_ICON_TYPES = ["personal", "shared", "data", "managed"];

function spaceIcon(type: string): vscode.TreeItem["iconPath"] {
  const name = type.toLowerCase();
  if (!SPACE_ICON_TYPES.includes(name)) {
    return new vscode.ThemeIcon("folder");
  }
  return {
    light: vscode.Uri.file(join(SPACE_ICONS_DIR, `${name}-light.svg`)),
    dark: vscode.Uri.file(join(SPACE_ICONS_DIR, `${name}-dark.svg`)),
  };
}

export class SpaceItem extends vscode.TreeItem {
  constructor(
    readonly space: QlikSpace,
    readonly apps: QlikApp[],
  ) {
    super(
      space.name,
      apps.length > 0
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    this.contextValue = apps.length > 0 ? "space" : "emptySpace";
    this.description = apps.length > 0 ? `${apps.length} ${apps.length === 1 ? "app" : "apps"}` : "no apps";
    this.tooltip = `${space.name}\n${space.type} space`;
    this.iconPath = spaceIcon(space.type);
  }
}

export class AppItem extends vscode.TreeItem {
  constructor(
    readonly app: QlikApp,
    downloaded: boolean,
  ) {
    super(app.name, vscode.TreeItemCollapsibleState.None);
    this.contextValue = downloaded ? "downloadedApp" : "app";
    this.description = downloaded ? "local" : "";
    this.tooltip = [app.name, app.id, app.description, downloaded ? "Downloaded to the open folder" : ""]
      .filter(Boolean)
      .join("\n");
    this.iconPath = new vscode.ThemeIcon("graph");
  }
}

type SpacesNode = SpaceItem | AppItem;

export class SpacesAppsProvider implements vscode.TreeDataProvider<SpacesNode> {
  private readonly emitter = new vscode.EventEmitter<SpacesNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  private groups: SpaceItem[] | undefined;

  constructor(private readonly session: Session) {}

  refresh(): void {
    this.groups = undefined;
    this.emitter.fire(undefined);
  }

  /** Updates which apps are marked as downloaded, without listing the cloud apps again. */
  refreshDownloaded(): void {
    if (this.groups) {
      this.emitter.fire(undefined);
    }
  }

  getTreeItem(element: SpacesNode): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: SpacesNode): Promise<SpacesNode[]> {
    if (element instanceof SpaceItem) {
      const downloaded = await downloadedApps();
      return element.apps.map((app) => new AppItem(app, downloaded.has(app.id)));
    }
    if (element instanceof AppItem) {
      return [];
    }

    if (this.groups) {
      return this.groups;
    }
    if (!(await this.session.isCliAvailable()) || this.session.contexts().length === 0) {
      await vscode.commands.executeCommand("setContext", "qlikForge.noSpaces", false);
      return [];
    }

    try {
      const groups = await listSpacesWithApps(this.session.cli());
      await vscode.commands.executeCommand(
        "setContext",
        "qlikForge.noSpaces",
        groups.length === 0,
      );
      this.groups = groups.map((group) => new SpaceItem(group, group.apps));
      return this.groups;
    } catch (error) {
      this.session.showError(error);
      await vscode.commands.executeCommand("setContext", "qlikForge.noSpaces", true);
      return [];
    }
  }
}
