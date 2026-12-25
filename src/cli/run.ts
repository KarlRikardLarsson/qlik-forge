import { parseCliArgs } from "./args";
import { createCliExecutor, executeCommand, UsageError } from "./commands";
import { mapCliError } from "./errors";
import { EXIT } from "./exitCodes";
import { HELP_TEXT } from "./help";
import { formatHumanSuccess, formatJson } from "./output";
import { readCliVersion } from "./version";
import type { CliExecutor } from "../core/types";
import type { GitRunner } from "../core/unbuild/gitCheck";

export interface CliRuntime {
  cli?: CliExecutor;
  git?: GitRunner;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

export interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runCli(argv: string[], runtime: CliRuntime = {}): Promise<CliRunResult> {
  let stdout = "";
  let stderr = "";
  const writeOut = runtime.stdout ?? ((text: string) => {
    stdout += text;
  });
  const writeErr = runtime.stderr ?? ((text: string) => {
    stderr += text;
  });

  const parsed = parseCliArgs(argv);
  if (parsed.version) {
    const version = readCliVersion();
    writeOut(parsed.json ? formatJson({ ok: true, command: "version", data: { version } }) : `${version}\n`);
    return { exitCode: EXIT.OK, stdout, stderr };
  }
  if (parsed.help || argv.length === 0) {
    writeOut(parsed.json ? formatJson({ ok: true, command: "help", data: { help: HELP_TEXT } }) : HELP_TEXT);
    return { exitCode: EXIT.OK, stdout, stderr };
  }
  if (parsed.error) {
    return writeFailure(parsed.json, parsed.command ?? "qlik-forge", "USAGE", parsed.error, EXIT.USAGE, writeOut, writeErr, () => ({
      exitCode: EXIT.USAGE,
      stdout,
      stderr,
    }));
  }

  try {
    const result = await executeCommand(parsed, {
      cli: runtime.cli ?? createCliExecutor(parsed.qlikPath),
      git: runtime.git,
    });
    const exitCode = result.exitCode ?? EXIT.OK;
    if (parsed.json) {
      if (exitCode === EXIT.OK) {
        writeOut(formatJson({ ok: true, command: result.command, data: result.data }));
      } else {
        writeOut(
          formatJson({
            ok: false,
            command: result.command,
            data: result.data,
            error: {
              ...(result.failure ?? { code: "BATCH_FAILED", message: "One or more items failed" }),
              exitCode,
            },
          }),
        );
      }
    } else {
      writeOut(result.human ?? formatHumanSuccess(result.command, result.data));
    }
    return { exitCode, stdout, stderr };
  } catch (error) {
    if (error instanceof UsageError) {
      return writeFailure(
        parsed.json,
        parsed.command ?? "qlik-forge",
        "USAGE",
        error.message,
        EXIT.USAGE,
        writeOut,
        writeErr,
        () => ({ exitCode: EXIT.USAGE, stdout, stderr }),
      );
    }
    const mapped = mapCliError(error);
    return writeFailure(
      parsed.json,
      [parsed.command, parsed.subcommand].filter(Boolean).join(" ") || "qlik-forge",
      mapped.code,
      mapped.message,
      mapped.exitCode,
      writeOut,
      writeErr,
      () => ({ exitCode: mapped.exitCode, stdout, stderr }),
      mapped.log,
    );
  }
}

function writeFailure(
  json: boolean,
  command: string,
  code: string,
  message: string,
  exitCode: number,
  writeOut: (text: string) => void,
  writeErr: (text: string) => void,
  done: () => CliRunResult,
  log?: string[],
): CliRunResult {
  if (json) {
    writeOut(formatJson({ ok: false, command, error: { code, message, exitCode, log } }));
  } else {
    writeErr(`${message}\n`);
  }
  return done();
}
