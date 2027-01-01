import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deployClientSignIn } from "../src/core/gitops/deployClient";
import { findLicenseProblem } from "../src/core/gitops/deployLicense";
import { NotTenantAdminError } from "../src/core/cloud/oauthClient";
import { planDeploySetup, runDeploySetup, savePastedGitHubCredentials, withCurrentClient, withSpaces, WrongFolderError } from "../src/core/gitops/deploySetup";
import { GitHubAccessError, parseGitHubRemote, type GitHubCli } from "../src/core/gitops/github";
import { GITHUB_DEPLOY_WORKFLOW_PATH } from "../src/core/gitops/workflow";
import { openWorkflowPullRequest } from "../src/core/gitops/workflowPullRequest";
import { writeForgeManifest } from "../src/core/layout/manifest";
import type { CliResult, DownloadedApp } from "../src/core/types";
import { setUpGitHubDeploy } from "../src/extension/deploySetup";
import type { AsAdmin } from "../src/extension/adminContext";
import type { Session } from "../src/extension/session";
import { contextTable, FakeCli } from "./helpers/fakeCli";

const { window } = vi.hoisted(() => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showQuickPick: vi.fn(),
    showTextDocument: vi.fn(),
    withProgress: (_options: unknown, task: (progress: unknown, token: unknown) => unknown) =>
      task({ report: vi.fn() }, { isCancellationRequested: false }),
  },
}));
vi.mock("vscode", () => ({
  window,
  workspace: { openTextDocument: vi.fn() },
  env: { openExternal: vi.fn(), clipboard: { writeText: vi.fn(), readText: vi.fn(async () => "") } },
  Uri: { parse: (value: string) => value },
  ProgressLocation: { Notification: 15 },
}));

const SECRET = "new-secret-value";
const CLIENT = "Hypersmith";
const OLD_CLIENT = "Qlik Forge deploy: acme/reports";
let root: string;

interface Tenant {
  clients: unknown[];
  assignments: unknown[];
  fail?: Record<string, string>;
  licenses: { assigned?: unknown[]; used?: number; overage?: number; automatic?: boolean };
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
      return { stdout: contextTable([{ name: "dev", current: true, server: "https://tenant.example" }]) };
    }
    if (command.startsWith("oauth-client ls")) return answer(tenant.clients ?? []);
    if (command.startsWith("oauth-client create")) {
      return answer({ clientId: "client-1", clientSecret: SECRET });
    }
    if (command.startsWith("oauth-client client-secret create")) {
      return answer({ clientId: "client-1", clientSecret: SECRET, hint: "new" });
    }
    const { assigned = [], used = 6, overage = 0, automatic = true } = tenant.licenses ?? {};
    if (command.startsWith("license assignment")) return answer(assigned);
    if (command.startsWith("license settings")) return answer({ autoAssignProfessional: automatic });
    if (command.startsWith("license overview")) {
      return answer({ allotments: [{ name: "professional", units: 7, unitsUsed: used, overage }] });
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
  variables: Record<string, string>;
}

function fakeGitHub(existing: string[] = [], failOn?: string, variables: Record<string, string> = {}): FakeGitHub {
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
    if (args[0] === "variable") {
      variables[args[2]!] = args.at(-1)!;
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    const variable = /\/actions\/variables\/(\w+)$/.exec(args[1]!)?.[1];
    if (variable) {
      return variable in variables
        ? { stdout: JSON.stringify({ name: variable, value: variables[variable] }), stderr: "", exitCode: 0 }
        : { stdout: "", stderr: "HTTP 404", exitCode: 1 };
    }
    const body = args[1]!.includes("/actions/secrets")
      ? { secrets: [...new Set([...existing, ...Object.keys(saved)])].map((name) => ({ name })) }
      : args[1]!.includes("/actions/variables?")
        ? { variables: Object.keys(variables).map((name) => ({ name })) }
        : { full_name: "acme/reports", default_branch: "main" };
    return { stdout: JSON.stringify(body), stderr: "", exitCode: 0 };
  };
  return { gh, calls, saved, variables };
}

