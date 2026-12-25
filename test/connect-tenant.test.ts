import { describe, expect, it } from "vitest";
import {
  contextCreateApiKeyArgs,
  contextCreateOauthArgs,
  contextRemoveArgs,
} from "../src/core/cli/commands";
import {
  formatRedactedCliInvocation,
  redactCliArgs,
  redactSecretsInText,
} from "../src/core/cli/redact";
import { formatCliInvocation } from "../src/core/cli/runner";
import { connectTenant, removeContext } from "../src/core/context/connect";
import {
  defaultContextNameFromTenantUrl,
  normalizeTenantUrl,
} from "../src/core/context/tenant";
import { CliCommandError } from "../src/core/errors";
import { FakeCli } from "./helpers/fakeCli";

describe("tenant URL normalization", () => {
  it("adds https and strips a trailing slash", () => {
    expect(normalizeTenantUrl("my-tenant.eu.qlikcloud.com/")).toBe(
      "https://my-tenant.eu.qlikcloud.com",
    );
    expect(normalizeTenantUrl("https://my-tenant.eu.qlikcloud.com/")).toBe(
      "https://my-tenant.eu.qlikcloud.com",
    );
  });

  it("derives a default context name from the tenant hostname", () => {
    expect(defaultContextNameFromTenantUrl("https://my-tenant.eu.qlikcloud.com")).toBe(
      "my-tenant",
    );
  });
});

describe("context creation commands", () => {
  it("builds API key and OAuth create commands with documented v4 flags", () => {
    expect(contextCreateApiKeyArgs("my-tenant", "https://my-tenant.eu.qlikcloud.com", "secret-key")).toEqual([
      "context",
      "create",
      "my-tenant",
      "--server",
      "https://my-tenant.eu.qlikcloud.com",
      "--server-type",
      "cloud",
      "--api-key",
      "secret-key",
    ]);
    expect(
      contextCreateOauthArgs(
        "my-tenant",
        "https://my-tenant.eu.qlikcloud.com",
        "client-id",
        "client-secret",
      ),
    ).toEqual([
      "context",
      "create",
      "my-tenant",
      "--server",
      "https://my-tenant.eu.qlikcloud.com",
      "--server-type",
      "cloud",
      "--oauth-client-id",
      "client-id",
      "--oauth-client-secret",
      "client-secret",
    ]);
    expect(contextRemoveArgs("my-tenant")).toEqual(["context", "rm", "my-tenant"]);
  });
});

describe("secret redaction", () => {
  it("redacts secret args in logged commands and error text", () => {
    const args = contextCreateApiKeyArgs(
      "my-tenant",
      "https://my-tenant.eu.qlikcloud.com",
      "super-secret-key",
    );
    expect(redactCliArgs(args)).toContain("***");
    expect(redactCliArgs(args)).not.toContain("super-secret-key");
    expect(formatRedactedCliInvocation(args)).not.toContain("super-secret-key");
    expect(formatCliInvocation(args)).toBe(
      "qlik context create my-tenant --server https://my-tenant.eu.qlikcloud.com --server-type cloud --api-key ***",
    );
    expect(redactSecretsInText("failed with super-secret-key", ["super-secret-key"])).toBe(
      "failed with ***",
    );
  });
});

describe("connect tenant", () => {
  it("creates, activates, and verifies the connection", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "user" && args[1] === "me") {
        return {
          stdout: JSON.stringify({
            id: "user-1",
            name: "Ada Lovelace",
            subject: "directory\\ada",
          }),
        };
      }
      return { stdout: "ok" };
    });

    const result = await connectTenant(cli, {
      name: "my-tenant",
      tenantUrl: "my-tenant.eu.qlikcloud.com/",
      authMethod: "api-key",
      apiKey: "super-secret-key",
    });

    expect(result).toMatchObject({
      name: "my-tenant",
      tenantUrl: "https://my-tenant.eu.qlikcloud.com",
      user: { id: "user-1", name: "Ada Lovelace", subject: "directory\\ada" },
    });
    expect(cli.invocations()).toEqual([
      "context create my-tenant --server https://my-tenant.eu.qlikcloud.com --server-type cloud --api-key super-secret-key",
      "context use my-tenant",
      "user me --json",
    ]);
  });

  it("creates an OAuth context and verifies the connected user", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "user" && args[1] === "me") {
        return {
          stdout: JSON.stringify({
            id: "bot-1",
            name: "qlikbot",
            subject: "qlikbot\\oauth-client",
          }),
        };
      }
      return { stdout: "ok" };
    });

    const result = await connectTenant(cli, {
      name: "my-tenant",
      tenantUrl: "https://my-tenant.eu.qlikcloud.com",
      authMethod: "oauth",
      clientId: "client-id",
      clientSecret: "super-secret-oauth",
    });

    expect(result.user.subject).toBe("qlikbot\\oauth-client");
    expect(cli.invocations()).toEqual([
      "context create my-tenant --server https://my-tenant.eu.qlikcloud.com --server-type cloud --oauth-client-id client-id --oauth-client-secret super-secret-oauth",
      "context use my-tenant",
      "user me --json",
    ]);
  });

  it("redacts secrets from connection errors", async () => {
    const cli = new FakeCli((args) => {
      if (args[1] === "create") {
        return { exitCode: 1, stderr: "invalid api key super-secret-key" };
      }
      return { stdout: "ok" };
    });

    await expect(
      connectTenant(cli, {
        name: "my-tenant",
        tenantUrl: "https://my-tenant.eu.qlikcloud.com",
        authMethod: "api-key",
        apiKey: "super-secret-key",
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(CliCommandError);
      expect((error as Error).message).not.toContain("super-secret-key");
      expect((error as Error).message).toContain("***");
      return true;
    });
  });

  it("removes a context with qlik context rm", async () => {
    const cli = new FakeCli(() => ({ stdout: "removed" }));
    await removeContext(cli, "my-tenant");
    expect(cli.invocations()).toEqual(["context rm my-tenant"]);
  });
});
