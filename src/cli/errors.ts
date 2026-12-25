import {
  AccessDeniedError,
  CliNotFoundError,
  DataProductsUnlicensedError,
  DirtyGitError,
  ForbiddenFileError,
  QlikForgeError,
  ReloadFailedError,
  SandboxSpaceError,
} from "../core/errors";
import { CloudChangedError } from "../core/compare/cloud";
import { TenantMismatchError } from "../core/context/mismatch";
import { StrayAppError } from "../core/build/safeBuild";
import { EXIT, type ExitCode } from "./exitCodes";

export interface MappedCliError {
  code: string;
  message: string;
  exitCode: ExitCode;
  log?: string[];
}

export function mapCliError(error: unknown): MappedCliError {
  if (error instanceof DirtyGitError) {
    return { code: error.code, message: error.message, exitCode: EXIT.DIRTY_GIT };
  }
  if (error instanceof AccessDeniedError) {
    return { code: error.code, message: error.message, exitCode: EXIT.ACCESS_DENIED };
  }
  if (error instanceof StrayAppError) {
    return { code: error.code, message: error.message, exitCode: EXIT.STRAY_APP };
  }
  if (error instanceof ForbiddenFileError) {
    return { code: error.code, message: error.message, exitCode: EXIT.FORBIDDEN_FILE };
  }
  if (error instanceof DataProductsUnlicensedError) {
    return { code: error.code, message: error.message, exitCode: EXIT.UNLICENSED };
  }
  if (error instanceof SandboxSpaceError) {
    return { code: error.code, message: error.message, exitCode: EXIT.SANDBOX_SPACE };
  }
  if (error instanceof CloudChangedError) {
    return { code: error.code, message: error.message, exitCode: EXIT.CLOUD_CHANGED };
  }
  if (error instanceof TenantMismatchError) {
    return { code: error.code, message: error.message, exitCode: EXIT.TENANT_MISMATCH };
  }
  if (error instanceof CliNotFoundError) {
    return { code: error.code, message: error.message, exitCode: EXIT.CLI_NOT_FOUND };
  }
  if (error instanceof ReloadFailedError) {
    return { code: error.code, message: error.message, exitCode: EXIT.ERROR, log: error.logLines };
  }
  if (error instanceof QlikForgeError) {
    return { code: error.code, message: error.message, exitCode: EXIT.ERROR };
  }
  return {
    code: "ERROR",
    message: error instanceof Error ? error.message : String(error),
    exitCode: EXIT.ERROR,
  };
}
