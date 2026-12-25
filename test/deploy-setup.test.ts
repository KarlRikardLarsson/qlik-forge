import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deployClientSignIn } from "../src/core/gitops/deployClient";
import { NotTenantAdminError, planDeploySetup, runDeploySetup } from "../src/core/gitops/deploySetup";
import { GitHubAccessError, parseGitHubRemote, type GitHubCli } from "../src/core/gitops/github";
import { GITHUB_DEPLOY_WORKFLOW_PATH } from "../src/core/gitops/workflow";
import { writeForgeManifest } from "../src/core/layout/manifest";
import type { CliResult, DownloadedApp } from "../src/core/types";
import { setUpGitHubDeploy } from "../src/extension/deploySetup";
import type { Session } from "../src/extension/session";
import { FakeCli } from "./helpers/fakeCli";

const { window } = vi.hoisted(() => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showQuickPick: vi.fn(),
    showTextDocument: vi.fn(),
    withProgress: (_options: unknown, task: (progress: unknown) => unknown) =>
      task({ report: vi.fn() }),
  },
}));
vi.mock("vscode", () => ({
  window,
  workspace: { openTextDocument: vi.fn() },
  env: { openExternal: vi.fn() },
  Uri: { parse: (value: string) => value },
  ProgressLocation: { Notification: 15 },
}));

const SECRET = "new-secret-value";
const CLIENT = "Qlik Forge deploy: acme/reports";
let root: string;

interface Tenant {
  clients: unknown[];
  assignments: unknown[];
  fail?: Record<string, string>;
}

function tenantCli(tenant: Partial<Tenant> = {}): FakeCli {
  const answer = (value: unknown): Partial<CliResult> => ({ stdout: JSON.stringify(value) });
  return new FakeCli((args) => {
    const command = args.join(" ");
    for (const [prefix, stderr] of Object.entries(tenant.fail ?? {})) {
      if (command.startsWith(prefix)) {
        return { exitCode: 1, stderr };
      }
    }
    if (command.startsWith("context ls")) {
      return answer([{ name: "dev", current: true, server: "https://tenant.example" }]);
    }
    if (command.startsWith("oauth-client ls")) return answer(tenant.clients ?? []);
    if (command.startsWith("oauth-client create")) {
      return answer({ clientId: "client-1", clientSecret: SECRET });
    }
    if (command.startsWith("oauth-client client-secret create")) {
      return answer({ clientId: "client-1", clientSecret: SECRET, hint: "new" });
    }
    if (command.startsWith("space assignment ls")) return answer(tenant.assignments ?? []);
    if (command.startsWith("space ls")) {
      return answer([
        { id: "shared", name: "Sales dev", type: "shared" },
        { id: "managed", name: "Sales prod", type: "managed" },
      ]);
    }
    if (command.startsWith("app ls")) {
      return answer([
        { resourceId: "app-1", name: "Sales", spaceId: "shared" },
        { resourceId: "app-2", name: "Mine" },
      ]);
    }
    return answer({});
  });
}

interface FakeGitHub {
  gh: GitHubCli;
  calls: string[];
  saved: Record<string, string>;
}

