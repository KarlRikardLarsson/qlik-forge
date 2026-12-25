import * as vscode from "vscode";
import type { QlikContext } from "../../core/types";
import type { Session } from "../session";

export class ContextItem extends vscode.TreeItem {
  constructor(readonly context: QlikContext) {
    super(context.name, vscode.TreeItemCollapsibleState.None);
    this.contextValue = context.current ? "activeContext" : "context";
    this.description = context.current ? "active" : "";
    this.tooltip = [context.name, context.server, context.current ? "Active context" : ""]
      .filter(Boolean)
      .join("\n");
    this.iconPath = new vscode.ThemeIcon(context.current ? "pass-filled" : "circle-outline");
    if (!context.current) {
      this.command = {
        command: "qlikForge.useContext",
        title: "Use Context",
        arguments: [this],
      };
    }
  }
}

export class ContextsProvider implements vscode.TreeDataProvider<ContextItem> {
  private readonly emitter = new vscode.EventEmitter<ContextItem | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly session: Session) {}

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(element: ContextItem): vscode.TreeItem {
    return element;
  }

  getChildren(): ContextItem[] {
    return this.session.contexts().map((context) => new ContextItem(context));
  }
}
