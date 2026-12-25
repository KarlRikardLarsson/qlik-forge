import { describe, expect, it } from "vitest";
import { mapCliError, UsageError } from "../src/cli/errors";
import { StrayAppError } from "../src/core/build/safeBuild";
import { CloudChangedError } from "../src/core/compare/cloud";
import { TenantMismatchError } from "../src/core/context/mismatch";
import {
  AccessDeniedError,
  CliCommandError,
  CliNotFoundError,
  DataProductsUnlicensedError,
  DirtyGitError,
  ForbiddenFileError,
  ReloadFailedError,
  SandboxSpaceError,
} from "../src/core/errors";

describe("exit codes that agents and CI rely on", () => {
  it.each([
    [1, "ERROR", new Error("x")],
    [1, "CLI_COMMAND_FAILED", new CliCommandError("qlik app get", "x")],
    [2, "USAGE", new UsageError("x")],
    [3, "DIRTY_GIT", new DirtyGitError("x", [])],
    [4, "ACCESS_DENIED", new AccessDeniedError("x")],
    [5, "STRAY_APP", new StrayAppError("x", ["y"])],
    [6, "FORBIDDEN_FILE", new ForbiddenFileError(["x"])],
    [7, "DATA_PRODUCTS_UNLICENSED", new DataProductsUnlicensedError()],
    [8, "CLI_NOT_FOUND", new CliNotFoundError("x")],
    [9, "SANDBOX_NOT_PERSONAL", new SandboxSpaceError("x", "y")],
    [10, "CLOUD_CHANGED", new CloudChangedError([])],
    [13, "TENANT_MISMATCH", new TenantMismatchError(["x"], "y")],
  ])("%i for %s", (exitCode, code, error) => {
    expect(mapCliError(error)).toMatchObject({ exitCode, code });
  });

  it("includes the log of a failed reload", () => {
    const error = new ReloadFailedError("x", { id: "r", appId: "x", status: "FAILED" }, ["line"]);
    expect(mapCliError(error)).toMatchObject({ exitCode: 1, log: ["line"] });
  });
});
