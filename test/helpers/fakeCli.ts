import type { CliExecutor, CliResult, RunOptions } from "../../src/core/types";

export interface RecordedCall {
  args: string[];
  options?: RunOptions;
}

export class FakeCli implements CliExecutor {
  readonly calls: RecordedCall[] = [];

  constructor(
    private readonly handler: (
      args: string[],
      options?: RunOptions,
    ) => Promise<Partial<CliResult>> | Partial<CliResult>,
  ) {}

  async run(args: string[], options?: RunOptions): Promise<CliResult> {
    this.calls.push({ args, options });
    const partial = await this.handler(args, options);
    return {
      stdout: partial.stdout ?? "",
      stderr: partial.stderr ?? "",
      exitCode: partial.exitCode ?? 0,
      command: "qlik",
      args,
    };
  }

  invocations(): string[] {
    return this.calls.map((call) => call.args.join(" "));
  }
}

/** What `qlik context ls` prints. */
export function contextTable(contexts: Array<{ name: string; current: boolean; server?: string }>): string {
  const rows = contexts.map(({ name, server = "", current }) => [name, server, current ? "*" : "", ""].join("     "));
  return ["name     server     current     comment", ...rows].join("\n");
}
