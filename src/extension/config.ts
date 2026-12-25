import * as vscode from "vscode";

export interface ForgeConfig {
  cliPath: string;
  unbuildDirectory: string;
  requireCleanGit: boolean;
  checksEnabled: boolean;
  updatesEnabled: boolean;
  publishSheets: boolean;
}

export function readConfig(): ForgeConfig {
  const config = vscode.workspace.getConfiguration("qlikForge");
  return {
    cliPath: config.get<string>("cliPath")?.trim() || "qlik",
    unbuildDirectory: config.get<string>("unbuild.directory")?.trim() ?? "",
    requireCleanGit: config.get<boolean>("unbuild.requireCleanGit") ?? true,
    checksEnabled: config.get<boolean>("checks.enabled") ?? true,
    updatesEnabled: config.get<boolean>("updates.enabled") ?? true,
    publishSheets: config.get<boolean>("build.publishSheets") ?? false,
  };
}
