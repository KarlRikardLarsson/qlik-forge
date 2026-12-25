export interface ParsedCliArgs {
  json: boolean;
  help: boolean;
  version: boolean;
  wait: boolean;
  noReload: boolean;
  force: boolean;
  approved: boolean;
  github: boolean;
  since?: string;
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
    requireCleanGit: true,
    files: [],
    positionals: [],
  };

  const tokens = [...argv];
  while (tokens.length > 0) {
    const token = tokens.shift();
    if (!token) {
      break;
    }
    if (token === "--json") {
      parsed.json = true;
      continue;
    }
    if (token === "--help" || token === "-h") {
      parsed.help = true;
      continue;
    }
    if (token === "--version" || token === "-v") {
      parsed.version = true;
      continue;
    }
    if (token === "--wait") {
      parsed.wait = true;
      continue;
    }
    if (token === "--no-reload") {
      parsed.noReload = true;
      continue;
    }
    if (token === "--force") {
      parsed.force = true;
      continue;
    }
    if (token === "--approved") {
      parsed.approved = true;
      continue;
    }
    if (token === "--github") {
      parsed.github = true;
      continue;
    }
    if (token === "--require-clean-git") {
      parsed.requireCleanGit = true;
      continue;
    }
    if (token === "--no-require-clean-git") {
      parsed.requireCleanGit = false;
      continue;
    }
    if (token === "--cwd" || token === "--qlik" || token === "--since") {
      const value = tokens.shift();
      if (!value || value.startsWith("-")) {
        parsed.error = `${token} requires a value`;
        return parsed;
      }
      if (token === "--cwd") {
        parsed.cwd = value;
      } else if (token === "--since") {
        parsed.since = value;
      } else {
        parsed.qlikPath = value;
      }
      continue;
    }
    if (token === "--files") {
      while (tokens.length > 0 && tokens[0] && !tokens[0].startsWith("-")) {
        parsed.files.push(tokens.shift() as string);
      }
      if (parsed.files.length === 0) {
        parsed.error = "--files requires at least one path";
        return parsed;
      }
      continue;
    }
    if (token.startsWith("-")) {
      parsed.error = `Unknown flag: ${token}`;
      return parsed;
    }
    parsed.positionals.push(token);
  }

  const [command, second, ...rest] = parsed.positionals;
  parsed.command = command;
  if (command && COMMANDS_WITH_SUBCOMMAND.has(command)) {
    parsed.subcommand = second;
    parsed.positionals = rest;
  } else {
    parsed.positionals = [second, ...rest].filter((value): value is string => Boolean(value));
  }
  return parsed;
}
