import { runCli } from "./run";

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const { exitCode, stdout, stderr } = await runCli(argv);
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  return exitCode;
}
