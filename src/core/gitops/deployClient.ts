import { redactSecretsInText } from "../cli/redact";
import { QlikForgeError } from "../errors";
import { asArray, asRecord, extractJsonPayload, readString } from "../parsers/json";

/** What the deploy client sees when it signs in the way GitHub Actions will. */
export interface DeployClientSession {
  /** The bot user that Qlik Cloud creates at the client's first sign-in. */
  userId: string;
  /** The name that license assignments use for the bot user. */
  subject: string;
  canOpenApp(appId: string): Promise<boolean>;
}

export type SignInDeployClient = (
  tenantUrl: string,
  clientId: string,
  clientSecret: string,
) => Promise<DeployClientSession>;

const TIMEOUT_MS = 20_000;

/**
 * Uses HTTPS and not qlik-cli, because qlik-cli takes the secret as an argument
 * and saves it to a file.
 */
export function deployClientSignIn(fetcher: typeof fetch = fetch): SignInDeployClient {
  return async (tenantUrl, clientId, clientSecret) => {
    const request = async (path: string, init: RequestInit): Promise<Response> => {
      try {
        return await fetcher(`${tenantUrl}${path}`, {
          ...init,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        const cause = (error as { cause?: { message?: string } }).cause?.message;
        throw signInError(cause ?? (error instanceof Error ? error.message : String(error)));
      }
    };

    const response = await request("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "client_credentials",
      }),
    });
    const token = readString(await readRecord(response), ["access_token"]);
    if (!response.ok || !token) {
      throw signInError(redactSecretsInText(await describe(response), [clientSecret]));
    }

    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    const me = await request("/api/v1/users/me", { headers });
    const user = await readRecord(me);
    const userId = readString(user, ["id"]);
    if (!me.ok || !userId) {
      throw signInError(await describe(me));
    }
    return {
      userId,
      subject: readString(user, ["subject"]) ?? `qlikbot\\${clientId}`,
      canOpenApp: async (appId) =>
        (await request(`/api/v1/apps/${encodeURIComponent(appId)}`, { headers })).ok,
    };
  };
}

function signInError(detail: string): QlikForgeError {
  return new QlikForgeError(
    "DEPLOY_SIGN_IN_FAILED",
    `The OAuth client could not sign in to Qlik Cloud: ${detail}`,
  );
}

async function readRecord(response: Response): Promise<Record<string, unknown> | undefined> {
  return asRecord(extractJsonPayload(await response.clone().text()));
}

async function describe(response: Response): Promise<string> {
  const errors = asArray((await readRecord(response))?.errors);
  const first = asRecord(errors[0]);
  const detail = readString(first, ["detail", "title"]);
  return detail ? `${detail} (HTTP ${response.status})` : `HTTP ${response.status}`;
}
