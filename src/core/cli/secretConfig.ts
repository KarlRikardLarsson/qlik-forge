import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** YAML for qlik-cli `--config`. Values are JSON-quoted so secrets never need shell escaping. */
export function qlikSecretConfigYaml(fields: Record<string, string>): string {
  return `${Object.entries(fields)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join("\n")}\n`;
}

/** Writes a mode-0600 config file, runs `task`, then deletes the file. */
export async function withQlikSecretConfig<T>(
  fields: Record<string, string>,
  task: (configPath: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "hypersmith-qlik-"));
  const configPath = join(directory, "config.yml");
  try {
    await writeFile(configPath, qlikSecretConfigYaml(fields), { mode: 0o600 });
    return await task(configPath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
