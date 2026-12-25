import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { isIPv4, type AddressInfo } from "node:net";
import { redactSecretsInText } from "../cli/redact";
import { QlikForgeError } from "../errors";
import { asArray, asRecord, extractJsonPayload, readBoolean, readString } from "../parsers/json";

/**
 * Who Qlik Forge is to a tenant: the address of docs/oauth-client.json, which Qlik Cloud reads.
 * A tenant sees another address as another app, which its admin has to approve again.
 */
export const CLIENT_ID = "https://cdn.jsdelivr.net/gh/KarlRikardLarsson/qlik-forge@main/docs/oauth-client.json";
/** The port in the description. Another one is used when it is taken, which a tenant should accept for this computer. */
const PORT = 47823;
/** What the login may do: act as the person, and stay logged in. */
const SCOPE = "user_default offline_access";
const TIMEOUT_MS = 20_000;

export class BrowserLoginError extends QlikForgeError {
  constructor(message: string) {
    super("BROWSER_LOGIN_FAILED", message);
    this.name = "BrowserLoginError";
  }
}

export interface Tokens {
  access: string;
  refresh?: string;
}

/** The tenant's origin. A token must not travel over http, except to this computer. */
export function loginOrigin(tenantUrl: string): string {
  const { origin, protocol, hostname } = new URL(tenantUrl);
  if (protocol !== "https:" && !(isIPv4(hostname) && hostname.startsWith("127."))) {
    throw new BrowserLoginError("The tenant URL must start with https:// to log in.");
  }
  return origin;
}

/** Stops before the browser opens when the tenant says that it cannot know Qlik Forge by its address. */
export async function assertKnowsApps(origin: string, fetcher: typeof fetch = fetch): Promise<void> {
  const response = await request(fetcher, `${origin}/.well-known/oauth-authorization-server`, {}).catch(() => undefined);
  const body = response?.ok ? await readBody(response) : undefined;
  if (body && !readBoolean(body, ["client_id_metadata_document_supported"])) {
    throw new BrowserLoginError("This tenant does not accept apps that are described by a public address.");
  }
}

/**
 * The type that the description of Qlik Forge is served as. Fails when it is not online, because
 * Qlik Cloud reads it. Undefined when only this computer cannot reach it.
 */
export async function checkDescription(fetcher: typeof fetch = fetch): Promise<string | undefined> {
  const response = await request(fetcher, CLIENT_ID, { headers: { Accept: "application/json" } }).catch(() => undefined);
  if (!response || response.status === 403 || response.status === 407) {
    // A company's proxy answers like that.
    return undefined;
  }
  if (!response.ok || readString(await readBody(response), ["client_id"]) !== CLIENT_ID) {
    throw new BrowserLoginError(
      `The description of Qlik Forge is not online yet (HTTP ${response.status}). Try again later. The tenant was not asked.`,
    );
  }
  return response.headers.get("content-type")?.split(";")[0] ?? "no type";
}

/**
 * Sends the person to the tenant's login page, and waits for the browser to come
 * back to this computer. Undefined when the person cancels.
 */
export async function logIn(
  origin: string,
  openBrowser: (url: string) => Promise<boolean>,
  cancelled: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<Tokens | undefined> {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  let answered: (answer: URLSearchParams | undefined) => void = () => undefined;
  const answer = new Promise<URLSearchParams | undefined>((resolve) => (answered = resolve));
  cancelled.addEventListener("abort", () => answered(undefined));

  const server = createServer((incoming, response) => {
    const url = new URL(incoming.url ?? "/", "http://127.0.0.1");
    // Any page can call this address. Only the login that was started here knows the state.
    const isOurs = url.pathname === "/callback" && url.searchParams.get("state") === state;
    response.writeHead(isOurs ? 200 : 404, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" });
    response.end(isOurs ? "Qlik Forge has the answer. You can close this tab and go back to the editor." : "Not found");
    if (isOurs) {
      answered(url.searchParams);
    }
  });
  await listen(server, PORT).catch(() => listen(server, 0));

  try {
    const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
    const query = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: redirectUri,
      scope: SCOPE,
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    if (cancelled.aborted || !(await openBrowser(`${origin}/oauth/authorize?${query}`))) {
      return undefined;
    }
    const result = await answer;
    if (!result) {
      return undefined;
    }
    const code = result.get("code");
    if (!code) {
      const detail = [result.get("error"), result.get("error_description")].filter(Boolean).join(": ");
      throw new BrowserLoginError(`The tenant refused the login: ${detail || "no code was returned"}`);
    }
    return await fetchTokens(
      origin,
      { grant_type: "authorization_code", redirect_uri: redirectUri, code, code_verifier: verifier },
      fetcher,
    );
  } finally {
    server.close();
  }
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
}

/** Gets a new access token without the person. */
export function renew(
  origin: string,
  refresh: string,
  fetcher: typeof fetch = fetch,
): Promise<Tokens> {
  return fetchTokens(origin, { grant_type: "refresh_token", refresh_token: refresh }, fetcher);
}

async function fetchTokens(
  origin: string,
  grant: Record<string, string>,
  fetcher: typeof fetch,
): Promise<Tokens> {
  const response = await request(fetcher, `${origin}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ client_id: CLIENT_ID, ...grant }),
  });
  const body = await readBody(response);
  const access = response.ok ? readString(body, ["access_token"]) : undefined;
  if (!access) {
    const detail = redactSecretsInText(describe(response, body), Object.values(grant));
    throw new BrowserLoginError(`Qlik Cloud did not finish the login: ${detail}`);
  }
  return { access, refresh: readString(body, ["refresh_token"]) };
}

/** A redirect could carry a secret elsewhere, so none is followed. */
async function request(fetcher: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    const cause = (error as { cause?: { message?: string } }).cause?.message;
    throw new BrowserLoginError(`Could not reach the tenant: ${cause ?? (error instanceof Error ? error.message : String(error))}`);
  }
}

async function readBody(response: Response): Promise<Record<string, unknown> | undefined> {
  try {
    return asRecord(extractJsonPayload(await response.text()));
  } catch {
    return undefined;
  }
}

/** What Qlik Cloud says went wrong. Never the whole body, which can hold a secret. */
function describe({ status }: Response, body: Record<string, unknown> | undefined): string {
  const first = asRecord(asArray(body?.errors)[0]);
  const detail = readString(first, ["detail", "title"]) ?? readString(body, ["error_description", "error"]);
  return detail ? `${detail} (HTTP ${status})` : `HTTP ${status}`;
}
