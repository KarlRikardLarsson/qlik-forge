import { access, constants } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface CliDetection {
  found: boolean;
  resolvedPath?: string;
  version?: string;
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    try {
      await access(filePath, constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }
}

async function which(command: string, pathEnv = process.env.PATH ?? ""): Promise<string | undefined> {
  if (isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    return (await isExecutable(command)) ? command : undefined;
  }

  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
      : [""];

  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) {
      continue;
    }
    for (const ext of extensions) {
      const candidate = join(dir, command + ext);
      if (await isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

export async function detectCli(cliPath = "qlik"): Promise<CliDetection> {
  const resolvedPath = await which(cliPath);
  if (!resolvedPath) {
    return { found: false };
  }

  try {
    const { stdout, stderr } = await execFileAsync(resolvedPath, ["version"], {
      timeout: 8000,
      windowsHide: true,
    });
    const version = `${stdout}\n${stderr}`.trim().split(/\r?\n/)[0] ?? "";
    return { found: true, resolvedPath, version };
  } catch {
    return { found: true, resolvedPath };
  }
}
