import {
  licenseAssignmentListArgs,
  licenseOverviewArgs,
  licenseSettingsArgs,
} from "../cli/commands";
import { errorMessage } from "../errors";
import { asArray, asRecord, extractJsonPayload, readBoolean, readString } from "../parsers/json";
import type { CliExecutor } from "../types";

const HOW_TO_ASSIGN =
  "in Qlik Cloud under Administration > Manage users > All users > Change entitlements";

/**
 * Says what to do when the client's user has no Professional license and cannot get one
 * automatically. Only reads: licenses cost money, so a person assigns them.
 */
export async function findLicenseProblem(
  cli: CliExecutor,
  subject: string,
  clientName: string,
): Promise<string | undefined> {
  try {
    const assignments = asArray(await read(cli, licenseAssignmentListArgs())).map(asRecord);
    const types = assignments
      .filter(
        (entry) =>
          normalize(readString(entry, ["subject"])) === normalize(subject) &&
          // More licenses are assigned than the subscription has.
          readBoolean(entry, ["excess"]) !== true,
      )
      .map((entry) => readString(entry, ["type"])?.toLowerCase());
    if (types.includes("professional")) {
      return undefined;
    }

    const overview = asRecord(await read(cli, licenseOverviewArgs()));
    const allotment = asArray(overview?.allotments)
      .map(asRecord)
      .find((entry) => readString(entry, ["name"])?.toLowerCase() === "professional");
    const { units, unitsUsed, overage = 0 } = allotment ?? {};
    if (typeof units !== "number" || typeof unitsUsed !== "number") {
      return unknown(clientName, "the subscription does not list Professional licenses");
    }
    const problem = `"${clientName}" has ${types.includes("analyzer") ? "only an Analyzer license" : "no Qlik license"}, so deploys will probably fail with "403 Forbidden".`;
    // -1 means that the subscription has no upper limit.
    if (overage !== -1 && unitsUsed >= units + Number(overage)) {
      return `${problem} All ${units} Professional licenses are in use. Free one or add more, and then give it Professional ${HOW_TO_ASSIGN}.`;
    }

    const settings = asRecord(await read(cli, licenseSettingsArgs()));
    if (types.length === 0 && readBoolean(settings, ["autoAssignProfessional"])) {
      return undefined;
    }
    return `${problem} Give it Professional ${HOW_TO_ASSIGN}.`;
  } catch (error) {
    return unknown(clientName, errorMessage(error));
  }
}

function unknown(clientName: string, reason: string): string {
  return `Could not check whether "${clientName}" has a Qlik license: ${reason.replace(/\.$/, "")}. If a deploy fails with "403 Forbidden", give it Professional ${HOW_TO_ASSIGN}.`;
}

async function read(cli: CliExecutor, args: string[]): Promise<unknown> {
  const result = await cli.run(args, { timeoutMs: 60_000 });
  const payload = result.exitCode === 0 ? extractJsonPayload(result.stdout) : undefined;
  if (payload === undefined) {
    throw new Error(
      result.stderr.trim().split(/\r?\n/)[0] || `qlik ${args.slice(0, 3).join(" ")} gave no answer`,
    );
  }
  return payload;
}

function normalize(subject: string | undefined): string | undefined {
  return subject?.replace(/[\\/]+/g, "\\").toLowerCase();
}
