import { parseCliArgs } from "./args";
import { createCliExecutor, executeCommand } from "./commands";
import { mapCliError, UsageError } from "./errors";
import { EXIT } from "./exitCodes";
import { HELP_TEXT } from "./help";
import { formatHumanSuccess, formatJson } from "./output";
import { readCliVersion } from "./version";
import type { CliExecutor } from "../core/types";
import type { GitRunner } from "../core/unbuild/gitCheck";

export interface CliRuntime {
  cli?: CliExecutor;
  git?: GitRunner;
}

export interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runCli(argv: string[], runtime: CliRuntime = {}): Promise<CliRunResult> {
  const parsed = parseCliArgs(argv);
  const succeed = (command: string, data: unknown, human: string): CliRunResult => ({
    exitCode: EXIT.OK,
    stdout: parsed.json ? formatJson({ ok: true, command, data }) : human,
    stderr: "",
  });
  if (parsed.version) {
    const version = readCliVersion();
    return succeed("version", { version }, `${version}\n`);
  }
  if (parsed.help || argv.length === 0) {
    return succeed("help", { help: HELP_TEXT }, HELP_TEXT);
  }

  try {
    if (parsed.error) {
      throw new UsageError(parsed.error);
    }
    const { command, data, human, failure, exitCode = EXIT.OK } = await executeCommand(parsed, {
      cli: runtime.cli ?? createCliExecutor(parsed.qlikPath),
      git: runtime.git,
    });
    if (exitCode === EXIT.OK) {
      return succeed(command, data, human ?? formatHumanSuccess(command, data));
    }
    const error = { ...(failure ?? { code: "BATCH_FAILED", message: "One or more items failed" }), exitCode };
    return {
      exitCode,
      stdout: parsed.json
        ? formatJson({ ok: false, command, data, error })
        : (human ?? formatHumanSuccess(command, data)),
      stderr: "",
    };
  } catch (thrown) {
    const error = mapCliError(thrown);
    const label = thrown instanceof UsageError ? [parsed.command] : [parsed.command, parsed.subcommand];
    const command = label.filter(Boolean).join(" ") || "qlik-forge";
    return {
      exitCode: error.exitCode,
      stdout: parsed.json ? formatJson({ ok: false, command, error }) : "",
      stderr: parsed.json ? "" : `${error.message}\n`,
    };
  }
}
