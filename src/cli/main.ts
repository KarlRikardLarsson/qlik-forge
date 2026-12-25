import { runCli } from "./run";

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const result = await runCli(argv, {
    stdout: (text) => {
      process.stdout.write(text);
    },
    stderr: (text) => {
      process.stderr.write(text);
    },
  });
  return result.exitCode;
}
