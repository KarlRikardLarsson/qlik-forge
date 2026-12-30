import * as vscode from "vscode";
import { inspectUnbuiltApp } from "../../core/inspect/reader";
import { renderInspectorHtml } from "./html";

interface InspectorMessage {
  type?: string;
  text?: string;
  path?: string;
  /** Line to open, counted from 1. */
  line?: number;
  /** Qlik object id to look up in the file. */
  find?: string;
}

export class InspectorPanel {
  public static current: InspectorPanel | undefined;
  private readonly panel: vscode.WebviewPanel;

  private constructor(panel: vscode.WebviewPanel) {
    this.panel = panel;
    this.panel.onDidDispose(() => {
      InspectorPanel.current = undefined;
    });
    this.panel.webview.onDidReceiveMessage(async (message: InspectorMessage) => {
      if (message.type === "copy" && message.text !== undefined) {
        await vscode.env.clipboard.writeText(message.text);
        void vscode.window.setStatusBarMessage("Copied to clipboard", 2000);
      }
      if (message.type === "open" && message.path) {
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(message.path));
        const position = findPosition(document, message);
        await vscode.window.showTextDocument(document, {
          preview: true,
          selection: new vscode.Range(position, position),
        });
      }
    });
  }

  static async show(directory: string): Promise<void> {
    const inspection = await inspectUnbuiltApp(directory);
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;

    if (InspectorPanel.current) {
      InspectorPanel.current.panel.reveal(column);
      InspectorPanel.current.render(inspection);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "hypersmith.inspector",
      `Inspector: ${inspection.appTitle}`,
      column,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    InspectorPanel.current = new InspectorPanel(panel);
    InspectorPanel.current.render(inspection);
  }

  private render(inspection: Awaited<ReturnType<typeof inspectUnbuiltApp>>): void {
    const nonce = createNonce();
    this.panel.title = `Inspector: ${inspection.appTitle}`;
    this.panel.webview.html = renderInspectorHtml(
      inspection,
      nonce,
      this.panel.webview.cspSource,
    );
  }
}

function findPosition(
  document: vscode.TextDocument,
  { line, find }: InspectorMessage,
): vscode.Position {
  if (line) {
    return new vscode.Position(line - 1, 0);
  }
  const match = find
    ? [...document.getText().matchAll(/"qId"\s*:\s*"([^"]*)"/g)].find((entry) => entry[1] === find)
    : undefined;
  return document.positionAt(match?.index ?? 0);
}

function createNonce(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let value = "";
  for (let i = 0; i < 32; i += 1) {
    value += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return value;
}
