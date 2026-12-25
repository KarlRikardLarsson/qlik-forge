import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface LauncherOptions {
  /** Node, or an editor that runs as Node when ELECTRON_RUN_AS_NODE is set. */
  runtime: string;
  /** dist/cli.js of the installed extension. */
  cliScript: string;
  qlikPath: string;
  home?: string;
  platform?: NodeJS.Platform;
}

const STALE = "Qlik Forge was moved or updated. Open VS Code or Cursor with the Qlik Forge extension, then try again.";

/** The same place in every repository and on every computer, so agent instructions can name it. */
export function launcherDirectory(home = homedir()): string {
  return join(home, ".qlik-forge", "bin");
}

/**
 * Writes the qlik-forge command. It runs the CLI inside the installed extension with
 * the editor's own Node, so users need neither Node nor a clone of the repository.
 */
export async function writeLaunchers(options: LauncherOptions): Promise<string> {
  const directory = launcherDirectory(options.home);
  await mkdir(directory, { recursive: true });
  // Git Bash on Windows, which Claude Code can use, runs the file without an extension.
  await writeIfChanged(join(directory, "qlik-forge"), posixLauncher(options));
  await chmod(join(directory, "qlik-forge"), 0o755);
  if ((options.platform ?? process.platform) === "win32") {
    await writeIfChanged(join(directory, "qlik-forge.cmd"), windowsLauncher(options));
  }
  return directory;
}

export function posixLauncher(options: LauncherOptions): string {
  const quote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;
  return `#!/bin/sh
# Written by the Qlik Forge extension each time it starts.
runtime=${quote(options.runtime)}
cli=${quote(options.cliScript)}
qlik=${quote(options.qlikPath)}
if [ ! -f "$runtime" ] || [ ! -f "$cli" ]; then
  echo "${STALE}" >&2
  exit 1
fi
export ELECTRON_RUN_AS_NODE=1
export QLIK_FORGE_QLIK_PATH="\${QLIK_FORGE_QLIK_PATH:-$qlik}"
exec "$runtime" "$cli" "$@"
`;
}

export function windowsLauncher(options: LauncherOptions): string {
  const home = options.home ?? homedir();
  // cmd.exe misreads letters such as å in a script, and user folders often have them.
  const value = (path: string): string => {
    const inHome = path.toLowerCase().startsWith(`${home.toLowerCase()}\\`);
    const rest = (inHome ? path.slice(home.length) : path).replace(/%/g, "%%");
    return inHome ? `%USERPROFILE%${rest}` : rest;
  };
  return [
    "@echo off",
    "rem Written by the Qlik Forge extension each time it starts.",
    "setlocal",
    `set "RUNTIME=${value(options.runtime)}"`,
    `set "CLI=${value(options.cliScript)}"`,
    `if not defined QLIK_FORGE_QLIK_PATH set "QLIK_FORGE_QLIK_PATH=${value(options.qlikPath)}"`,
    'if not exist "%RUNTIME%" goto stale',
    'if not exist "%CLI%" goto stale',
    "set ELECTRON_RUN_AS_NODE=1",
    '"%RUNTIME%" "%CLI%" %*',
    "exit /b %ERRORLEVEL%",
    ":stale",
    `echo ${STALE} 1>&2`,
    "exit /b 1",
    "",
  ].join("\r\n");
}

async function writeIfChanged(path: string, text: string): Promise<void> {
  const current = await readFile(path, "utf8").catch(() => undefined);
  if (current !== text) {
    await writeFile(path, text, "utf8");
  }
}
