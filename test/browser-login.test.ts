import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { assertKnowsApps, checkDescription, CLIENT_ID, logIn, loginOrigin, renew } from "../src/core/cloud/browserLogin";
import { withToken } from "../src/core/cloud/tokenCli";
import { FakeCli } from "./helpers/fakeCli";

const TENANT = "https://my-tenant.eu.qlikcloud.com";
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });
const never = new AbortController().signal;

/** Answers like a tenant, and keeps what it was sent. */
function tenant(token: () => Response = () => json(200, { access_token: "access", refresh_token: "refresh" })) {
  const sent: Array<Record<string, unknown>> = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    expect(init.redirect).toBe("error");
    sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return token();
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
  it("is described by the file at its address", async () => {
    const description = JSON.parse(await readFile("docs/oauth-client.json", "utf8")) as Record<string, unknown>;
    expect(description).toMatchObject({ client_id: CLIENT_ID, token_endpoint_auth_method: "none" });
    expect(CLIENT_ID).toMatch(/\/docs\/oauth-client\.json$/);
    const online = (async () => json(200, description)) as unknown as typeof fetch;
    expect(await checkDescription(online)).toContain("text/plain");
    const answers = (status: number) => (async () => json(status, {})) as unknown as typeof fetch;
    await expect(checkDescription(answers(404))).rejects.toThrow("not online yet (HTTP 404)");
    expect(await checkDescription(answers(403))).toBeUndefined();
  });

  it("uses only the answer to its own login", async () => {
    const { fetcher, sent } = tenant();
    const open = vi.fn(browser({ code: "code-1" }, true));
    expect(await logIn(TENANT, open, never, fetcher)).toEqual({ access: "access", refresh: "refresh" });
    const asked = new URL(open.mock.calls[0]![0]).searchParams;
    expect(asked.get("client_id")).toBe(CLIENT_ID);
    expect(asked.get("scope")).toBe("user_default offline_access");
    expect(sent).toEqual([expect.objectContaining({ client_id: CLIENT_ID, code: "code-1", redirect_uri: asked.get("redirect_uri") })]);
    expect(open.mock.calls[0]![0]).not.toContain(String(sent[0]!.code_verifier));
  });

  it("uses another port when its own is taken", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.once("error", () => resolve()).listen(47823, "127.0.0.1", () => resolve()));
    const open = vi.fn(browser({ code: "code-1" }));
    try {
      expect(await logIn(TENANT, open, never, tenant().fetcher)).toBeDefined();
      expect(new URL(open.mock.calls[0]![0]).searchParams.get("redirect_uri")).not.toContain(":47823");
    } finally {
      taken.close();
    }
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

  it("stops only when the tenant says that it does not accept such apps", async () => {
    const says = (response: Response) => (async () => response) as unknown as typeof fetch;
    await expect(assertKnowsApps(TENANT, says(json(200, {})))).rejects.toThrow("does not accept");
    await assertKnowsApps(TENANT, says(json(200, { client_id_metadata_document_supported: true })));
    await assertKnowsApps(TENANT, says(json(404, {})));
  });

  it("renews with the refresh token, and refuses http", async () => {
    const { fetcher, sent } = tenant();
    await renew(TENANT, "refresh-1", fetcher);
    expect(sent[0]).toEqual({ client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: "refresh-1" });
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
