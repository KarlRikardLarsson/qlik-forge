export interface ParsedCliArgs {
  json: boolean;
  help: boolean;
  version: boolean;
  wait: boolean;
  noReload: boolean;
  force: boolean;
  approved: boolean;
  github: boolean;
  keepSandbox: boolean;
  partial: boolean;
  since?: string;
  verifyConfig?: string;
  sandboxSpaceId?: string;
  baselineAppId?: string;
  summaryFile?: string;
  reloadTimeoutSec?: string;
  debugLimit?: string;
  requireCleanGit: boolean;
  cwd?: string;
  qlikPath?: string;
  files: string[];
  command?: string;
  subcommand?: string;
  positionals: string[];
  error?: string;
}

const COMMANDS_WITH_SUBCOMMAND = new Set(["contexts", "automations", "data-products", "agents"]);

/** What each flag without a value sets. */
const SWITCHES: Record<string, Partial<ParsedCliArgs>> = {
  "--json": { json: true },
  "--help": { help: true },
  "-h": { help: true },
  "--version": { version: true },
  "-v": { version: true },
  "--wait": { wait: true },
  "--no-reload": { noReload: true },
  "--force": { force: true },
  "--approved": { approved: true },
  "--github": { github: true },
  "--keep-sandbox": { keepSandbox: true },
  "--partial": { partial: true },
  "--require-clean-git": { requireCleanGit: true },
  "--no-require-clean-git": { requireCleanGit: false },
};
const VALUES: Record<
  string,
  | "cwd"
  | "qlikPath"
  | "since"
  | "verifyConfig"
  | "sandboxSpaceId"
  | "baselineAppId"
  | "summaryFile"
  | "reloadTimeoutSec"
  | "debugLimit"
> = {
  "--cwd": "cwd",
  "--qlik": "qlikPath",
  "--since": "since",
  "--config": "verifyConfig",
  "--verify-config": "verifyConfig",
  "--sandbox-space": "sandboxSpaceId",
  "--baseline-app": "baselineAppId",
  "--summary-file": "summaryFile",
  "--reload-timeout": "reloadTimeoutSec",
  "--debug-limit": "debugLimit",
};

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = {
    json: false,
    help: false,
    version: false,
    wait: false,
    noReload: false,
    force: false,
    approved: false,
    github: false,
    keepSandbox: false,
    partial: false,
    requireCleanGit: true,
    files: [],
    positionals: [],
  };
  const words: string[] = [];
  const tokens = argv.filter(Boolean);
  const nextIsValue = (): boolean => tokens.length > 0 && !tokens[0].startsWith("-");

  while (tokens.length > 0) {
    const token = tokens.shift()!;
    if (Object.hasOwn(SWITCHES, token)) {
      Object.assign(parsed, SWITCHES[token]);
    } else if (Object.hasOwn(VALUES, token)) {
      if (!nextIsValue()) {
        return { ...parsed, error: `${token} requires a value` };
      }
      parsed[VALUES[token]] = tokens.shift();
    } else if (token === "--files") {
      if (!nextIsValue()) {
        return { ...parsed, error: "--files requires at least one path" };
      }
      while (nextIsValue()) {
        parsed.files.push(tokens.shift()!);
      }
    } else if (token.startsWith("-")) {
      return { ...parsed, error: `Unknown flag: ${token}` };
    } else {
      words.push(token);
    }
  }

  [parsed.command, ...parsed.positionals] = words;
  if (parsed.command && COMMANDS_WITH_SUBCOMMAND.has(parsed.command)) {
    parsed.subcommand = parsed.positionals.shift();
  }
  return parsed;
}