const signIn = async () => ({ userId: "bot-1", subject: "qlikbot\\client-1", canOpenApp: async () => true });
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
  root = await mkdtemp(join(tmpdir(), "hypersmith-deploy-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/reports.git"], { cwd: root });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(join(root, "..", "remote.git"), { recursive: true, force: true });
});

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
        { name: "Sales dev", roles: ["producer", "codeveloper"] },
        { name: "Sales prod", roles: ["publisher"] },
      ],
    });
    expect(changes(cli)).toEqual([]);

    await addApps({ deployScript: false });
    expect((await planDeploySetup(cli, root, fakeGitHub().gh)).spaces).toMatchObject([{ roles: ["producer"] }]);
  });

  it("lets the person choose spaces when no apps are downloaded yet", async () => {
    const plan = await planDeploySetup(tenantCli(), root, fakeGitHub().gh);
    expect(plan.choices).toEqual([
      { id: "shared", name: "Sales dev", roles: ["producer", "codeveloper"] },
      { id: "managed", name: "Sales prod", roles: ["publisher"] },
    ]);
    expect(plan.warnings).toHaveLength(1);
    expect(withSpaces(plan, [])).toMatchObject({ spaces: [], warnings: plan.warnings });
    expect(withSpaces(plan, plan.choices.slice(0, 1))).toMatchObject({ spaces: [{ id: "shared" }], warnings: [] });
  });

  it("warns about apps that GitHub cannot deploy", async () => {
    await addApps({ appId: "app-2", appName: "Mine" }, { appId: "gone", appName: "Gone" });
    const plan = await planDeploySetup(tenantCli(), root, fakeGitHub().gh);
    expect(plan.spaces).toEqual([]);
    expect(plan.warnings.join()).toMatch(/Gone was not found.*Mine is in a personal space/);
  });

  it("stops in a folder of another tenant, before anything is created", async () => {
    const secrets = ["QLIK_TENANT_URL", "QLIK_OAUTH_CLIENT_ID", "QLIK_OAUTH_CLIENT_SECRET"];
    const plan = (variables: Record<string, string>, clients: unknown[] = []) => {
      const cli = tenantCli({ clients } as Tenant);
      return planDeploySetup(cli, root, fakeGitHub(secrets, undefined, variables).gh).finally(() =>
        expect(changes(cli)).toEqual([]),
      );
    };
    const shared = { clientId: "client-1", clientName: CLIENT, clientSecrets: [{ hint: "a" }] };
    const own = { clientId: "client-2", clientName: "Qlik Forge deploy: acme/reports", clientSecrets: [] };
    await expect(plan({ QLIK_OAUTH_SECRET_HINT: "elsewhere a" }, [shared])).rejects.toThrow(WrongFolderError);
    await expect(plan({}, [shared])).rejects.toThrow("probably deploys to another tenant");
    expect((await plan({ QLIK_OAUTH_SECRET_HINT: "client-1 a" }, [shared])).replacedSecrets).toEqual(["a"]);
    expect((await plan({}, [own])).clientName).toBe(own.clientName);

    await addApps({ appId: "gone", appName: "Gone" });
    await expect(planDeploySetup(tenantCli(), root, fakeGitHub().gh)).rejects.toThrow("None of the apps");
    await addApps({ tenant: "other.example" });
    await expect(planDeploySetup(tenantCli(), root, fakeGitHub().gh)).rejects.toThrow("other.example");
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
      QLIK_OAUTH_CLIENT_SECRET: SECRET,
    });
    expect(github.variables).toMatchObject({
      QLIK_TENANT_URL: "https://tenant.example",
      QLIK_OAUTH_CLIENT_ID: "client-1",
    });
  });

  it("saves pasted client credentials as variables and a secret, then checks the sign-in", async () => {
    const github = fakeGitHub();
    const problems = await savePastedGitHubCredentials(
      "https://tenant.example",
      "acme/reports",
      "client-1",
      SECRET,
      { gh: github.gh, signIn, sleep },
    );
    expect(problems).toEqual([]);
    expect(github.saved).toEqual({ QLIK_OAUTH_CLIENT_SECRET: SECRET });
    expect(github.variables).toMatchObject({
      QLIK_TENANT_URL: "https://tenant.example",
      QLIK_OAUTH_CLIENT_ID: "client-1",
    });
    expect(github.calls.join("\n")).not.toContain(SECRET);
  });

  it("reuses the client on a second run and removes its old secret last", async () => {
    await addApps({});
    const cli = tenantCli({
      clients: [
        { clientId: "other", clientName: "Another client" },
        { clientId: "client-1", clientName: OLD_CLIENT, clientSecrets: [{ hint: "old" }] },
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

  it("keeps the team's secrets, and deletes only the one that GitHub had", async () => {
    const secrets = (...hints: string[]) => [
      { clientId: "client-1", clientName: CLIENT, clientSecrets: hints.map((hint) => ({ hint })) },
    ];
    const github = fakeGitHub();
    const first = tenantCli({ clients: secrets("team") });
    await runDeploySetup(first, await planDeploySetup(first, root, github.gh), { gh: github.gh, signIn, sleep });
    expect(changes(first).join()).not.toContain("client-secret rm");
    expect(github.variables).toMatchObject({ QLIK_OAUTH_SECRET_HINT: "client-1 new" });

    const second = tenantCli({ clients: secrets("team", "new") });
    await runDeploySetup(second, await planDeploySetup(second, root, github.gh), { gh: github.gh, signIn, sleep });
    expect(changes(second).join()).toContain("client-secret rm new");
    expect(changes(second).join()).not.toContain("rm team");
  });

  it("moves a repository to the shared client, and names the one to delete", async () => {
    const cli = tenantCli({
      clients: [
        { clientId: "old-1", clientName: OLD_CLIENT, clientSecrets: [{ hint: "old" }] },
        { clientId: "client-1", clientName: CLIENT, clientSecrets: [{ hint: "team" }] },
      ],
    });
    const github = fakeGitHub();
    const plan = await planDeploySetup(cli, root, github.gh);
    const { problems } = await runDeploySetup(cli, plan, { gh: github.gh, signIn, sleep });
    expect(github.variables.QLIK_OAUTH_CLIENT_ID).toBe("client-1");
    expect(problems.join()).toContain(`no longer uses "${OLD_CLIENT}"`);
    expect(changes(cli).join()).not.toContain("client-secret rm");
  });

  it("uses the team login that was created after the plan was made", async () => {
    const { gh } = fakeGitHub();
    const plan = await planDeploySetup(tenantCli(), root, gh);
    expect(plan.existingClient).toBeUndefined();
    const cli = tenantCli({
      clients: [{ clientId: "client-1", clientName: CLIENT, clientSecrets: [{ hint: "team" }] }],
    });
    await runDeploySetup(cli, await withCurrentClient(cli, plan, gh), { gh, signIn, sleep });
    expect(changes(cli).map((call) => call.split(" --")[0])).toEqual(["oauth-client client-secret create"]);
  });

  it("stops before the sixth secret", async () => {
    const cli = tenantCli({
      clients: [{ clientId: "client-1", clientName: CLIENT, clientSecrets: ["a", "b", "c", "d", "e"].map((hint) => ({ hint })) }],
    });
    const { gh } = fakeGitHub();
    const plan = await planDeploySetup(cli, root, gh);
    await expect(runDeploySetup(cli, plan, { gh, signIn, sleep })).rejects.toThrow("Qlik Cloud allows 5");
    expect(changes(cli)).toEqual([]);
  });

  it("says what was created when GitHub fails, without the secret", async () => {
    const cli = tenantCli();
    const { gh } = fakeGitHub([], "QLIK_OAUTH_CLIENT_SECRET");
    const plan = await planDeploySetup(cli, root, gh);
    const error = await runDeploySetup(cli, plan, { gh, signIn, sleep }).catch((cause: Error) => cause);
    expect(error).toMatchObject({ code: "DEPLOY_SETUP_INCOMPLETE" });
    const { message } = error as Error;
    expect(message).toContain(`created the GitHub client "${CLIENT}"`);
    expect(message).toContain("Try GitHub Again");
    expect(message).toContain("Already created:");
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
    const closed = async () => ({ userId: "bot-1", subject: "qlikbot\\client-1", canOpenApp: async () => false });
    const plan = await planDeploySetup(cli, root, gh);
    const { problems } = await runDeploySetup(cli, plan, { gh, signIn: closed, sleep });
    expect(problems[0]).toContain("to the space Sales dev with Can edit");
    expect(problems[1]).toContain("cannot open Sales");
    expect(Object.keys(saved)).toEqual(["QLIK_OAUTH_CLIENT_SECRET"]);
  });

  it("reports a client that Qlik Cloud answered with in an unknown format, without the output", async () => {
    const cli = new FakeCli(() => ({ stdout: `oops ${SECRET}` }));
    const plan = await planDeploySetup(tenantCli(), root, fakeGitHub().gh);
    const error = await runDeploySetup(cli, plan, { signIn, sleep }).catch((cause: Error) => cause);
    expect((error as Error).message).toContain("did not return a client ID and secret");
    expect((error as Error).message).not.toContain(SECRET);
  });
});

describe("the license of the deploy user", () => {
  const check = (licenses: Tenant["licenses"], fail?: Tenant["fail"]) => {
    const cli = tenantCli({ licenses, fail });
    return findLicenseProblem(cli, "qlikbot\\client-1", CLIENT).then((problem) => {
      // Assigning a license is for a person.
      expect(cli.invocations().every((call) => /^license (assignment ls|settings ls|overview) /.test(call))).toBe(true);
      return problem;
    });
  };
  const own = (type: string, excess = false) => [
    { subject: "someone\\else", type: "professional", excess: false },
    { subject: "qlikbot\\client-1", type, excess },
  ];

  it("accepts a license, or one that Qlik Cloud can assign automatically", async () => {
    expect(await check({ assigned: own("professional"), used: 7 })).toBeUndefined();
    expect(await check({ used: 6 })).toBeUndefined();
    expect(await check({ used: 9, overage: -1 })).toBeUndefined();
  });

  it("says what to do when no license is free", async () => {
    const problem = await check({ used: 7 });
    expect(problem).toContain(`"${CLIENT}" has no Qlik license`);
    expect(problem).toContain("All 7 Professional licenses are in use. Free one or add more");
    expect(await check({ assigned: own("professional", true), used: 8 })).toContain("are in use");
  });

  it("asks for an assignment when it is not automatic", async () => {
    const problem = await check({ used: 6, automatic: false });
    expect(problem).toContain("Give it Professional in Qlik Cloud under Administration");
    expect(problem).not.toContain("are in use");
    expect(await check({ assigned: own("analyzer") })).toContain("only an Analyzer license");
  });

  it("lets the setup finish when the check cannot run", async () => {
    expect(await check({}, { "license overview": "403 Forbidden" })).toMatch(
      /^Could not check whether .* has a Qlik license: 403 Forbidden\./,
    );
    const cli = tenantCli({ fail: { "license assignment": "500 Server Error" } });
    const { gh, saved } = fakeGitHub();
    const plan = await planDeploySetup(cli, root, gh);
    const { problems } = await runDeploySetup(cli, plan, { gh, signIn, sleep });
    expect(problems).toEqual([expect.stringContaining("Could not check")]);
    expect(Object.keys(saved)).toEqual(["QLIK_OAUTH_CLIENT_SECRET"]);
  });
});

describe("signing in as the client", () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("reads the bot user and checks app access with its own token", async () => {
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/oauth/token")) return json(200, { access_token: "token" });
      expect(init?.headers).toMatchObject({ Authorization: "Bearer token" });
      if (String(url).endsWith("/users/me")) return json(200, { id: "bot-1", subject: "qlikbot\\id" });
      return json(String(url).endsWith("/open") ? 200 : 404, {});
    });
    const session = await deployClientSignIn(fetcher)("https://tenant.example", "id", SECRET);
    expect(session).toMatchObject({ userId: "bot-1", subject: "qlikbot\\id" });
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

describe("the pull request with the workflow", () => {
  const repository = { name: "acme/reports", defaultBranch: "main", secretNames: [] };

  /** Answers as GitHub does. `files` holds the workflow by commit. */
  function gitHubApi(options: { files?: Record<string, string>; pulls?: unknown[]; refuse?: string } = {}) {
    const writes: Array<{ call: string; body: Record<string, unknown> }> = [];
    const gh: GitHubCli = async (args, input) => {
      const path = args[1]!.replace("repos/acme/reports/", "");
      const method = args[3] ?? "GET";
      const answer = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: "", exitCode: 0 });
      if (method !== "GET") {
        writes.push({ call: `${method} ${path}`, body: input ? JSON.parse(input) : {} });
      }
      if (`${method} ${path}` === options.refuse) {
        return { stdout: "", stderr: "gh: Not Found (HTTP 404)", exitCode: 1 };
      }
      if (path.startsWith("contents/")) {
        const file = options.files?.[path.split("ref=")[1]!];
        return file === undefined
          ? { stdout: "", stderr: "gh: Not Found (HTTP 404)", exitCode: 1 }
          : answer({ content: Buffer.from(file).toString("base64") });
      }
      if (path === "git/ref/heads/main") return answer({ object: { sha: "base-sha" } });
      if (path.startsWith("git/commits/")) return answer({ tree: { sha: "base-tree" } });
      if (path === "git/trees") return answer({ sha: "new-tree" });
      if (path === "git/commits") return answer({ sha: "abcdef0123" });
      if (path.startsWith("pulls?")) return answer(options.pulls ?? []);
      if (path === "pulls") return answer({ html_url: "https://github.com/acme/reports/pull/1" });
      return answer({});
    };
    return { gh, writes };
  }

  const openPull = {
    html_url: "https://github.com/acme/reports/pull/7",
    head: {
      ref: "hypersmith/deploy-workflow-1111111",
      sha: "pull-sha",
      repo: { full_name: "acme/reports" },
    },
  };

  it("contains only the workflow, on a new branch from the default branch", async () => {
    const { gh, writes } = gitHubApi();
    expect(await openWorkflowPullRequest(repository, "yaml", gh)).toEqual({
      status: "opened",
      url: "https://github.com/acme/reports/pull/1",
    });
    expect(writes.map(({ call }) => call)).toEqual([
      "POST git/trees",
      "POST git/commits",
      "POST git/refs",
      "POST pulls",
    ]);
    expect(writes[0]!.body).toEqual({
      base_tree: "base-tree",
      tree: [{ path: GITHUB_DEPLOY_WORKFLOW_PATH, mode: "100644", type: "blob", content: "yaml" }],
    });
    expect(writes[1]!.body).toMatchObject({ parents: ["base-sha"] });
    expect(writes[3]!.body).toMatchObject({ head: "hypersmith/deploy-workflow-abcdef0", base: "main" });
    expect(writes[3]!.body.body).toContain("Merging this deploys nothing by itself");
  });

  it("does nothing when the default branch has the workflow", async () => {
    const { gh, writes } = gitHubApi({ files: { "base-sha": "yaml" } });
    expect(await openWorkflowPullRequest(repository, "yaml", gh)).toEqual({ status: "current" });
    expect(writes).toEqual([]);
  });

  it("updates its open pull request, and leaves pull requests from forks alone", async () => {
    const updated = gitHubApi({ pulls: [openPull], files: { "pull-sha": "old" } });
    expect(await openWorkflowPullRequest(repository, "yaml", updated.gh)).toEqual({
      status: "updated",
      url: openPull.html_url,
    });
    expect(updated.writes.at(-1)!.call).toBe(
      "PATCH git/refs/heads/hypersmith/deploy-workflow-1111111",
    );
    expect(updated.writes[1]!.body).toMatchObject({ parents: ["pull-sha"] });

    const fork = { ...openPull, head: { ...openPull.head, repo: { full_name: "other/reports" } } };
    const { gh } = gitHubApi({ pulls: [fork] });
    expect((await openWorkflowPullRequest(repository, "yaml", gh)).status).toBe("opened");
  });

  it("leaves no branch behind when GitHub refuses, and names the missing permission", async () => {
    const tree = gitHubApi({ refuse: "POST git/trees" });
    await expect(openWorkflowPullRequest(repository, "yaml", tree.gh)).rejects.toThrow(
      "gh auth refresh -h github.com -s workflow",
    );
    expect(tree.writes).toHaveLength(1);

    const pull = gitHubApi({ refuse: "POST pulls" });
    await expect(openWorkflowPullRequest(repository, "yaml", pull.gh)).rejects.toThrow();
    expect(pull.writes.at(-1)!.call).toBe(
      "DELETE git/refs/heads/hypersmith/deploy-workflow-abcdef0",
    );
  });

  it("includes extraFiles such as hypersmith.verify.json in the same setup PR", async () => {
    const { gh, writes } = gitHubApi();
    const verifyJson = '{\n  "app": "Sales",\n  "measures": []\n}\n';
    expect(
      await openWorkflowPullRequest(repository, "yaml", gh, {
        extraFiles: [{ path: "hypersmith.verify.json", content: verifyJson }],
      }),
    ).toEqual({
      status: "opened",
      url: "https://github.com/acme/reports/pull/1",
    });
    expect(writes[0]!.body).toEqual({
      base_tree: "base-tree",
      tree: [
        { path: GITHUB_DEPLOY_WORKFLOW_PATH, mode: "100644", type: "blob", content: "yaml" },
        { path: "hypersmith.verify.json", mode: "100644", type: "blob", content: verifyJson },
      ],
    });
    expect(writes[3]!.body.body).toContain("hypersmith.verify.json");
    expect(writes[3]!.body.body).toContain("sandbox data verification");
  });
});

describe("the command", () => {
  const withAdmin: AsAdmin = (_title, task) => task("dev");
  const session = (cli: FakeCli) =>
    ({ cli: () => cli, isCliAvailable: async () => true, log: vi.fn(), showError: vi.fn() }) as unknown as Session;

  /** Puts a fake gh first on PATH, because the command starts the real one. */
  async function installGh(secrets: string[] = [], pulls = "exit 1"): Promise<void> {
    const bin = join(root, ".bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "gh"),
      `#!/bin/sh\ncase "$*" in\n*actions/variables\\?*) echo '{"variables":[]}' ;;\n*actions/variables/*) echo '{"value":"client-1 old"}' ;;\n*actions/secrets*) echo '${JSON.stringify({ secrets: secrets.map((name) => ({ name })) })}' ;;\n*contents/*) echo 'HTTP 404' >&2; exit 1 ;;\n*git/ref/*) echo '{"object":{"sha":"base"}}' ;;\n*git/*) echo '{"sha":"abcdef0123","tree":{"sha":"tree"}}' ;;\n*pulls\\?*) echo '[]' ;;\n*pulls*) ${pulls} ;;\n*) echo '{"full_name":"acme/reports","default_branch":"main"}' ;;\nesac\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  }
  beforeEach(() => {
    window.showWarningMessage.mockResolvedValue(undefined);
    window.showInformationMessage.mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  async function allowPush(): Promise<void> {
    const remote = join(root, "..", "remote.git");
    execFileSync("git", ["init", "--bare", "-q", remote]);
    execFileSync("git", ["config", "user.name", "acme"], { cwd: root });
    execFileSync("git", ["config", "user.email", "acme@example.com"], { cwd: root });
    execFileSync("git", ["remote", "set-url", "--push", "origin", remote], { cwd: root });
  }

  it.skipIf(process.platform === "win32")("names the tenant and repository, and creates nothing when cancelled", async () => {
    await installGh();
    await addApps({});
    const cli = tenantCli();
    await setUpGitHubDeploy(session(cli), root, "1.2.3", async () => true, withAdmin);
    const [message, { modal, detail }] = window.showWarningMessage.mock.calls[0] as [
      string,
      { modal: boolean; detail: string },
    ];
    expect(message).toBe("Let GitHub deploy this repository to the tenant?");
    expect(modal).toBe(true);
    expect(detail).toBe(
      "Hypersmith will create the GitHub access this repository needs and put the deploy workflow on main. If main cannot be updated, it opens a pull request.",
    );
    expect(detail).not.toMatch(/HTTP|OAuth client type/);
    expect(changes(cli)).toEqual([]);
    await expect(access(join(root, GITHUB_DEPLOY_WORKFLOW_PATH))).rejects.toThrow();
  });

  const connected = {
    clients: [{ clientId: "client-1", clientName: CLIENT, clientSecrets: [{ hint: "old" }] }],
  };
  const secretNames = ["QLIK_TENANT_URL", "QLIK_OAUTH_CLIENT_ID", "QLIK_OAUTH_CLIENT_SECRET"];

  it.skipIf(process.platform === "win32")("commits and pushes the workflow without opening the secrets page", async () => {
    await installGh(secretNames);
    await allowPush();
    await addApps({});
    window.showWarningMessage.mockResolvedValueOnce("Update Workflow Only");
    window.showInformationMessage.mockResolvedValueOnce(undefined);
    const cli = tenantCli(connected);
    await setUpGitHubDeploy(session(cli), root, "1.2.3", async () => true, withAdmin);
    const detail = (window.showWarningMessage.mock.calls[0] as [string, { detail: string }])[1].detail;
    expect(detail).toContain("put the deploy workflow on main");
    expect(window.showInformationMessage).toHaveBeenCalledWith("Workflow pushed to main.", "Open in GitHub");
    expect(changes(cli)).toEqual([]);
    await access(join(root, GITHUB_DEPLOY_WORKFLOW_PATH));
    expect(execFileSync("git", ["ls-tree", "-r", "--name-only", "main"], { cwd: join(root, "..", "remote.git"), encoding: "utf8" })).toContain(
      GITHUB_DEPLOY_WORKFLOW_PATH,
    );
    const { env } = await import("vscode");
    expect(vi.mocked(env.openExternal).mock.calls.map(([uri]) => String(uri)).join("\n")).not.toContain("settings/secrets");
  });

  it.skipIf(process.platform === "win32")("offers Fix GitHub Permission when the push is refused for the workflow scope", async () => {
    await installGh(secretNames);
    await allowPush();
    await writeFile(
      join(root, "..", "remote.git", "hooks", "pre-receive"),
      "#!/bin/sh\necho \"refusing to allow an OAuth App to create or update workflow without \\`workflow\\` scope\" >&2\nexit 1\n",
      { mode: 0o755 },
    );
    await addApps({});
    window.showWarningMessage.mockResolvedValueOnce("Update Workflow Only").mockResolvedValueOnce(undefined);
    await setUpGitHubDeploy(session(tenantCli(connected)), root, "1.2.3", async () => true, withAdmin);
    const refusal = window.showWarningMessage.mock.calls.find(([message]) =>
      String(message).includes("GitHub needs permission to update the deploy workflow"),
    );
    expect(refusal?.[0]).toBe(
      "GitHub needs permission to update the deploy workflow. Allow it in the browser, then Hypersmith can push the file.",
    );
    expect(refusal).toContain("Fix GitHub Permission");
    expect(JSON.stringify(window.showWarningMessage.mock.calls)).not.toContain("refusing to allow");
  });

  it("does nothing in the wrong tenant", async () => {
    const cli = tenantCli();
    await setUpGitHubDeploy(session(cli), root, "1.2.3", async () => false, withAdmin);
    expect(cli.calls).toEqual([]);
    expect(window.showWarningMessage).not.toHaveBeenCalled();
  });

  it("falls back to the manual steps", async () => {
    execFileSync("git", ["remote", "remove", "origin"], { cwd: root });
    window.showWarningMessage.mockResolvedValueOnce("Set Up by Hand");
    window.showQuickPick.mockResolvedValueOnce({ authMode: "api-key" });
    await setUpGitHubDeploy(session(tenantCli()), root, "1.2.3", async () => true, withAdmin);
    await access(join(root, GITHUB_DEPLOY_WORKFLOW_PATH));
    expect(window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining("Configure GitHub secrets: QLIK_TENANT_URL, QLIK_API_KEY"),
    );
  });
});
