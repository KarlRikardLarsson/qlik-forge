import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliExecutor } from "../types";

/**
 * Runs qlik-cli with an access token for one task. The token is in a file that only this user can
 * read, because other programs can see command arguments. The file is deleted afterwards, and no
 * context is created.
 */
export async function withToken<T>(
  cli: CliExecutor,
  server: string,
  token: string,
  task: (cli: CliExecutor, folder: string) => Promise<T>,
): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "qlik-forge-login-"));
  try {
    const config = join(folder, "config.yml");
    const lines = [
      `server: ${JSON.stringify(server)}`,
      "server-type: cloud",
      "headers:",
      `  Authorization: ${JSON.stringify(`Bearer ${token}`)}`,
    ];
    await writeFile(config, `${lines.join("\n")}\n`, { mode: 0o600 });
    return await task({ run: (args, options) => cli.run([...args, "--config", config], options) }, folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
