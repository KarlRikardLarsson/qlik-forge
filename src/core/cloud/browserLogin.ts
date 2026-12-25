import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { isIPv4, type AddressInfo } from "node:net";
import { redactSecretsInText } from "../cli/redact";
import { QlikForgeError } from "../errors";
import { asArray, asRecord, extractJsonPayload, readBoolean, readString } from "../parsers/json";

/** What the login may do: act as the person, and stay logged in. Qlik Cloud gives an app that registers itself no more. */
const SCOPE = "user_default offline_access";
const TIMEOUT_MS = 20_000;

export class BrowserLoginError extends QlikForgeError {
  constructor(message: string) {
    super("BROWSER_LOGIN_FAILED", message);
    this.name = "BrowserLoginError";
  }
}

export interface RegisteredClient {
  id: string;
  secret?: string;
  /** What the tenant lets the app ask for. It can be less than the app wanted. */
  scope: string;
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

/** Whether the tenant accepts an app that is described by a public web address, which needs no setting in the tenant. */
export async function acceptsMetadataDocument(origin: string, fetcher: typeof fetch = fetch): Promise<boolean | undefined> {
  const response = await request(fetcher, `${origin}/.well-known/oauth-authorization-server`, {}).catch(() => undefined);
  return response?.ok ? readBoolean(await readBody(response), ["client_id_metadata_document_supported"]) ?? false : undefined;
}

/** Adds Qlik Forge to the tenant. It has no access until a tenant admin approves it, and is deleted after an hour if none does. */
export async function registerClient(
  origin: string,
  redirectUri: string,
  fetcher: typeof fetch = fetch,
): Promise<RegisteredClient> {
  let refused = "";
  // Which of the two a tenant allows is a setting. Qlik Cloud keeps only an app with a secret logged in.
  for (const method of ["client_secret_post", "none"]) {
    const response = await request(fetcher, `${origin}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_name: "Qlik Forge (login test)",
        client_uri: "https://github.com/KarlRikardLarsson/qlik-forge",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: method,
        scope: SCOPE,
      }),
    });
    const body = await readBody(response);
    const id = response.ok ? readString(body, ["client_id"]) : undefined;
    if (id) {
      const secret = readString(body, ["client_secret"]);
      return { id, secret, scope: readString(body, ["scope"]) ?? (secret ? SCOPE : "user_default") };
    }
    refused = describe(response, body);
    if (response.status !== 400) {
      break;
    }
  }
  throw new BrowserLoginError(
    `The tenant did not let Qlik Forge register itself: ${refused}. A tenant admin can allow it in Qlik Cloud under Administration > Settings > Security > Dynamic client registration.`,
  );
}

/**
 * Registers the app, sends the person to the tenant's login page, and waits for the browser to come
 * back to this computer. Undefined when the person cancels.
 */
export async function logIn(
  origin: string,
  openBrowser: (url: string) => Promise<boolean>,
  cancelled: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<{ client: RegisteredClient; tokens: Tokens } | undefined> {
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
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
    const client = await registerClient(origin, redirectUri, fetcher);
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.id,
      redirect_uri: redirectUri,
      scope: wantedScope(client.scope),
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
    const tokens = await fetchTokens(
      origin,
      client,
      { grant_type: "authorization_code", redirect_uri: redirectUri, code, code_verifier: verifier },
      fetcher,
    );
    return { client, tokens };
  } finally {
    server.close();
  }
}

/** The tenant can add scopes that nobody asked for, such as the one for its AI tools. */
function wantedScope(granted: string): string {
  const allowed = granted.split(" ");
  return SCOPE.split(" ").filter((scope) => allowed.includes(scope)).join(" ") || SCOPE;
}

/** Gets a new access token without the person. */
export function renew(
  origin: string,
  client: RegisteredClient,
  refresh: string,
  fetcher: typeof fetch = fetch,
): Promise<Tokens> {
  return fetchTokens(origin, client, { grant_type: "refresh_token", refresh_token: refresh }, fetcher);
}

async function fetchTokens(
  origin: string,
  client: RegisteredClient,
  grant: Record<string, string>,
  fetcher: typeof fetch,
): Promise<Tokens> {
  const secret: Record<string, string> = client.secret ? { client_secret: client.secret } : {};
  const response = await request(fetcher, `${origin}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ client_id: client.id, ...secret, ...grant }),
  });
  const body = await readBody(response);
  const access = response.ok ? readString(body, ["access_token"]) : undefined;
  if (!access) {
    const detail = redactSecretsInText(describe(response, body), [...Object.values(secret), ...Object.values(grant)]);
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
