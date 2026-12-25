import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { appVariableSetArgs, assertNoDataFlagAbsent } from "../cli/commands";
import { combinedOutput } from "../cli/runner";
import { AccessDeniedError, CliCommandError, InvalidJsonError } from "../errors";
import { isAccessDeniedResult } from "../parsers/access";
import type { CliExecutor } from "../types";
import { assertAppAccess } from "./preflight";

/** Creates or updates every variable in the file, by name. Other variables in the app are kept. */
export async function setAppVariables(
  cli: CliExecutor,
  appId: string,
  filePath: string,
): Promise<void> {
  const text = await readFile(filePath, "utf8");
  try {
    JSON.parse(text);
  } catch {
    throw new InvalidJsonError([basename(filePath)]);
  }
  await assertAppAccess(cli, appId);
  // qlik-cli reads the path as a glob, so an app folder such as "Sales [EU]" must not be part of it.
  const args = appVariableSetArgs(appId, basename(filePath));
  assertNoDataFlagAbsent(args);
  const result = await cli.run(args, { cwd: dirname(filePath), timeoutMs: 60_000 });
  if (isAccessDeniedResult(result.stdout, result.stderr, result.exitCode)) {
    throw new AccessDeniedError(appId, combinedOutput(result));
  }
  if (result.exitCode !== 0) {
    throw new CliCommandError("qlik app variable set", combinedOutput(result) || `exit ${result.exitCode}`);
  }
}
