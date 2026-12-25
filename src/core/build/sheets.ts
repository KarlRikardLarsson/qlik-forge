import { appObjectLayoutArgs, appObjectListArgs, appObjectPublishArgs, assertNoDataFlagAbsent } from "../cli/commands";
import { runChecked } from "../cli/runner";
import { mapParallel } from "../parallel";
import { asRecord, extractJsonPayload, readBoolean } from "../parsers/json";
import { parseAppObjects, type AppObjectInfo } from "../parsers/objects";
import type { CliExecutor } from "../types";
import { assertAppAccess } from "./preflight";

const PARALLEL_CHECKS = 4;

/**
 * Whether everyone in the space can see the sheet. Undefined when Qlik Cloud does not say.
 * Only the layout tells: neither the list of objects nor a downloaded file does.
 */
export async function readPublicState(cli: CliExecutor, appId: string, sheetId: string): Promise<boolean | undefined> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { stdout, exitCode } = await cli.run(appObjectLayoutArgs(sheetId, appId), { timeoutMs: 60_000 });
    if (exitCode === 0) {
      return readBoolean(asRecord(asRecord(extractJsonPayload(stdout))?.qMeta), ["published"]);
    }
  }
  return undefined;
}

/** The sheets that only their owner sees, as far as the active login can see them. */
export async function listPrivateSheets(cli: CliExecutor, appId: string): Promise<AppObjectInfo[]> {
  await assertAppAccess(cli, appId);
  const { stdout } = await runChecked(cli, "qlik app object ls", appObjectListArgs(appId), 60_000);
  const sheets = parseAppObjects(stdout).filter(({ type }) => type.toLowerCase() === "sheet");
  const states = await mapParallel(sheets, PARALLEL_CHECKS, ({ id }) => readPublicState(cli, appId, id));
  return sheets.filter((_, index) => states[index] === false);
}

/** Makes the sheets public. */
export async function publishSheets(cli: CliExecutor, appId: string, sheetIds: string[]): Promise<void> {
  await assertAppAccess(cli, appId);
  for (const sheetId of sheetIds) {
    const args = appObjectPublishArgs(sheetId, appId);
    assertNoDataFlagAbsent(args);
    await runChecked(cli, "qlik app object publish", args, 30_000);
  }
}
