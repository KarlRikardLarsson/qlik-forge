export interface GitHubResponse {
  status: number;
  json: unknown;
}

export type GitHubApi = (method: string, path: string, body?: unknown) => Promise<GitHubResponse>;

/** GitHub REST calls with a bearer token. The token is never written to a log. */
export function gitHubApi(token: string, fetchImpl: typeof fetch = fetch): GitHubApi {
  return async (method, path, body) => {
    const host = process.env.HYPERSMITH_GITHUB_API ?? "https://api.github.com";
    const response = await fetchImpl(`${host}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json: unknown = undefined;
    if (text) {
      try {
        json = JSON.parse(text) as unknown;
      } catch {
        json = { message: text };
      }
    }
    return { status: response.status, json };
  };
}

export function apiMessage(json: unknown, fallback: string): string {
  if (json && typeof json === "object" && "message" in json && typeof json.message === "string") {
    return json.message;
  }
  return fallback;
}
