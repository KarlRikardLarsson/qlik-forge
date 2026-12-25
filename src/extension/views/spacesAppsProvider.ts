import { join } from "node:path";
import * as vscode from "vscode";
import { listSpacesWithApps } from "../../core/catalog";
import type { QlikApp, QlikSpace } from "../../core/types";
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
    super(space.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = "space";
    this.description = space.type;
    this.tooltip = `${space.name} (${space.type})`;
    this.iconPath = spaceIcon(space.type);
  }
}

export class AppItem extends vscode.TreeItem {
  constructor(readonly app: QlikApp) {
    super(app.name, vscode.TreeItemCollapsibleState.None);
    this.contextValue = "app";
    this.description = app.id;
    this.tooltip = [app.name, app.id, app.description].filter(Boolean).join("\n");
    this.iconPath = new vscode.ThemeIcon("graph");
  }
}

type SpacesNode = SpaceItem | AppItem;

export class SpacesAppsProvider implements vscode.TreeDataProvider<SpacesNode> {
  private readonly emitter = new vscode.EventEmitter<SpacesNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly session: Session) {}

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(element: SpacesNode): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: SpacesNode): Promise<SpacesNode[]> {
    if (element instanceof SpaceItem) {
      return element.apps.map((app) => new AppItem(app));
    }
    if (element instanceof AppItem) {
      return [];
    }

    if (!(await this.session.isCliAvailable())) {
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
      return groups.map((group) => new SpaceItem(group, group.apps));
    } catch (error) {
      this.session.showError(error);
      await vscode.commands.executeCommand("setContext", "qlikForge.noSpaces", true);
      return [];
    }
  }
}
