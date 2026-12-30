import { join } from "node:path";
import * as vscode from "vscode";
import { MANIFEST_GLOBS } from "../core/layout/paths";
import { checkApp, type Severity } from "../core/check/app";
import { errorMessage } from "../core/errors";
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

/** What the checks found in one app, without the notes. */
export interface AppProblems {
  errors: number;
  warnings: number;
  /** The first error, or the first warning when there are no errors. */
  first: { uri: vscode.Uri; line: number };
}

/** Shows check results in the Problems panel, and updates them when files change on disk. */
export class AppChecks implements vscode.Disposable {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection("hypersmith");
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  /** Fires when the problems of one or more apps may have changed. */
  readonly onDidChange = this.changeEmitter.event;
  private readonly problemsByFolder = new Map<string, AppProblems>();
  private readonly filesByApp = new Map<string, vscode.Uri[]>();
  private readonly changed = new Set<string>();
  private watcher: vscode.FileSystemWatcher | undefined;
  private saved: vscode.Disposable | undefined;
  private pending: NodeJS.Timeout | undefined;
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly session: Session) {}

  /** The errors and warnings in an app, by its source folder. */
  problems(srcDir: string): AppProblems | undefined {
    return this.problemsByFolder.get(srcDir);
  }

  /** Checks every app, with the current settings. */
  restart(): void {
    this.saved?.dispose();
    this.watcher?.dispose();
    this.watcher = undefined;
    clearTimeout(this.pending);
    this.changed.clear();
    const { checksEnabled, unbuildDirectory } = readConfig();
    if (!checksEnabled || !workspaceRoot()) {
      this.enqueue(async () => {
        this.clear();
        this.changeEmitter.fire();
      });
      return;
    }
    const root = layoutRoot(unbuildDirectory);
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        vscode.Uri.file(root),
        `{apps/*/src/**/*.json,qlik cloud/*.qvs,${MANIFEST_GLOBS.join(",")}}`,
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
    // On Linux, the watcher can miss files in a folder that was just created, such as a new download.
    this.saved = vscode.workspace.onDidSaveTextDocument(({ uri }) => changed(uri));
    this.enqueue(async () => {
      this.clear();
      await this.check(root);
    });
  }

  dispose(): void {
    clearTimeout(this.pending);
    this.saved?.dispose();
    this.watcher?.dispose();
    this.diagnostics.dispose();
    this.changeEmitter.dispose();
  }

  /** One run at a time, so an older result never replaces a newer one. */
  private enqueue(task: () => Promise<void>): void {
    this.running = this.running.then(task).catch((error: unknown) => {
      this.session.log(`App checks failed: ${errorMessage(error)}`);
    });
  }

  private clear(): void {
    this.diagnostics.clear();
    this.filesByApp.clear();
    this.problemsByFolder.clear();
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
    this.changeEmitter.fire();
  }

  private async checkOne(root: string, app: DownloadedApp): Promise<void> {
    const byFile = new Map<string, vscode.Diagnostic[]>();
    const findings = await checkApp(root, app);
    for (const finding of findings) {
      const line = finding.line - 1;
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER),
        finding.message,
        SEVERITY[finding.severity],
      );
      diagnostic.source = "Hypersmith";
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

    const errors = findings.filter((finding) => finding.severity === "error");
    const warnings = findings.filter((finding) => finding.severity === "warning");
    const first = errors[0] ?? warnings[0];
    const srcDir = join(root, app.srcPath);
    if (first) {
      this.problemsByFolder.set(srcDir, {
        errors: errors.length,
        warnings: warnings.length,
        first: { uri: vscode.Uri.file(join(root, first.file)), line: first.line - 1 },
      });
    } else {
      this.problemsByFolder.delete(srcDir);
    }
  }
}

function belongsTo(root: string, app: DownloadedApp, path: string): boolean {
  const relative = vscode.Uri.file(path).path.slice(vscode.Uri.file(root).path.length + 1).normalize("NFC");
  return (
    relative.startsWith(`${app.srcPath.normalize("NFC")}/`) || relative === app.scriptPath.normalize("NFC")
  );
}
