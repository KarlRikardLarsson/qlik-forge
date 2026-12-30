import * as vscode from "vscode";

export interface ForgeConfig {
  cliPath: string;
  unbuildDirectory: string;
  requireCleanGit: boolean;
  checksEnabled: boolean;
  updatesEnabled: boolean;
  publishSheets: boolean;
}

/** Settings from before 0.23.0, when Hypersmith was called Qlik Forge. They count until a new one is set. */
export const LEGACY_SECTION = "qlikForge";

export function readConfig(): ForgeConfig {
  const config = vscode.workspace.getConfiguration("hypersmith");
  const legacy = vscode.workspace.getConfiguration(LEGACY_SECTION);
  const read = <T>(key: string): T | undefined => {
    const set = config.inspect<T>(key);
    const isSet = [set?.workspaceFolderValue, set?.workspaceValue, set?.globalValue].some((value) => value !== undefined);
    return isSet ? config.get<T>(key) : (legacy.get<T>(key) ?? config.get<T>(key));
  };
  return {
    cliPath: read<string>("cliPath")?.trim() || "qlik",
    unbuildDirectory: read<string>("unbuild.directory")?.trim() ?? "",
    requireCleanGit: read<boolean>("unbuild.requireCleanGit") ?? true,
    checksEnabled: read<boolean>("checks.enabled") ?? true,
    updatesEnabled: read<boolean>("updates.enabled") ?? true,
    publishSheets: read<boolean>("build.publishSheets") ?? false,
  };
}
