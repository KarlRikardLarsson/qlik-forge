import { errorMessage, HypersmithError, ReloadFailedError } from "../core/errors";
import { EXIT, type ExitCode } from "./exitCodes";

export class UsageError extends HypersmithError {
  constructor(message: string) {
    super("USAGE", message);
    this.name = "UsageError";
  }
}

export interface MappedCliError {
  code: string;
  message: string;
  exitCode: ExitCode;
  log?: string[];
}

/** Agents and CI rely on these. Other errors exit with 1. */
const EXIT_CODES: Record<string, ExitCode> = {
  USAGE: EXIT.USAGE,
  DIRTY_GIT: EXIT.DIRTY_GIT,
  ACCESS_DENIED: EXIT.ACCESS_DENIED,
  STRAY_APP: EXIT.STRAY_APP,
  FORBIDDEN_FILE: EXIT.FORBIDDEN_FILE,
  DATA_PRODUCTS_UNLICENSED: EXIT.UNLICENSED,
  CLI_NOT_FOUND: EXIT.CLI_NOT_FOUND,
  SANDBOX_NOT_PERSONAL: EXIT.SANDBOX_SPACE,
  CLOUD_CHANGED: EXIT.CLOUD_CHANGED,
  TENANT_MISMATCH: EXIT.TENANT_MISMATCH,
};

export function mapCliError(error: unknown): MappedCliError {
  if (!(error instanceof HypersmithError)) {
    return { code: "ERROR", message: errorMessage(error), exitCode: EXIT.ERROR };
  }
  return {
    code: error.code,
    message: error.message,
    exitCode: EXIT_CODES[error.code] ?? EXIT.ERROR,
    log: error instanceof ReloadFailedError ? error.logLines : undefined,
  };
}
