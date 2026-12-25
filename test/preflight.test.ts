import { describe, expect, it } from "vitest";
import { safeBuild } from "../src/core/build/safeBuild";
import { assertAppAccess } from "../src/core/build/preflight";
import { AccessDeniedError } from "../src/core/errors";
import { FakeCli } from "./helpers/fakeCli";

describe("pre-flight access guard", () => {
  it("aborts immediately on Access Denied and never builds", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "get") {
        return { exitCode: 1, stderr: "Access denied" };
      }
      return { exitCode: 0, stdout: "[]" };
    });

    await expect(assertAppAccess(cli, "app-1")).rejects.toBeInstanceOf(AccessDeniedError);
    expect(cli.invocations().some((line) => line.startsWith("app build"))).toBe(false);
  });

  it("aborts Safe Build when the engine cannot open the app", async () => {
    const cli = new FakeCli((args) => {
      if (args.includes("properties")) {
        return { exitCode: 1, stderr: '{"error":{"code":5,"message":"Access denied"}}' };
      }
      if (args[0] === "app" && args[1] === "get") {
        return { exitCode: 0, stdout: '{"attributes":{"id":"app-1"}}' };
      }
      return { exitCode: 0, stdout: "ok" };
    });

    await expect(
      safeBuild(cli, { appId: "app-1", directory: "/tmp/does-not-matter" }),
    ).rejects.toBeInstanceOf(AccessDeniedError);

    expect(cli.invocations()).toEqual([
      "app get app-1 --json",
      "app object properties appprops --app app-1 --json",
    ]);
    expect(cli.calls.some((call) => call.args.includes("--no-data"))).toBe(false);
  });

  it("opens the app with data during the access check", async () => {
    const cli = new FakeCli(() => ({ exitCode: 0, stdout: '{"qInfo":{"qId":"appprops"}}' }));
    await assertAppAccess(cli, "app-1");
    expect(cli.calls[1]?.args).toEqual([
      "app",
      "object",
      "properties",
      "appprops",
      "--app",
      "app-1",
      "--json",
    ]);
    expect(cli.calls[1]?.args).not.toContain("--no-data");
  });
});
