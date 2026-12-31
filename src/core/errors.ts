import type { ReloadRecord } from "./types";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class HypersmithError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "HypersmithError";
    this.code = code;
  }
}

export class CliNotFoundError extends HypersmithError {
  constructor(cliPath: string) {
    super(
      "CLI_NOT_FOUND",
      `qlik-cli was not found at "${cliPath}". Install qlik-cli, then reload this window, or set hypersmith.cliPath.`,
    );
    this.name = "CliNotFoundError";
  }
}

export class AccessDeniedError extends HypersmithError {
  readonly appId: string;

  constructor(appId: string, detail?: string) {
    super(
      "ACCESS_DENIED",
      detail
        ? `Access denied for app ${appId}: ${detail}`
        : `Access denied for app ${appId}. Aborting so qlik-cli cannot create an empty junk app.`,
    );
    this.name = "AccessDeniedError";
    this.appId = appId;
  }
}

export class DirtyGitError extends HypersmithError {
  readonly entries: string[];

  constructor(targetPath: string, entries: string[]) {
    super(
      "DIRTY_GIT",
      `Uncommitted git changes in ${targetPath}. Commit or stash them, or set hypersmith.unbuild.requireCleanGit to false.`,
    );
    this.name = "DirtyGitError";
    this.entries = entries;
  }
}

export class GitCheckError extends HypersmithError {
  constructor(targetPath: string, detail: string) {
    super(
      "GIT_CHECK_FAILED",
      `Could not check ${targetPath} for uncommitted git changes: ${detail}. Fix git, or set hypersmith.unbuild.requireCleanGit to false.`,
    );
    this.name = "GitCheckError";
  }
}

export class InvalidJsonError extends HypersmithError {
  readonly files: string[];

  constructor(files: string[]) {
    super("INVALID_JSON", `Not valid JSON: ${files.join(", ")}`);
    this.name = "InvalidJsonError";
    this.files = files;
  }
}

export class CliCommandError extends HypersmithError {
  readonly resultMessage: string;

  constructor(command: string, detail: string) {
    super("CLI_COMMAND_FAILED", `${command} failed: ${detail}`);
    this.name = "CliCommandError";
    this.resultMessage = detail;
  }
}

export class ForbiddenFileError extends HypersmithError {
  readonly files: string[];

  constructor(files: string[]) {
    super(
      "FORBIDDEN_FILE",
      `Refusing forbidden file(s): ${files.join(", ")}. Keep script and variables out of apps/*/src/.`,
    );
    this.name = "ForbiddenFileError";
    this.files = files;
  }
}

export class DataProductsUnlicensedError extends HypersmithError {
  constructor() {
    super(
      "DATA_PRODUCTS_UNLICENSED",
      "Data Products are not enabled on this tenant.",
    );
    this.name = "DataProductsUnlicensedError";
  }
}

export class SandboxSpaceError extends HypersmithError {
  readonly sandboxAppId: string;
  readonly spaceId: string;

  constructor(sandboxAppId: string, spaceId: string) {
    super(
      "SANDBOX_NOT_PERSONAL",
      spaceId === "unverified"
        ? `sandboxAppId ${sandboxAppId} was not found in your personal space. If the sandbox was just created, wait a minute and try again. Otherwise, remove sandboxAppId from manifest.json so Hypersmith can create [Sandbox] in your personal space.`
        : `sandboxAppId ${sandboxAppId} is in space ${spaceId}, not the personal space. Point sandboxAppId at a personal-space app or clear it so Hypersmith can create [Sandbox] in your personal space.`,
    );
    this.name = "SandboxSpaceError";
    this.sandboxAppId = sandboxAppId;
    this.spaceId = spaceId;
  }
}

const LOG_TAIL_LINES = 20;

export class ReloadFailedError extends HypersmithError {
  readonly appId: string;
  readonly record: ReloadRecord;
  readonly logLines: string[];
  /** The message without the end of the log. */
  readonly summary: string;

  constructor(appId: string, record: ReloadRecord, logLines: string[], code = "RELOAD_FAILED") {
    const summary = `Reload of app ${appId} ended with status ${record.status}${
      record.errorMessage ? `: ${record.errorMessage}` : "."
    }`;
    // The script stops at the error, so the cause is at the end of the log.
    super(code, [summary, ...logLines.slice(-LOG_TAIL_LINES)].join("\n"));
    this.name = "ReloadFailedError";
    this.appId = appId;
    this.record = record;
    this.logLines = logLines;
    this.summary = summary;
  }
}

export class SandboxReloadError extends ReloadFailedError {
  constructor(cause: ReloadFailedError) {
    super(cause.appId, cause.record, cause.logLines, "SANDBOX_RELOAD_FAILED");
    this.name = "SandboxReloadError";
  }
}

export class VerifyConfigError extends HypersmithError {
  readonly configPath: string;

  constructor(configPath: string, detail: string) {
    super("VERIFY_CONFIG_INVALID", `Invalid verification config (${configPath}): ${detail}`);
    this.name = "VerifyConfigError";
    this.configPath = configPath;
  }
}
