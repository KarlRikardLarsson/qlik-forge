import { join } from "node:path";
import * as vscode from "vscode";
import { checkApp, type Severity } from "../core/check/app";
import { discoverDownloadedApps } from "../core/layout/manifest";
import type { DownloadedApp } from "../core/types";
import { readConfig } from "./config";
import { layoutRoot, workspaceRoot } from "./paths";
import type { Session } from "./session";

const SEVERITY: Record<Severity, vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
};

/** Shows check results in the Problems panel, and updates them when files change on disk. */
export class AppChecks implements vscode.Disposable {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection("qlikForge");
  private readonly filesByApp = new Map<string, vscode.Uri[]>();
  private readonly changed = new Set<string>();
  private watcher: vscode.FileSystemWatcher | undefined;
  private pending: NodeJS.Timeout | undefined;
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly session: Session) {}

  /** Checks every app, with the current settings. */
  restart(): void {
    this.watcher?.dispose();
    this.watcher = undefined;
    clearTimeout(this.pending);
    this.changed.clear();
    const { checksEnabled, unbuildDirectory } = readConfig();
    if (!checksEnabled || !workspaceRoot()) {
      this.enqueue(async () => this.clear());
      return;
    }
    const root = layoutRoot(unbuildDirectory);
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        vscode.Uri.file(root),
        "{apps/*/src/**/*.json,qlik cloud/*.qvs,.qlik-forge/manifest.json}",
      ),
    );
    const changed = (uri: vscode.Uri): void => {
      this.changed.add(uri.fsPath);
      clearTimeout(this.pending);
      this.pending = setTimeout(() => {
        const paths = [...this.changed];
        this.changed.clear();
        this.enqueue(() => this.check(root, paths));
      }, 500);
    };
    this.watcher.onDidCreate(changed);
    this.watcher.onDidChange(changed);
    this.watcher.onDidDelete(changed);
    this.enqueue(async () => {
      this.clear();
      await this.check(root);
    });
  }

  dispose(): void {
    clearTimeout(this.pending);
    this.watcher?.dispose();
    this.diagnostics.dispose();
  }

  /** One run at a time, so an older result never replaces a newer one. */
  private enqueue(task: () => Promise<void>): void {
    this.running = this.running.then(task).catch((error: unknown) => {
      this.session.log(`App checks failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private clear(): void {
    this.diagnostics.clear();
    this.filesByApp.clear();
  }

  private async check(root: string, changedPaths?: string[]): Promise<void> {
    const apps = await discoverDownloadedApps(root);
    const all = !changedPaths || changedPaths.some((path) => path.endsWith("manifest.json"));
    if (all) {
      this.clear();
    }
    for (const app of apps) {
      if (all || changedPaths.some((path) => belongsTo(root, app, path))) {
        await this.checkOne(root, app);
      }
    }
  }

  private async checkOne(root: string, app: DownloadedApp): Promise<void> {
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const finding of await checkApp(root, app)) {
      const line = finding.line - 1;
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER),
        finding.message,
        SEVERITY[finding.severity],
      );
      diagnostic.source = "Qlik Forge";
      diagnostic.code = finding.rule;
      byFile.set(finding.file, [...(byFile.get(finding.file) ?? []), diagnostic]);
    }
    for (const uri of this.filesByApp.get(app.srcPath) ?? []) {
      this.diagnostics.delete(uri);
    }
    const uris: vscode.Uri[] = [];
    for (const [file, diagnostics] of byFile) {
      const uri = vscode.Uri.file(join(root, file));
      this.diagnostics.set(uri, diagnostics);
      uris.push(uri);
    }
    this.filesByApp.set(app.srcPath, uris);
  }
}

function belongsTo(root: string, app: DownloadedApp, path: string): boolean {
  const relative = vscode.Uri.file(path).path.slice(vscode.Uri.file(root).path.length + 1).normalize("NFC");
  return (
    relative.startsWith(`${app.srcPath.normalize("NFC")}/`) || relative === app.scriptPath.normalize("NFC")
  );
}
