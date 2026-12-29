import { spawn } from "node:child_process";
import { CliCommandError, CliNotFoundError } from "../errors";
import type { CliExecutor, CliResult, RunOptions } from "../types";
import { findCli } from "./detect";
import { formatRedactedCliInvocation } from "./redact";

const DEFAULT_TIMEOUT_MS = 120_000;

export class QlikCliRunner implements CliExecutor {
  private executable: string | undefined;

  constructor(private readonly cliPath = "qlik") {}

  get path(): string {
    return this.cliPath;
  }

  /** Looks on PATH once, not before every command. */
  private async resolveExecutable(): Promise<string> {
    this.executable ??= await findCli(this.cliPath);
    if (!this.executable) {
      throw new CliNotFoundError(this.cliPath);
    }
    return this.executable;
  }

  async run(args: string[], options: RunOptions = {}): Promise<CliResult> {
    const executable = await this.resolveExecutable();
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise<CliResult>((resolve, reject) => {
      const child = spawn(executable, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let settled = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;

      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        // A hung qlik-cli that ignores SIGTERM would keep this process alive.
        killTimer = setTimeout(() => {
          child.kill("SIGKILL");
        }, 5_000);
        if (!settled) {
          settled = true;
          reject(new Error(`${formatRedactedCliInvocation(args)} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      // Decode as a stream: a chunk can end in the middle of a multi-byte character.
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });

      child.on("error", (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        if (killTimer) {
          clearTimeout(killTimer);
        }
        if (settled) {
          return;
        }
        settled = true;
        if (error.code === "ENOENT") {
          this.executable = undefined;
          reject(new CliNotFoundError(this.cliPath));
          return;
        }
        reject(error);
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        if (killTimer) {
          clearTimeout(killTimer);
        }
        if (settled) {
          return;
        }
        settled = true;
        resolve({
          stdout,
          stderr,
          exitCode: code ?? 1,
          command: executable,
          args,
        });
      });
    });
  }
}

export function combinedOutput(result: CliResult): string {
  return `${result.stdout}\n${result.stderr}`.trim();
}

/** Runs a command that must succeed. `name` is what an error message calls it. */
export async function runChecked(
  cli: CliExecutor,
  name: string,
  args: string[],
  timeoutMs: number,
): Promise<CliResult> {
  const result = await cli.run(args, { timeoutMs });
  if (result.exitCode !== 0) {
    throw new CliCommandError(name, combinedOutput(result) || `exit ${result.exitCode}`);
  }
  return result;
}
