import * as vscode from "vscode";
import { listContexts } from "../../core/catalog";
import type { QlikContext } from "../../core/types";
import type { Session } from "../session";

export class ContextItem extends vscode.TreeItem {
  constructor(readonly context: QlikContext) {
    super(context.name, vscode.TreeItemCollapsibleState.None);
    this.contextValue = "context";
    this.description = context.current ? "active" : context.serverType ?? "";
    this.tooltip = [context.name, context.server, context.current ? "Active context" : ""]
      .filter(Boolean)
      .join("\n");
    this.iconPath = new vscode.ThemeIcon(context.current ? "pass-filled" : "circle-outline");
    this.command = {
      command: "qlikForge.useContext",
      title: "Use Context",
      arguments: [this],
    };
  }
}

export class ContextsProvider implements vscode.TreeDataProvider<ContextItem> {
  private readonly emitter = new vscode.EventEmitter<ContextItem | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private contexts: QlikContext[] = [];

  constructor(private readonly session: Session) {}

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(element: ContextItem): vscode.TreeItem {
    return element;
  }

  async getChildren(): Promise<ContextItem[]> {
    if (!(await this.session.isCliAvailable())) {
      this.contexts = [];
      await vscode.commands.executeCommand("setContext", "qlikForge.noContexts", false);
      return [];
    }

    try {
      this.contexts = await listContexts(this.session.cli());
      await vscode.commands.executeCommand(
        "setContext",
        "qlikForge.noContexts",
        this.contexts.length === 0,
      );
      return this.contexts.map((context) => new ContextItem(context));
    } catch (error) {
      this.session.showError(error);
      await vscode.commands.executeCommand("setContext", "qlikForge.noContexts", true);
      return [];
    }
  }
}
