import * as vscode from "vscode";
import { DEFAULT_TIMESTAMP_FIELDS, type UnbuildCleanupOptions } from "../core/types";

export interface ForgeConfig {
  cliPath: string;
  unbuildDirectory: string;
  requireCleanGit: boolean;
  cleanup: UnbuildCleanupOptions;
  checksEnabled: boolean;
  updatesEnabled: boolean;
  publishSheets: boolean;
  reloadPollIntervalMs: number;
  reloadTimeoutMs: number;
}

export function readConfig(): ForgeConfig {
  const config = vscode.workspace.getConfiguration("qlikForge");
  const timestampFields = config.get<string[]>("unbuild.timestampFields") ?? [
    ...DEFAULT_TIMESTAMP_FIELDS,
  ];

  return {
    cliPath: config.get<string>("cliPath")?.trim() || "qlik",
    unbuildDirectory: config.get<string>("unbuild.directory")?.trim() ?? "",
    requireCleanGit: config.get<boolean>("unbuild.requireCleanGit") ?? true,
    cleanup: {
      stripTimestamps: config.get<boolean>("unbuild.stripTimestamps") ?? true,
      timestampFields,
      redactSecrets: config.get<boolean>("unbuild.redactSecrets") ?? true,
    },
    checksEnabled: config.get<boolean>("checks.enabled") ?? true,
    updatesEnabled: config.get<boolean>("updates.enabled") ?? true,
    publishSheets: config.get<boolean>("build.publishSheets") ?? false,
    reloadPollIntervalMs: config.get<number>("reload.pollIntervalMs") ?? 2000,
    reloadTimeoutMs: config.get<number>("reload.timeoutMs") ?? 600_000,
  };
}
