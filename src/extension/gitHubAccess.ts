import * as vscode from "vscode";
import { NotTenantAdminError } from "../core/cloud/oauthClient";
import { errorMessage } from "../core/errors";
import { WrongFolderError } from "../core/gitops/deploySetup";
import { GitHubAccessError } from "../core/gitops/github";
import { isRepositoryName, planPublish, publishFolder, type PublishPlan } from "../core/gitops/publishFolder";
import { bullets, withProgress } from "./progress";
import type { Session } from "./session";

const CHECK_AGAIN = "Check Again";
const GET_GITHUB_CLI = "Get GitHub CLI";
const SIGN_IN = "Sign In to GitHub";
const OTHER_ACCOUNT = "Use Another Account";
const PUBLISH = "Publish to GitHub";
const OPEN_FOLDER = "Open Folder";
const PUBLISH_PRIVATE = "Publish as Private";

/**
 * Runs a task that needs the open folder's GitHub repository. When GitHub is not ready, it says why,
 * lets the person fix it, and tries again. "skipped" only when the person chose the skip button, and
 * undefined when they stopped.
 */
export async function withGitHub<T>(
  session: Session,
  root: string | undefined,
  skip: string,
  task: (root: string) => Promise<T>,
): Promise<{ value: T } | "skipped" | undefined> {
  for (;;) {
    let problem: unknown;
    if (root) {
      try {
        return { value: await withProgress("Checking GitHub", () => task(root)) };
      } catch (error) {
        if (error instanceof WrongFolderError || error instanceof NotTenantAdminError) {
          throw error;
        }
        problem = error;
      }
    } else {
      problem = new GitHubAccessError("no-folder", "No folder is open.");
    }

    const next = await askToFix(session, root, problem, skip);
    if (next !== "again") {
      return next;
    }
  }
}

async function askToFix(
  session: Session,
  root: string | undefined,
  problem: unknown,
  skip: string,
): Promise<"again" | "skipped" | undefined> {
  const reason = errorMessage(problem);
  session.log(`GitHub is not ready: ${reason}`);
  const { help, actions } = remedy(problem);
  const choice = await vscode.window.showWarningMessage(
    "GitHub is not ready yet.",
    { modal: true, detail: [reason, help].filter(Boolean).join("\n\n") },
    ...actions,
    skip,
  );
  switch (choice) {
    case undefined:
      return undefined;
    case skip:
      return "skipped";
    case GET_GITHUB_CLI:
      await vscode.env.openExternal(vscode.Uri.parse("https://cli.github.com"));
      return "again";
    case SIGN_IN:
    case OTHER_ACCOUNT:
      await signIn();
      return "again";
    case OPEN_FOLDER:
      // The window reloads with the other folder.
      await vscode.commands.executeCommand("vscode.openFolder");
      return undefined;
    case PUBLISH:
      return root ? publish(session, root, skip) : undefined;
    default:
      return "again";
  }
}

function remedy(problem: unknown): { help?: string; actions: string[] } {
  switch (problem instanceof GitHubAccessError ? problem.problem : undefined) {
    case "no-folder":
      return { help: "Open the folder for this tenant's apps, and run the command again.", actions: [OPEN_FOLDER] };
    case "no-cli":
      return {
        help: "Hypersmith uses it to save the GitHub credentials. Install it, and choose Check Again. If it is still not found, restart VS Code.",
        actions: [GET_GITHUB_CLI, CHECK_AGAIN],
      };
    case "signed-out":
      return {
        help: "Run gh auth login in a terminal, then choose Check Again.",
        actions: [SIGN_IN],
      };
    case "no-access":
      return {
        help: "Sign in with an account that can, or ask an owner of the repository for access.",
        actions: [OTHER_ACCOUNT, CHECK_AGAIN],
      };
    case "not-published":
      return { help: "Hypersmith can publish it to a new private repository.", actions: [PUBLISH] };
    case "no-repository":
      return { actions: [OPEN_FOLDER] };
    default:
      return { actions: [CHECK_AGAIN] };
  }
}

/** Opens the browser confirmation that adds the workflow scope, then lets git use that sign-in. */
export async function refreshWorkflowPermission(): Promise<void> {
  await runGhTerminal("Allow GitHub workflow updates", "Confirm GitHub workflow permission in the browser", [
    "auth",
    "refresh",
    "-h",
    "github.com",
    "-s",
    "workflow",
  ]);
}

/** The GitHub CLI signs in itself, so Hypersmith never sees the token. It needs workflow for the pull request. */
async function signIn(): Promise<void> {
  await runGhTerminal("Sign in to GitHub", "Sign in to GitHub in the terminal", [
    "auth",
    "login",
    "--hostname",
    "github.com",
    "--git-protocol",
    "https",
    "--web",
    "--scopes",
    "workflow",
  ]);
}

async function runGhTerminal(name: string, title: string, shellArgs: string[]): Promise<void> {
  const terminal = vscode.window.createTerminal({
    name,
    shellPath: process.platform === "win32" ? "gh.exe" : "gh",
    shellArgs,
  });
  terminal.show();
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: true },
    (_progress, cancelled) =>
      new Promise<void>((resolve) => {
        const closed = vscode.window.onDidCloseTerminal((entry) => {
          if (entry === terminal) {
            closed.dispose();
            resolve();
          }
        });
        cancelled.onCancellationRequested(() => terminal.dispose());
      }),
  );
}

async function publish(session: Session, root: string, skip: string): Promise<"again" | "skipped" | undefined> {
  let plan: PublishPlan;
  try {
    plan = await withProgress("Checking GitHub", () => planPublish(root));
  } catch (error) {
    return askToFix(session, root, error, skip);
  }
  const name = (
    await vscode.window.showInputBox({
      title: PUBLISH,
      prompt: "Name of the new private repository, as owner/name. The owner can be an organization.",
      value: plan.suggestedName,
      ignoreFocusOut: true,
      validateInput: (value) => (isRepositoryName(value.trim()) ? undefined : "Enter it as owner/name"),
    })
  )?.trim();
  if (!name) {
    return undefined;
  }
  const choice = await vscode.window.showWarningMessage(
    `Publish this folder to ${name}?`,
    { modal: true, detail: `${describe(plan)}\n\nThe repository is private. Only people you give access can see it.` },
    PUBLISH_PRIVATE,
  );
  if (choice !== PUBLISH_PRIVATE) {
    return undefined;
  }
  try {
    await withProgress(`Publishing to ${name}`, () => publishFolder(root, name, plan));
    session.log(`Published the folder to ${name}`);
    return "again";
  } catch (error) {
    return askToFix(session, root, error, skip);
  }
}

function describe({ files }: PublishPlan): string {
  if (!files) {
    return "This uploads the commits of the current branch. Changes that are not committed stay on this computer.";
  }
  if (files.length === 0) {
    return "The folder has no files to upload, so the repository starts empty.";
  }
  // A folder of apps has hundreds of files, so this shows the top level only.
  const top = new Map<string, number>();
  for (const file of files) {
    const [first = file, ...rest] = file.split("/");
    const name = rest.length > 0 ? `${first}/` : first;
    top.set(name, (top.get(name) ?? 0) + 1);
  }
  const lines = [...top].map(([name, count]) => (name.endsWith("/") ? `${name} (${count} ${count === 1 ? "file" : "files"})` : name));
  const more = lines.length - 12;
  return `This commits and uploads ${files.length} ${files.length === 1 ? "file" : "files"}. To leave some out, press Cancel and add them to .gitignore first.\n${bullets(
    [...lines.slice(0, 12), ...(more > 0 ? [`and ${more} more`] : [])],
  )}`;
}
