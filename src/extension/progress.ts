import * as vscode from "vscode";

export function withProgress<T>(
  title: string,
  task: (report: (message: string) => void, token: vscode.CancellationToken) => Promise<T>,
  cancellable = false,
): Promise<T> {
  return Promise.resolve(
    vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable },
      (progress, token) => task((message) => progress.report({ message }), token),
    ),
  );
}

/** User-facing GitHub setup text: no HTTP codes or internal client type names. */
export function plainGitHubMessage(message: string): string {
  return message
    .replace(/\s*\(HTTP \d+\)/gi, "")
    .replace(/\bHTTP \d+\b/gi, "the tenant refused the request")
    .replace(/\bOAuth client type\b/gi, "GitHub client")
    .replace(/\bOAuth client\b/gi, "GitHub client")
    .replace(/\bteam-client\b/gi, "GitHub client")
    .replace(/Administration > OAuth/gi, "the tenant admin pages");
}

export function bullets(lines: string[]): string {
  return lines.map((line) => `• ${line}`).join("\n");
}
