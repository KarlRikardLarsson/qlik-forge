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
import { connectTenant, formatConnectedUser, removeContext } from "../src/core/context/connect";
import {
  defaultContextNameFromTenantUrl,
  normalizeContextName,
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
    expect(formatRedactedCliInvocation(args)).toBe(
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

  it("keeps the working context when a replacement key is rejected", async () => {
    const contexts = new Map<string, { apiKey: string; current: boolean }>([
      ["my-tenant", { apiKey: "good-key", current: true }],
    ]);
    const cli = new FakeCli((args) => {
      if (args[0] === "context" && args[1] === "create") {
        const name = args[2] ?? "";
        if (contexts.has(name)) {
          return { exitCode: 1, stderr: `Context '${name}' already exists` };
        }
        const keyIndex = args.indexOf("--api-key");
        contexts.set(name, { apiKey: args[keyIndex + 1] ?? "", current: false });
        return { stdout: "created" };
      }
      if (args[0] === "context" && args[1] === "update") {
        const current = contexts.get(args[2] ?? "");
        if (!current) {
          return { exitCode: 1, stderr: "context not found" };
        }
        const keyIndex = args.indexOf("--api-key");
        current.apiKey = args[keyIndex + 1] ?? current.apiKey;
        return { stdout: "updated" };
      }
      if (args[0] === "context" && args[1] === "rm") {
        contexts.delete(args[2] ?? "");
        return { stdout: "removed" };
      }
      if (args[0] === "context" && args[1] === "use") {
        for (const entry of contexts.values()) {
          entry.current = false;
        }
        const next = contexts.get(args[2] ?? "");
        if (!next) {
          return { exitCode: 1, stderr: "context not found" };
        }
        next.current = true;
        return { stdout: "ok" };
      }
      if (args[0] === "user" && args[1] === "me") {
        const named = args.includes("--context") ? args[args.indexOf("--context") + 1] : undefined;
        const active = named
          ? contexts.get(named)
          : [...contexts.values()].find((entry) => entry.current);
        if (!active || active.apiKey !== "good-key") {
          return { exitCode: 1, stderr: "401 Unauthorized" };
        }
        return { stdout: JSON.stringify({ id: "u1", name: "Ada" }) };
      }
      return { stdout: "ok" };
    });

    await expect(
      connectTenant(cli, {
        name: "my-tenant",
        tenantUrl: "https://my-tenant.eu.qlikcloud.com",
        authMethod: "api-key",
        apiKey: "bad-key",
        replace: true,
      }),
    ).rejects.toThrow(/401|Unauthorized/);

    expect(contexts.get("my-tenant")).toEqual({ apiKey: "good-key", current: true });
    expect(contexts.has("my-tenant-renew")).toBe(false);

    const stillWorks = await cli.run(["user", "me", "--json"]);
    expect(stillWorks.exitCode).toBe(0);
    expect(JSON.parse(stillWorks.stdout)).toMatchObject({ name: "Ada" });
  });

  it("switches the stored key only after the replacement key is accepted", async () => {
    const contexts = new Map<string, { apiKey: string; current: boolean }>([
      ["my-tenant", { apiKey: "good-key", current: true }],
    ]);
    const cli = new FakeCli((args) => {
      if (args[0] === "context" && args[1] === "create") {
        const name = args[2] ?? "";
        const keyIndex = args.indexOf("--api-key");
        contexts.set(name, { apiKey: args[keyIndex + 1] ?? "", current: false });
        return { stdout: "created" };
      }
      if (args[0] === "context" && args[1] === "update") {
        const current = contexts.get(args[2] ?? "");
        if (!current) {
          return { exitCode: 1, stderr: "context not found" };
        }
        const keyIndex = args.indexOf("--api-key");
        current.apiKey = args[keyIndex + 1] ?? current.apiKey;
        return { stdout: "updated" };
      }
      if (args[0] === "context" && args[1] === "rm") {
        contexts.delete(args[2] ?? "");
        return { stdout: "removed" };
      }
      if (args[0] === "context" && args[1] === "use") {
        for (const entry of contexts.values()) {
          entry.current = false;
        }
        const next = contexts.get(args[2] ?? "");
        if (next) {
          next.current = true;
        }
        return { stdout: "ok" };
      }
      if (args[0] === "user" && args[1] === "me") {
        const named = args.includes("--context") ? args[args.indexOf("--context") + 1] : undefined;
        const active = named
          ? contexts.get(named)
          : [...contexts.values()].find((entry) => entry.current);
        if (!active || (active.apiKey !== "good-key" && active.apiKey !== "newer-key")) {
          return { exitCode: 1, stderr: "401 Unauthorized" };
        }
        return { stdout: JSON.stringify({ id: "u1", name: "Ada" }) };
      }
      return { stdout: "ok" };
    });

    const result = await connectTenant(cli, {
      name: "my-tenant",
      tenantUrl: "https://my-tenant.eu.qlikcloud.com",
      authMethod: "api-key",
      apiKey: "newer-key",
      replace: true,
    });

    expect(result.user.name).toBe("Ada");
    expect(contexts.get("my-tenant")).toEqual({ apiKey: "newer-key", current: true });
    expect(contexts.has("my-tenant-renew")).toBe(false);
  });

  it("validates required credentials, tenant URLs, and context names", async () => {
    const cli = new FakeCli(() => ({ stdout: "ok" }));
    await expect(
      connectTenant(cli, {
        name: "my-tenant",
        tenantUrl: "https://my-tenant.eu.qlikcloud.com",
        authMethod: "api-key",
        apiKey: "   ",
      }),
    ).rejects.toThrow("API key is required.");
    await expect(
      connectTenant(cli, {
        name: "my-tenant",
        tenantUrl: "https://my-tenant.eu.qlikcloud.com",
        authMethod: "oauth",
        clientId: "id-only",
      }),
    ).rejects.toThrow("OAuth client ID and client secret are required.");
    expect(() => normalizeTenantUrl("   ")).toThrow("Tenant URL is required.");
    expect(() => normalizeTenantUrl("https://")).toThrow("Tenant URL is not valid.");
    expect(() => normalizeContextName("bad name!")).toThrow("Context name may contain");
    expect(cli.invocations()).toEqual([]);
  });

  it("fails when user me output cannot be parsed and formats user identities cleanly", async () => {
    const cli = new FakeCli((args) =>
      args[0] === "user" ? { stdout: "not json" } : { stdout: "ok" },
    );
    await expect(
      connectTenant(cli, {
        name: "my-tenant",
        tenantUrl: "https://my-tenant.eu.qlikcloud.com",
        authMethod: "api-key",
        apiKey: "key-1",
      }),
    ).rejects.toThrow("Could not read the connected user.");

    expect(formatConnectedUser({ id: "u1", name: "Ada", subject: "dir\\ada" })).toBe("Ada (dir\\ada)");
    expect(formatConnectedUser({ id: "u1", name: "Ada", subject: "" })).toBe("Ada");
    expect(formatConnectedUser({ id: "u1", subject: "dir\\ada" })).toBe("dir\\ada");
    expect(formatConnectedUser({ id: "u1", subject: "" })).toBe("u1");
  });
});