function fakeGitHub(existing: string[] = [], failOn?: string): FakeGitHub {
  const calls: string[] = [];
  const saved: Record<string, string> = {};
  const gh: GitHubCli = async (args, input) => {
    calls.push(args.join(" "));
    if (args[0] === "secret") {
      if (args[2] === failOn) {
        return { stdout: "", stderr: "HTTP 500", exitCode: 1 };
      }
      saved[args[2]!] = input ?? "";
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    const body = args[1]!.includes("/actions/secrets")
      ? { secrets: existing.map((name) => ({ name })) }
      : { full_name: "acme/reports", default_branch: "main" };
    return { stdout: JSON.stringify(body), stderr: "", exitCode: 0 };
  };
  return { gh, calls, saved };
}

const signIn = async () => ({ userId: "bot-1", canOpenApp: async () => true });
const sleep = async () => undefined;

async function addApps(...apps: Array<Partial<DownloadedApp>>): Promise<void> {
  await writeForgeManifest(root, {
    version: 1,
    defaults: { autoPublish: false },
    apps: apps.map((app) => ({
      appId: "app-1",
      appName: "Sales",
      srcPath: `apps/${app.appName ?? "Sales"}/src`,
      scriptPath: "qlik cloud/Sales.app.qvs",
      ...app,
    })),
  });
}

function changes(cli: FakeCli): string[] {
  return cli.invocations().filter((call) => / (create|update|rm) /.test(call));
}

beforeEach(async () => {
  vi.clearAllMocks();
  root = await mkdtemp(join(tmpdir(), "qlik-forge-deploy-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/reports.git"], { cwd: root });
});

afterEach(() => rm(root, { recursive: true, force: true }));

describe("planning the GitHub setup", () => {
  it("asks for the smallest space roles that the apps need, and changes nothing", async () => {
    await addApps({ autoPublish: true, targetSpaceId: "managed" });
    const cli = tenantCli();
    const plan = await planDeploySetup(cli, root, fakeGitHub().gh);
    expect(plan).toMatchObject({
      tenantHost: "tenant.example",
      clientName: CLIENT,
      existingClient: undefined,
      warnings: [],
      spaces: [
        { name: "Sales dev", roles: ["producer"] },
        { name: "Sales prod", roles: ["publisher"] },
      ],
    });
    expect(changes(cli)).toEqual([]);

    await addApps({ deployScript: true });
    expect((await planDeploySetup(cli, root, fakeGitHub().gh)).spaces).toMatchObject([
      { roles: ["producer", "codeveloper"] },
    ]);
  });

  it("warns about apps that GitHub cannot deploy", async () => {
    await addApps({ appId: "app-2", appName: "Mine" }, { appId: "gone", appName: "Gone" });
    const plan = await planDeploySetup(tenantCli(), root, fakeGitHub().gh);
    expect(plan.spaces).toEqual([]);
    expect(plan.warnings.join()).toMatch(/Gone was not found.*Mine is in a personal space/);
  });

  it("stops when the person is not a tenant admin or has no GitHub access", async () => {
    const denied = tenantCli({ fail: { "oauth-client ls": "403 Forbidden" } });
    await expect(planDeploySetup(denied, root, fakeGitHub().gh)).rejects.toThrow(NotTenantAdminError);

    const signedOut: GitHubCli = async () => ({ stdout: "", stderr: "gh auth login", exitCode: 4 });
    await expect(planDeploySetup(tenantCli(), root, signedOut)).rejects.toMatchObject({
      problem: "signed-out",
    });
    const hidden: GitHubCli = async () => ({ stdout: "", stderr: "gh: Not Found (HTTP 404)", exitCode: 1 });
    await expect(planDeploySetup(tenantCli(), root, hidden)).rejects.toMatchObject({
      problem: "no-access",
    });
    await mkdir(join(root, "sub"));
    await expect(planDeploySetup(tenantCli(), join(root, "sub"), hidden)).rejects.toThrow(GitHubAccessError);
  });

  it("reads the repository from the remote", () => {
    for (const remote of [
      "https://github.com/acme/reports.git",
      "https://user@github.com/acme/reports",
      "git@github.com:acme/reports.git",
      "git@github.com-work:acme/reports.git",
      "ssh://git@github.com/acme/reports.git",
    ]) {
      expect(parseGitHubRemote(remote)).toBe("acme/reports");
    }
    expect(parseGitHubRemote("https://github.com.example.org/acme/reports.git")).toBeUndefined();
    expect(parseGitHubRemote("https://gitlab.com/acme/reports.git")).toBeUndefined();
  });
});

describe("running the GitHub setup", () => {
  it("creates the client, gives it access, and passes the secret only through stdin", async () => {
    await addApps({});
    const cli = tenantCli();
    const github = fakeGitHub();
    const plan = await planDeploySetup(cli, root, github.gh);
    const result = await runDeploySetup(cli, plan, { gh: github.gh, signIn, sleep });

    expect(result).toEqual({ clientId: "client-1", problems: [] });
    expect(github.saved).toEqual({
      QLIK_TENANT_URL: "https://tenant.example",
      QLIK_OAUTH_CLIENT_ID: "client-1",
      QLIK_OAUTH_CLIENT_SECRET: SECRET,
    });
    expect(changes(cli)).toHaveLength(2);
    expect(changes(cli)[1]).toContain("--spaceId shared --type user --assigneeId bot-1 --roles producer");
    // A terminal can switch the active context while the setup runs.
    expect(changes(cli).every((call) => call.endsWith("--context dev"))).toBe(true);
    expect([...cli.invocations(), ...github.calls].join("\n")).not.toContain(SECRET);
  });

  it("reuses the client on a second run and removes its old secret last", async () => {
    await addApps({});
    const cli = tenantCli({
      clients: [
        { clientId: "other", clientName: "Another client" },
        { clientId: "client-1", clientName: CLIENT, clientSecrets: [{ hint: "old" }] },
      ],
      assignments: [{ id: "a1", assigneeId: "bot-1", roles: ["consumer"] }],
    });
    const { gh } = fakeGitHub();
    await runDeploySetup(cli, await planDeploySetup(cli, root, gh), { gh, signIn, sleep });
    expect(changes(cli).map((call) => call.split(" --")[0])).toEqual([
      "oauth-client client-secret create",
      "space assignment update a1",
      "oauth-client client-secret rm old",
    ]);
    expect(changes(cli)[1]).toContain("--roles consumer,producer");
  });

  it("says what was created when GitHub fails, without the secret", async () => {
    const cli = tenantCli();
    const { gh } = fakeGitHub([], "QLIK_OAUTH_CLIENT_SECRET");
    const plan = await planDeploySetup(cli, root, gh);
    const error = await runDeploySetup(cli, plan, { gh, signIn, sleep }).catch((cause: Error) => cause);
    expect(error).toMatchObject({ code: "DEPLOY_SETUP_INCOMPLETE" });
    const { message } = error as Error;
    expect(message).toContain(`created the OAuth client "${CLIENT}"`);
    expect(message).toContain("Run the command again");
    expect(message).toContain("(client-1)");
    expect(message).not.toContain(SECRET);
  });

  it("keeps the working secret when a renewal fails", async () => {
    const cli = tenantCli({
      clients: [{ clientId: "client-1", clientName: CLIENT, clientSecrets: [{ hint: "old" }] }],
    });
    const { gh, saved } = fakeGitHub();
    const plan = await planDeploySetup(cli, root, gh);
    const failing = vi.fn().mockRejectedValue(new Error("no sign-in"));
    await expect(runDeploySetup(cli, plan, { gh, signIn: failing, sleep })).rejects.toThrow(
      "Nothing was changed",
    );
    expect(failing).toHaveBeenCalledTimes(5);
    expect(saved).toEqual({});
    expect(changes(cli).join()).toContain("client-secret rm new");
    expect(changes(cli).join()).not.toContain("client-secret rm old");
  });

  it("finishes and names the space when access is refused", async () => {
    await addApps({});
    const cli = tenantCli({ fail: { "space assignment create": "403 Forbidden" } });
    const { gh, saved } = fakeGitHub();
    const closed = async () => ({ userId: "bot-1", canOpenApp: async () => false });
    const plan = await planDeploySetup(cli, root, gh);
    const { problems } = await runDeploySetup(cli, plan, { gh, signIn: closed, sleep });
    expect(problems[0]).toContain("to the space Sales dev with Can edit");
    expect(problems[1]).toContain("cannot open Sales");
    expect(Object.keys(saved)).toHaveLength(3);
  });

  it("reports a client that Qlik Cloud answered with in an unknown format, without the output", async () => {
    const cli = new FakeCli(() => ({ stdout: `oops ${SECRET}` }));
    const plan = await planDeploySetup(tenantCli(), root, fakeGitHub().gh);
    const error = await runDeploySetup(cli, plan, { signIn, sleep }).catch((cause: Error) => cause);
    expect((error as Error).message).toContain("did not return a client ID and secret");
    expect((error as Error).message).not.toContain(SECRET);
  });
});

describe("signing in as the client", () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("reads the bot user and checks app access with its own token", async () => {
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/oauth/token")) return json(200, { access_token: "token" });
      expect(init?.headers).toMatchObject({ Authorization: "Bearer token" });
      if (String(url).endsWith("/users/me")) return json(200, { id: "bot-1" });
      return json(String(url).endsWith("/open") ? 200 : 404, {});
    });
    const session = await deployClientSignIn(fetcher)("https://tenant.example", "id", SECRET);
    expect(session.userId).toBe("bot-1");
    expect(await session.canOpenApp("open")).toBe(true);
    expect(await session.canOpenApp("closed")).toBe(false);
    expect(fetcher.mock.calls.map(([url]) => String(url)).join()).not.toContain(SECRET);
  });

  it("gives the reason, without the secret", async () => {
    const fetcher = async () => json(401, { errors: [{ title: `bad ${SECRET}` }] });
    await expect(deployClientSignIn(fetcher)("https://tenant.example", "id", SECRET)).rejects.toThrow(
      "bad *** (HTTP 401)",
    );
  });
});

