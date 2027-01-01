import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as vscode from "vscode";

const execFileAsync = promisify(execFile);

export const GITHUB_SCOPES = ["repo", "workflow"];

/** The VS Code GitHub session, or a token from the GitHub CLI when that session is unavailable. */
export async function gitHubAccessToken(createIfNone: boolean): Promise<string | undefined> {
  try {
    const session = await vscode.authentication.getSession("github", GITHUB_SCOPES, {
      createIfNone,
      silent: !createIfNone,
    });
    if (session?.accessToken) {
      return session.accessToken;
    }
  } catch {
    // code-server and some hosts have no GitHub sign-in. The CLI is the fallback.
  }
  if (!createIfNone) {
    return readCliToken();
  }
  return readCliToken();
}

export async function gitHubSignedIn(): Promise<boolean> {
  return Boolean(await gitHubAccessToken(false));
}

async function readCliToken(): Promise<string | undefined> {
  const fromEnv = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (fromEnv) {
    return fromEnv;
  }
  try {
    const { stdout } = await execFileAsync("gh", ["auth", "token"], {
      timeout: 10_000,
      windowsHide: true,
      env: { ...process.env, GH_PROMPT_DISABLED: "1" },
    });
    const token = stdout.trim();
    return token || undefined;
  } catch {
    return undefined;
  }
}
