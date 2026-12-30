import * as vscode from "vscode";
import { detectDataProductsCapability } from "../../core/dataProducts/capability";
import { listDataProducts } from "../../core/dataProducts/catalog";
import { sortByName } from "../../core/sort";
import type { QlikDataProduct } from "../../core/types";
import type { Session } from "../session";

export class DataProductItem extends vscode.TreeItem {
  constructor(readonly product: QlikDataProduct) {
    super(product.name, vscode.TreeItemCollapsibleState.None);
    this.contextValue = "dataProduct";
    this.description = product.activated === false ? "inactive" : "";
    this.tooltip = [product.name, product.id, product.description].filter(Boolean).join("\n");
    this.iconPath = new vscode.ThemeIcon("package");
  }
}

export class DataProductsProvider implements vscode.TreeDataProvider<DataProductItem> {
  private readonly emitter = new vscode.EventEmitter<DataProductItem | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly session: Session) {}

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(element: DataProductItem): vscode.TreeItem {
    return element;
  }

  async getChildren(): Promise<DataProductItem[]> {
    if (!(await this.session.isCliAvailable())) {
      await vscode.commands.executeCommand("setContext", "hypersmith.noDataProducts", false);
      return [];
    }

    try {
      const listed = await listDataProducts(this.session.cli());
      await vscode.commands.executeCommand(
        "setContext",
        "hypersmith.noDataProducts",
        listed.available && listed.products.length === 0,
      );
      if (!listed.available) {
        return [];
      }
      return sortByName(listed.products).map((product) => new DataProductItem(product));
    } catch {
      await vscode.commands.executeCommand("setContext", "hypersmith.noDataProducts", false);
      return [];
    }
  }
}

export async function hasDataProducts(session: Session): Promise<boolean> {
  return (await session.isCliAvailable()) && detectDataProductsCapability(session.cli()).catch(() => false);
}
