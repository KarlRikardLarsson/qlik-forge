import {
  appGetArgs,
  appObjectListWithDataArgs,
  appObjectPropertiesArgs,
} from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import { AccessDeniedError, CliCommandError } from "../errors";
import { isAccessDeniedResult } from "../parsers/access";
import { parseAppObjects } from "../parsers/objects";
import type { CliExecutor } from "../types";

export interface PreflightResult {
  appId: string;
  opened: boolean;
}

/**
 * Verify the target app exists and can be opened with data before any build.
 * qlik-cli can create empty junk apps when a build is attempted without access.
 */
export async function assertAppAccess(
  cli: CliExecutor,
  appId: string,
): Promise<PreflightResult> {
  const getting = cli.run(appGetArgs(appId), { timeoutMs: 30_000 });
  const opening = openAppWithData(cli, appId);
  // Reported below, after the clearer errors from app get.
  opening.catch(() => undefined);
  const getResult = await getting;
  if (isAccessDeniedResult(getResult.stdout, getResult.stderr, getResult.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(getResult));
  }
  if (getResult.exitCode !== 0) {
    throw new CliCommandError("qlik app get", combinedOutput(getResult) || `exit ${getResult.exitCode}`);
  }

  const opened = await opening;
  if (!opened) {
    throw new CliCommandError(
      "qlik app object properties",
      `Could not open app ${appId} with data.`,
    );
  }

  return { appId, opened: true };
}

async function openAppWithData(cli: CliExecutor, appId: string): Promise<boolean> {
  const direct = await cli.run(appObjectPropertiesArgs("appprops", appId), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(direct.stdout, direct.stderr, direct.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(direct));
  }
  if (direct.exitCode === 0) {
    return true;
  }

  const listResult = await cli.run(appObjectListWithDataArgs(appId), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(listResult.stdout, listResult.stderr, listResult.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(listResult));
  }
  if (listResult.exitCode !== 0) {
    throw new CliCommandError(
      "qlik app object properties",
      combinedOutput(direct) || combinedOutput(listResult) || `exit ${direct.exitCode}`,
    );
  }

  const appProps = parseAppObjects(listResult.stdout || listResult.stderr).find(
    (object) => object.type.toLowerCase() === "appprops",
  );
  if (!appProps) {
    return listResult.exitCode === 0;
  }

  const retry = await cli.run(appObjectPropertiesArgs(appProps.id, appId), { timeoutMs: 60_000 });
  if (isAccessDeniedResult(retry.stdout, retry.stderr, retry.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(retry));
  }
  if (retry.exitCode !== 0) {
    throw new CliCommandError(
      "qlik app object properties",
      combinedOutput(retry) || `exit ${retry.exitCode}`,
    );
  }
  return true;
}
