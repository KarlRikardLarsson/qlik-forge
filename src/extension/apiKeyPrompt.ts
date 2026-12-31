import * as vscode from "vscode";
import { apiKeysPageUrl, plausibleQlikApiKey } from "../core/context/apiKey";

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
  input.prompt = "Paste an API key, or copy one from the page that opened.";
  input.password = true;
  input.ignoreFocusOut = true;
  const openPage: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon("link-external"),
    tooltip: "Open API keys",
  };
  const copiedButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon("clippy"),
    tooltip: USE_COPIED,
  };
  input.buttons = [openPage];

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
      if (settled) {
        return;
      }
      const key = plausibleQlikApiKey(text, tenantUrl);
      if (!key || key === offered) {
        return;
      }
      offered = key;
      input.validationMessage = undefined;
      input.prompt = "A Qlik API key is on the clipboard. Choose Use copied key.";
      input.buttons = [copiedButton, openPage];
    };

    const timer = setInterval(() => void offerCopied(), POLL_MS);
    const focus = vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        void offerCopied();
      }
    });
    void offerCopied();

    input.onDidTriggerButton((button) => {
      if (button === copiedButton && offered && !settled) {
        finish(offered);
        input.hide();
        return;
      }
      void vscode.env.openExternal(vscode.Uri.parse(page));
    });
    input.onDidChangeValue(() => (input.validationMessage = undefined));
    input.onDidAccept(() => {
      if (!input.value.trim()) {
        input.validationMessage = "API key is required.";
        return;
      }
      const key = plausibleQlikApiKey(input.value, tenantUrl);
      if (!key) {
        input.validationMessage = "Paste a Qlik API key for this tenant.";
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
  });
}
