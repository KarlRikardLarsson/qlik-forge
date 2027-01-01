import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as vscode from "vscode";

const execFileAsync = promisify(execFile);

export const GITHUB_SCOPES = ["repo", "workflow"];

/** The VS Code GitHub session, or a token from the GitHub CLI when that session is unavailable. */
export async function gitHubAccessToken(createIfNone: boolean): Promise<string | undefined> {
  const existing = await readSession(false);
  if (existing) {
    return existing;
  }
  // A login that is already on this computer can send the review without another prompt.
  const cli = await readCliToken();
  if (cli || !createIfNone) {
    return cli;
  }
  return readSession(true);
}

async function readSession(createIfNone: boolean): Promise<string | undefined> {
  try {
    const session = await vscode.authentication.getSession("github", GITHUB_SCOPES, {
      createIfNone,
      silent: !createIfNone,
    });
    return session?.accessToken;
  } catch {
    return undefined;
  }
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
