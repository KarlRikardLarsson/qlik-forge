export class QlikForgeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "QlikForgeError";
    this.code = code;
  }
}

export class CliNotFoundError extends QlikForgeError {
  constructor(cliPath: string) {
    super(
      "CLI_NOT_FOUND",
      `qlik-cli was not found at "${cliPath}". Install qlik-cli or set qlikForge.cliPath.`,
    );
    this.name = "CliNotFoundError";
  }
}

export class AccessDeniedError extends QlikForgeError {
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

export class DirtyGitError extends QlikForgeError {
  readonly entries: string[];

  constructor(targetPath: string, entries: string[]) {
    super(
      "DIRTY_GIT",
      `Uncommitted git changes in ${targetPath}. Commit or stash them, or set qlikForge.unbuild.requireCleanGit to false.`,
    );
    this.name = "DirtyGitError";
    this.entries = entries;
  }
}

export class GitCheckError extends QlikForgeError {
  constructor(targetPath: string, detail: string) {
    super(
      "GIT_CHECK_FAILED",
      `Could not check ${targetPath} for uncommitted git changes: ${detail}. Fix git, or set qlikForge.unbuild.requireCleanGit to false.`,
    );
    this.name = "GitCheckError";
  }
}

export class InvalidJsonError extends QlikForgeError {
  readonly files: string[];

  constructor(files: string[]) {
    super("INVALID_JSON", `Refusing to build invalid JSON: ${files.join(", ")}`);
    this.name = "InvalidJsonError";
    this.files = files;
  }
}

export class CliCommandError extends QlikForgeError {
  readonly resultMessage: string;

  constructor(command: string, detail: string) {
    super("CLI_COMMAND_FAILED", `${command} failed: ${detail}`);
    this.name = "CliCommandError";
    this.resultMessage = detail;
  }
}

export class ForbiddenFileError extends QlikForgeError {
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

export class DataProductsUnlicensedError extends QlikForgeError {
  constructor() {
    super(
      "DATA_PRODUCTS_UNLICENSED",
      "Data Products are not enabled on this tenant.",
    );
    this.name = "DataProductsUnlicensedError";
  }
}

export class SandboxSpaceError extends QlikForgeError {
  readonly sandboxAppId: string;
  readonly spaceId: string;

  constructor(sandboxAppId: string, spaceId: string) {
    super(
      "SANDBOX_NOT_PERSONAL",
      spaceId === "unverified"
        ? `sandboxAppId ${sandboxAppId} could not be verified as a personal-space app from qlik app get metadata. Point sandboxAppId at a personal-space app or clear it so Qlik Forge can create [Sandbox] in your personal space.`
        : `sandboxAppId ${sandboxAppId} is in space ${spaceId}, not the personal space. Point sandboxAppId at a personal-space app or clear it so Qlik Forge can create [Sandbox] in your personal space.`,
    );
    this.name = "SandboxSpaceError";
    this.sandboxAppId = sandboxAppId;
    this.spaceId = spaceId;
  }
}

export class SandboxReloadError extends QlikForgeError {
  readonly sandboxAppId: string;
  readonly status: string;
  readonly logLines: string[];

  constructor(sandboxAppId: string, status: string, logLines: string[], detail?: string) {
    super(
      "SANDBOX_RELOAD_FAILED",
      [
        `Personal sandbox reload for ${sandboxAppId} ended with status ${status}.`,
        detail,
        logLines.length > 0 ? logLines.join("\n") : undefined,
      ]
        .filter(Boolean)
        .join("\n"),
    );
    this.name = "SandboxReloadError";
    this.sandboxAppId = sandboxAppId;
    this.status = status;
    this.logLines = logLines;
  }
}
