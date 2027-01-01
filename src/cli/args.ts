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
  fromWorkspace: boolean;
  merge: boolean;
  since?: string;
  verifyConfig?: string;
  sandboxSpaceId?: string;
  baselineAppId?: string;
  summaryFile?: string;
  reloadTimeoutSec?: string;
  debugLimit?: string;
  tolerancePct?: string;
  output?: string;
  requireCleanGit: boolean;
  cwd?: string;
  qlikPath?: string;
  files: string[];
  spaces: string[];
  apps: string[];
  command?: string;
  subcommand?: string;
  positionals: string[];
  /** Arguments after `hypersmith qlik`, passed through to qlik-cli. */
  qlikArgs?: string[];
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
  "--from-workspace": { fromWorkspace: true },
  "--merge": { merge: true },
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
  | "tolerancePct"
  | "output"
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
  "--tolerance-pct": "tolerancePct",
  "--output": "output",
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
    fromWorkspace: false,
    merge: false,
    requireCleanGit: true,
    files: [],
    spaces: [],
    apps: [],
    positionals: [],
  };
  const words: string[] = [];
  const tokens = argv.filter(Boolean);
  const nextIsValue = (): boolean =>
    tokens.length > 0 && (!tokens[0].startsWith("-") || /^-\d/.test(tokens[0]));

  while (tokens.length > 0) {
    const token = tokens.shift()!;
    if (Object.hasOwn(SWITCHES, token)) {
      Object.assign(parsed, SWITCHES[token]);
    } else if (Object.hasOwn(VALUES, token)) {
      if (!nextIsValue()) {
        return { ...parsed, error: `${token} requires a value` };
      }
      parsed[VALUES[token]] = tokens.shift();
    } else if (token === "--space" || token === "--app") {
      if (!nextIsValue()) {
        return { ...parsed, error: `${token} requires a value` };
      }
      const rawValue = tokens.shift()!;
      const parts = rawValue
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (parts.length === 0) {
        return { ...parsed, error: `${token} requires a non-empty value` };
      }
      if (token === "--space") {
        parsed.spaces.push(...parts);
      } else {
        parsed.apps.push(...parts);
      }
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
      if (words.length === 1 && token === "qlik") {
        parsed.qlikArgs = tokens.splice(0);
        break;
      }
    }
  }

  [parsed.command, ...parsed.positionals] = words;
  if (parsed.command && COMMANDS_WITH_SUBCOMMAND.has(parsed.command)) {
    parsed.subcommand = parsed.positionals.shift();
  } else if (parsed.command === "verify-data" && parsed.positionals[0] === "init") {
    parsed.subcommand = parsed.positionals.shift();
  }
  return parsed;
}
