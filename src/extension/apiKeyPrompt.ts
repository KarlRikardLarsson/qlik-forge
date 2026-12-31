import * as vscode from "vscode";
import { apiKeyFromText, apiKeysPageUrl } from "../core/context/apiKey";

const USE_COPIED = "Use copied key";
const POLL_MS = 400;

/**
 * Opens the tenant's API keys page, watches the clipboard for a Qlik API key JWT,
 * and falls back to a masked input. Never logs the key.
 */
export function askApiKey(title: string, tenantUrl: string): Promise<string | undefined> {
  const page = apiKeysPageUrl(tenantUrl);
  const input = vscode.window.createInputBox();
  input.title = title;
  input.prompt = "Paste an API key, or copy one from the page that opened and choose Use copied key.";
  input.password = true;
  input.ignoreFocusOut = true;
  input.buttons = [{ iconPath: new vscode.ThemeIcon("link-external"), tooltip: "Open API keys" }];

  return new Promise((resolve) => {
    let settled = false;
    let offered: string | undefined;
    const finish = (key: string | undefined): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearInterval(timer);
      focus.dispose();
      resolve(key);
    };

    const offerCopied = async (): Promise<void> => {
      if (settled) {
        return;
      }
      let text = "";
      try {
        text = await vscode.env.clipboard.readText();
      } catch {
        return;
      }
      const key = apiKeyFromText(text);
      if (!key || key === offered) {
        return;
      }
      offered = key;
      const choice = await vscode.window.showInformationMessage(
        "A Qlik API key is on the clipboard.",
        USE_COPIED,
      );
      if (choice === USE_COPIED && !settled) {
        finish(key);
        input.hide();
      }
    };

    const timer = setInterval(() => void offerCopied(), POLL_MS);
    const focus = vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        void offerCopied();
      }
    });
    void offerCopied();

    input.onDidTriggerButton(() => void vscode.env.openExternal(vscode.Uri.parse(page)));
    input.onDidChangeValue(() => (input.validationMessage = undefined));
    input.onDidAccept(() => {
      const key = input.value.trim();
      if (!key) {
        input.validationMessage = "API key is required.";
        return;
      }
      finish(key);
      input.hide();
    });
    input.onDidHide(() => {
      finish(undefined);
      input.dispose();
    });
    input.show();
    // Open the page after the key box is up, so a browser confirmation cannot swallow the first keystroke.
    void vscode.env.openExternal(vscode.Uri.parse(page));
    void vscode.window.showInformationMessage(
      "Generate a key, choose the longest expiry (at least 90 days), and copy it.",
    );
  });
}
