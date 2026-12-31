import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { installedQlikPath } from "./installQlik";

/** The full path of qlik-cli, from a command name on PATH or a path. Undefined when it is missing. */
export async function findCli(command = "qlik"): Promise<string | undefined> {
  if (/[/\\]/.test(command)) {
    return (await exists(command)) ? command : undefined;
  }
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
      : [""];
  for (const directory of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(directory, command + extension);
      if (await exists(candidate)) {
        return candidate;
      }
    }
  }
  if (command === "qlik" || command === "qlik.exe") {
    const installed = installedQlikPath();
    if (await exists(installed)) {
      return installed;
    }
  }
  return undefined;
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
