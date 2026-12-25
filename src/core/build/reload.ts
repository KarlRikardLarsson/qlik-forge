import { reloadCreateArgs, reloadGetArgs, reloadLogArgs } from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import { CliCommandError, ReloadFailedError } from "../errors";
import {
  isReloadActive,
  isReloadFailure,
  isReloadSuccess,
  parseReloadRecord,
} from "../parsers/reload";
import type { CliExecutor, ReloadRecord } from "../types";
import { assertAppAccess } from "./preflight";

export interface ReloadOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (record: ReloadRecord) => void;
}

export async function createReload(cli: CliExecutor, appId: string): Promise<ReloadRecord> {
  await assertAppAccess(cli, appId);

  const created = await cli.run(reloadCreateArgs(appId), { timeoutMs: 30_000 });
  if (created.exitCode !== 0) {
    throw new CliCommandError(
      "qlik reload create",
      combinedOutput(created) || `exit ${created.exitCode}`,
    );
  }

  const initial = parseReloadRecord(created.stdout || created.stderr);
  if (!initial) {
    throw new CliCommandError("qlik reload create", "Could not parse reload id from CLI output.");
  }
  return initial;
}

export async function reloadApp(
  cli: CliExecutor,
  appId: string,
  options: ReloadOptions = {},
): Promise<ReloadRecord> {
  const initial = await createReload(cli, appId);
  return pollReload(cli, appId, initial.id, options);
}

/** The full script log, or Qlik Cloud's short summary when the full log is not available. */
async function fetchReloadLog(
  cli: CliExecutor,
  appId: string,
  record: ReloadRecord,
): Promise<string[]> {
  // The reload has already failed: a missing log must not hide that error.
  const result = await cli
    .run(reloadLogArgs(appId, record.id), { timeoutMs: 60_000 })
    .catch(() => undefined);
  const full = result?.exitCode === 0 ? logLines(result.stdout) : [];
  return full.length > 0 ? full : logLines(record.log);
}

export function logLines(log = ""): string[] {
  return log
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}

export async function pollReload(
  cli: CliExecutor,
  appId: string,
  reloadId: string,
  options: ReloadOptions = {},
): Promise<ReloadRecord> {
  const pollIntervalMs = options.pollIntervalMs ?? 2000;
  const timeoutMs = options.timeoutMs ?? 600_000;
  const sleep = options.sleep ?? defaultSleep;
  const started = Date.now();

  while (Date.now() - started <= timeoutMs) {
    const result = await cli.run(reloadGetArgs(reloadId), { timeoutMs: 30_000 });
    if (result.exitCode !== 0) {
      throw new CliCommandError(
        "qlik reload get",
        combinedOutput(result) || `exit ${result.exitCode}`,
      );
    }
    const record = parseReloadRecord(result.stdout || result.stderr);
    if (!record) {
      throw new CliCommandError("qlik reload get", "Could not parse reload status.");
    }
    options.onProgress?.(record);

    if (isReloadSuccess(record.status)) {
      return record;
    }
    if (isReloadFailure(record.status)) {
      throw new ReloadFailedError(appId, record, await fetchReloadLog(cli, appId, record));
    }
    if (!isReloadActive(record.status) && record.status !== "SUCCEEDED") {
      throw new CliCommandError("qlik reload get", `Unexpected reload status ${record.status}`);
    }
    await sleep(pollIntervalMs);
  }

  throw new CliCommandError("qlik reload get", `Reload ${reloadId} timed out after ${timeoutMs}ms`);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
