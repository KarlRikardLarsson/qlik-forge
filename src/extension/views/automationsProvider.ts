import * as vscode from "vscode";
import { listAutomations } from "../../core/automations/catalog";
import { sortByName } from "../../core/sort";
import type { QlikAutomation } from "../../core/types";
import type { Session } from "../session";

export class AutomationItem extends vscode.TreeItem {
  constructor(readonly automation: QlikAutomation) {
    super(automation.name, vscode.TreeItemCollapsibleState.None);
    this.contextValue = "automation";
    this.description = automation.state === "available" ? "" : automation.state;
    this.tooltip = [automation.name, automation.id, automation.state].filter(Boolean).join("\n");
    this.iconPath = new vscode.ThemeIcon("zap");
  }
}

export class AutomationsProvider implements vscode.TreeDataProvider<AutomationItem> {
  private readonly emitter = new vscode.EventEmitter<AutomationItem | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly session: Session) {}

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(element: AutomationItem): vscode.TreeItem {
    return element;
  }

  async getChildren(): Promise<AutomationItem[]> {
    if (!(await this.session.isCliAvailable()) || this.session.contexts().length === 0) {
      await vscode.commands.executeCommand("setContext", "hypersmith.noAutomations", false);
      return [];
    }

    try {
      const automations = await listAutomations(this.session.cli());
      await vscode.commands.executeCommand(
        "setContext",
        "hypersmith.noAutomations",
        automations.length === 0,
      );
      return sortByName(automations).map((automation) => new AutomationItem(automation));
    } catch (error) {
      this.session.showError(error);
      await vscode.commands.executeCommand("setContext", "hypersmith.noAutomations", true);
      return [];
    }
  }
}
