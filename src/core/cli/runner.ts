import { spawn } from "node:child_process";
import { CliNotFoundError } from "../errors";
import type { CliExecutor, CliResult, RunOptions } from "../types";
import { detectCli } from "./detect";
import { formatRedactedCliInvocation } from "./redact";

const DEFAULT_TIMEOUT_MS = 120_000;

export class QlikCliRunner implements CliExecutor {
  constructor(private readonly cliPath = "qlik") {}

  get path(): string {
    return this.cliPath;
  }

  async ensureAvailable(): Promise<string> {
    const detection = await detectCli(this.cliPath);
    if (!detection.found || !detection.resolvedPath) {
      throw new CliNotFoundError(this.cliPath);
    }
    return detection.resolvedPath;
  }

  async run(args: string[], options: RunOptions = {}): Promise<CliResult> {
    const executable = await this.ensureAvailable();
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

      const timer = setTimeout(() => {
        child.kill("SIGTERM");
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
        if (settled) {
          return;
        }
        settled = true;
        if (error.code === "ENOENT") {
          reject(new CliNotFoundError(this.cliPath));
          return;
        }
        reject(error);
      });

      child.on("close", (code) => {
        clearTimeout(timer);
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
