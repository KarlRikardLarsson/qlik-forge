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
    .replace(/\bHTTP \d+\b/gi, "the request failed")
    .replace(/\bOAuth client type\b/gi, "GitHub client")
    .replace(/\bOAuth client\b/gi, "GitHub client")
    .replace(/\bteam-client\b/gi, "GitHub client")
    .replace(/Administration > OAuth/gi, "the tenant admin pages");
}

/** A short failure the person can act on. The raw error stays in the log. */
export function plainGitHubFailure(message: string): string {
  const plain = plainGitHubMessage(message);
  const created = /created the GitHub client "[^"]+"/.exec(plain)?.[0];
  const failed = /could not sign in/i.test(plain)
    ? "GitHub could not sign in to the tenant."
    : /did not save|GitHub/i.test(plain)
      ? "GitHub could not save the deploy credentials."
      : "GitHub setup stopped before it finished.";
  return [
    failed,
    created ? `Already created: ${created}.` : "Nothing was changed.",
    "Try GitHub Again continues from here.",
  ].join(" ");
}

export function bullets(lines: string[]): string {
  return lines.map((line) => `• ${line}`).join("\n");
}