describe("the command", () => {
  const session = (cli: FakeCli) =>
    ({ cli: () => cli, isCliAvailable: async () => true, log: vi.fn(), showError: vi.fn() }) as unknown as Session;

  /** Puts a fake gh first on PATH, because the command starts the real one. */
  async function installGh(): Promise<void> {
    const bin = join(root, ".bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "gh"),
      `#!/bin/sh\ncase "$*" in\n*actions/secrets*) echo '{"secrets":[]}' ;;\n*) echo '{"full_name":"acme/reports","default_branch":"main"}' ;;\nesac\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  }
  afterEach(() => vi.unstubAllEnvs());

  it.skipIf(process.platform === "win32")("names the tenant and repository, and creates nothing when cancelled", async () => {
    await installGh();
    await addApps({});
    const cli = tenantCli();
    await setUpGitHubDeploy(session(cli), root, "1.2.3", async () => true);
    const [message, { modal, detail }] = window.showWarningMessage.mock.calls[0] as [
      string,
      { modal: boolean; detail: string },
    ];
    expect(message).toBe("Let acme/reports deploy to tenant.example?");
    expect(modal).toBe(true);
    expect(detail).toContain("Give it access to Sales dev: Can edit.");
    expect(changes(cli)).toEqual([]);
    await expect(access(join(root, GITHUB_DEPLOY_WORKFLOW_PATH))).rejects.toThrow();
  });

  it("does nothing in the wrong tenant", async () => {
    const cli = tenantCli();
    await setUpGitHubDeploy(session(cli), root, "1.2.3", async () => false);
    expect(cli.calls).toEqual([]);
    expect(window.showWarningMessage).not.toHaveBeenCalled();
  });

  it("falls back to the manual steps", async () => {
    execFileSync("git", ["remote", "remove", "origin"], { cwd: root });
    window.showWarningMessage.mockResolvedValueOnce("Set Up by Hand");
    window.showQuickPick.mockResolvedValueOnce({ authMode: "api-key" });
    await setUpGitHubDeploy(session(tenantCli()), root, "1.2.3", async () => true);
    await access(join(root, GITHUB_DEPLOY_WORKFLOW_PATH));
    expect(window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining("Configure GitHub secrets: QLIK_TENANT_URL, QLIK_API_KEY"),
    );
  });
});
