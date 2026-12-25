import * as vscode from "vscode";

export function withProgress<T>(
  title: string,
  task: (report: (message: string) => void) => Promise<T>,
): Promise<T> {
  return Promise.resolve(
    vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: false },
      (progress) => task((message) => progress.report({ message })),
    ),
  );
}

export function bullets(lines: string[]): string {
  return lines.map((line) => `• ${line}`).join("\n");
}
