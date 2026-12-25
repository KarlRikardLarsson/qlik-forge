import { readFile, stat } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { logIn, loginOrigin, registerClient, renew } from "../src/core/cloud/browserLogin";
import { withToken } from "../src/core/cloud/tokenCli";
import { FakeCli } from "./helpers/fakeCli";

const TENANT = "https://my-tenant.eu.qlikcloud.com";
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });
const never = new AbortController().signal;

/** Answers like a tenant, and keeps what it was sent. */
function tenant(token: () => Response = () => json(200, { access_token: "access", refresh_token: "refresh" })) {
  const sent: Array<Record<string, unknown>> = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe("error");
    sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return url.endsWith("/register") ? json(201, { client_id: "client-1", scope: "mcp:execute user_default" }) : token();
  }) as unknown as typeof fetch;
  return { fetcher, sent };
}

/** The browser, which comes back with the answer. */
const browser = (answer: Record<string, string>, wrongFirst = false) => async (link: string) => {
  const query = new URL(link).searchParams;
  const back = (state: string) =>
    fetch(`${query.get("redirect_uri")}?${new URLSearchParams({ ...answer, state })}`).then(({ status }) => status);
  if (wrongFirst) {
    expect(await back("other")).toBe(404);
  }
  expect(await back(query.get("state")!)).toBe(200);
  return true;
};

describe("browser login", () => {
  it("registers itself, and uses only the answer to its own login", async () => {
    const { fetcher, sent } = tenant();
    const open = vi.fn(browser({ code: "code-1" }, true));
    expect(await logIn(TENANT, open, never, fetcher)).toEqual({
      client: { id: "client-1", secret: undefined, scope: "mcp:execute user_default" },
      tokens: { access: "access", refresh: "refresh" },
    });
    expect(sent[0]).toMatchObject({ token_endpoint_auth_method: "client_secret_post", scope: "user_default offline_access" });
    expect(sent[1]).toMatchObject({ client_id: "client-1", code: "code-1", redirect_uri: (sent[0]!.redirect_uris as string[])[0] });
    expect(new URL(open.mock.calls[0]![0]).searchParams.get("scope")).toBe("user_default");
    expect(open.mock.calls[0]![0]).not.toContain(String(sent[1]!.code_verifier));
  });

  it("explains a refusal without showing a secret", async () => {
    await expect(logIn(TENANT, browser({ error: "access_denied" }), never, tenant().fetcher)).rejects.toThrow("access_denied");
    const { fetcher } = tenant(() => json(400, { error_description: "bad code-1" }));
    const error = await logIn(TENANT, browser({ code: "code-1" }), never, fetcher).catch((e: unknown) => e as Error);
    expect((error as Error).message).toContain("HTTP 400");
    expect((error as Error).message).not.toContain("code-1");
  });

  it("stops when the person cancels", async () => {
    const controller = new AbortController();
    const open = async () => {
      controller.abort();
      return true;
    };
    expect(await logIn(TENANT, open, controller.signal, tenant().fetcher)).toBeUndefined();
  });

  it("does without a secret when the tenant allows none, and names the setting that is off", async () => {
    const methods: unknown[] = [];
    const strict = (async (_url: string, init: RequestInit) => {
      const { token_endpoint_auth_method: method } = JSON.parse(String(init.body)) as Record<string, unknown>;
      methods.push(method);
      return method === "none" ? json(201, { client_id: "c" }) : json(400, {});
    }) as unknown as typeof fetch;
    expect(await registerClient(TENANT, "http://127.0.0.1:1/callback", strict)).toEqual({ id: "c", scope: "user_default" });
    expect(methods).toEqual(["client_secret_post", "none"]);

    const off = (async () => json(403, {})) as unknown as typeof fetch;
    await expect(registerClient(TENANT, "x", off)).rejects.toThrow("Dynamic client registration");
  });

  it("renews with the refresh token, and refuses http", async () => {
    const { fetcher, sent } = tenant();
    await renew(TENANT, { id: "c", secret: "s", scope: "" }, "refresh-1", fetcher);
    expect(sent[0]).toEqual({ client_id: "c", client_secret: "s", grant_type: "refresh_token", refresh_token: "refresh-1" });
    expect(() => loginOrigin("http://my-tenant.eu.qlikcloud.com")).toThrow("https://");
    expect(() => loginOrigin("http://127.0.0.example.com")).toThrow("https://");
    expect(loginOrigin("http://127.0.0.2:80/x")).toBe("http://127.0.0.2");
  });

  it("gives qlik-cli the token in a private file, and deletes it", async () => {
    const cli = new FakeCli(() => ({ stdout: "[]" }));
    let config = "";
    const task = withToken(cli, TENANT, "token-1", async (withLogin) => {
      await withLogin.run(["space", "ls"]);
      config = cli.invocations()[0]!.split("--config ")[1]!;
      expect(await readFile(config, "utf8")).toContain('Authorization: "Bearer token-1"');
      if (process.platform !== "win32") {
        expect((await stat(config)).mode & 0o077).toBe(0);
      }
      throw new Error("stopped");
    });
    await expect(task).rejects.toThrow("stopped");
    expect(cli.invocations().join()).not.toContain("token-1");
    await expect(stat(config)).rejects.toThrow();
  });
});
