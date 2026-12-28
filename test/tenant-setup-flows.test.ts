import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import type { QlikContext } from "../src/core/types";
import { contextTable, FakeCli } from "./helpers/fakeCli";

const mocks = vi.hoisted(() => {
  const registered = new Map<string, (...args: unknown[]) => unknown>();
  const quickPickQueue: unknown[] = [];
  const inputBoxQueue: Array<string | undefined> = [];
  const warningQueue: Array<string | undefined> = [];
  const infoQueue: Array<string | undefined> = [];
  const errorQueue: Array<string | undefined> = [];
  const createInputBoxValues: Array<string | undefined> = [];
  const clipboardWrites: string[] = [];
  const openedExternals: string[] = [];
  const executedCommands: Array<{ id: string; args: unknown[] }> = [];
  const openedDocs: string[] = [];
  const workspaceFolders: Array<{ name: string; uri: { fsPath: string } }> = [];

  const next = <T>(queue: T[]): T | undefined => queue.shift();

  return {
    registered,
    quickPickQueue,
    inputBoxQueue,
    warningQueue,
    infoQueue,
    errorQueue,
    createInputBoxValues,
    clipboardWrites,
    openedExternals,
    executedCommands,
    openedDocs,
    workspaceFolders,
    next,
    planTeamLogin: vi.fn(),
    runTeamLogin: vi.fn(),
    planDeploySetup: vi.fn(),
    runDeploySetup: vi.fn(),
    withCurrentClient: vi.fn(),
    readGitHubRepository: vi.fn(),
    openWorkflowPullRequest: vi.fn(),
    findAdminContexts: vi.fn(),
    showQuickPick: vi.fn(async (items: unknown) => {
      const resolved = await items;
      const choice = next(quickPickQueue);
      if (typeof choice === "function") {
        return (choice as (list: unknown[]) => unknown)(resolved as unknown[]);
      }
      if (typeof choice === "number" && Array.isArray(resolved)) {
        return resolved[choice];
      }
      if (typeof choice === "string" && Array.isArray(resolved)) {
        return resolved.find((entry: { label?: string }) => entry.label === choice);
      }
      return choice;
    }),
    showInputBox: vi.fn(async (options?: { validateInput?: (value: string) => string | undefined }) => {
      const value = next(inputBoxQueue);
      if (value !== undefined && options?.validateInput) {
        const problem = options.validateInput(value);
        if (problem) {
          throw new Error(`Input validation rejected "${value}": ${problem}`);
        }
      }
      return value;
    }),
    showWarningMessage: vi.fn(async () => next(warningQueue)),
    showInformationMessage: vi.fn(async () => next(infoQueue)),
    showErrorMessage: vi.fn(async () => next(errorQueue)),
    createInputBox: vi.fn(() => {
      let acceptHandler: (() => void) | undefined;
      let hideHandler: (() => void) | undefined;
      const box = {
        title: "",
        prompt: "",
        password: false,
        ignoreFocusOut: false,
        buttons: [] as unknown[],
        value: "",
        validationMessage: undefined as string | undefined,
        onDidTriggerButton: vi.fn(),
        onDidChangeValue: vi.fn(),
        onDidAccept: vi.fn((cb: () => void) => {
          acceptHandler = cb;
        }),
        onDidHide: vi.fn((cb: () => void) => {
          hideHandler = cb;
        }),
        show: vi.fn(() => {
          const val = next(createInputBoxValues);
          if (val === undefined) {
            hideHandler?.();
          } else {
            box.value = val;
            acceptHandler?.();
          }
        }),
        hide: vi.fn(() => hideHandler?.()),
        dispose: vi.fn(),
      };
      return box;
    }),
    withProgress: vi.fn(async (_opts: unknown, task: (progress: { report: (v: unknown) => void }) => Promise<unknown>) =>
      task({ report: () => undefined }),
    ),
  };
});

vi.mock("vscode", () => ({
  ProgressLocation: { Notification: 15 },
  ThemeIcon: class {
    constructor(readonly id: string) {}
  },
  Uri: {
    parse: (value: string) => ({ toString: () => value, fsPath: value }),
    file: (fsPath: string) => ({ fsPath }),
    joinPath: (base: { fsPath: string }, ...parts: string[]) => ({ fsPath: join(base.fsPath, ...parts) }),
  },
  Range: class {},
  ConfigurationTarget: { Global: 1 },
  env: {
    clipboard: {
      writeText: vi.fn(async (text: string) => {
        mocks.clipboardWrites.push(text);
      }),
    },
    openExternal: vi.fn(async (uri: { toString: () => string }) => {
      mocks.openedExternals.push(uri.toString());
      return true;
    }),
  },
  commands: {
    registerCommand: vi.fn((id: string, handler: (...args: unknown[]) => unknown) => {
      mocks.registered.set(id, handler);
      return { dispose: () => undefined };
    }),
    executeCommand: vi.fn(async (id: string, ...args: unknown[]) => {
      mocks.executedCommands.push({ id, args });
      const handler = mocks.registered.get(id);
      if (handler) {
        return handler(...args);
      }
      return undefined;
    }),
  },
  window: {
    showQuickPick: mocks.showQuickPick,
    showInputBox: mocks.showInputBox,
    showWarningMessage: mocks.showWarningMessage,
    showInformationMessage: mocks.showInformationMessage,
    showErrorMessage: mocks.showErrorMessage,
    createInputBox: mocks.createInputBox,
    withProgress: mocks.withProgress,
    showTextDocument: vi.fn(async (doc: { fsPath: string }) => {
      mocks.openedDocs.push(doc.fsPath);
    }),
  },
  workspace: {
    get workspaceFolders() {
      return mocks.workspaceFolders;
    },
    getConfiguration: () => ({ get: () => undefined, update: async () => undefined }),
    openTextDocument: vi.fn(async (path: string) => ({ fsPath: path })),
    textDocuments: [],
  },
}));

vi.mock("../src/core/context/teamLogin", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    planTeamLogin: mocks.planTeamLogin,
    runTeamLogin: mocks.runTeamLogin,
  };
});

vi.mock("../src/core/gitops/deploySetup", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    planDeploySetup: mocks.planDeploySetup,
    runDeploySetup: mocks.runDeploySetup,
    withCurrentClient: mocks.withCurrentClient,
  };
});

vi.mock("../src/core/gitops/github", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    readGitHubRepository: mocks.readGitHubRepository,
  };
});

vi.mock("../src/core/gitops/workflowPullRequest", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    openWorkflowPullRequest: mocks.openWorkflowPullRequest,
  };
});

vi.mock("../src/core/context/adminContext", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    findAdminContexts: mocks.findAdminContexts,
  };
});

import { NotTenantAdminError, SHARED_CLIENT_NAME } from "../src/core/cloud/oauthClient";
import { NO_APPS_WARNING, type DeploySetupPlan } from "../src/core/gitops/deploySetup";
import { GitHubAccessError } from "../src/core/gitops/github";
import type { TeamLoginPlan } from "../src/core/context/teamLogin";
import { asAdmin } from "../src/extension/adminContext";
import { registerCommands } from "../src/extension/commands";
import {
  deployWarnings,
  describeClient,
  gitHubSteps,
  publishWorkflow,
  secretsPage,
  setUpGitHubDeploy,
  VIEW_PULL_REQUEST,
} from "../src/extension/deploySetup";
import { freeContextName, pickTenantToSetUp, promptConnectTenant } from "../src/extension/prompts";
import type { Session } from "../src/extension/session";
import { COPY_LOGIN } from "../src/extension/teamLogin";
import { offerTenantSetup } from "../src/extension/tenantSetup";

const TENANT_URL = "https://acme.eu.qlikcloud.com";
const TENANT_HOST = "acme.eu.qlikcloud.com";
const temps: string[] = [];

function createSession(options: {
  cli?: FakeCli;
  contexts?: QlikContext[];
  cliAvailable?: boolean;
} = {}): { session: Session; logs: string[]; errors: unknown[]; setContexts: (next: QlikContext[]) => void } {
  let contexts = options.contexts ?? [];
  const logs: string[] = [];
  const errors: unknown[] = [];
  const cli = options.cli ?? new FakeCli(() => ({ stdout: "[]" }));
  const session = {
    cli: () => cli,
    contexts: () => contexts,
    tenant: () => contexts.find((entry) => entry.current),
    isCliAvailable: async () => options.cliAvailable ?? true,
    loadContexts: async () => undefined,
    log: (message: string) => logs.push(message),
    showError: (error: unknown) => errors.push(error),
  } as unknown as Session;
  return {
    session,
    logs,
    errors,
    setContexts: (next) => {
      contexts = next;
    },
  };
}

function sampleTeamPlan(overrides: Partial<TeamLoginPlan> = {}): TeamLoginPlan {
  return {
    contextName: "acme",
    tenantUrl: TENANT_URL,
    tenantHost: TENANT_HOST,
    spaces: [{ id: "s1", name: "Sales", roles: ["producer", "codeveloper"] }],
    ...overrides,
  };
}

function sampleDeployPlan(overrides: Partial<DeploySetupPlan> = {}): DeploySetupPlan {
  return {
    contextName: "acme",
    tenantUrl: TENANT_URL,
    tenantHost: TENANT_HOST,
    repository: { name: "acme/qlik-apps", defaultBranch: "main", secretNames: [] },
    clientName: SHARED_CLIENT_NAME,
    replacedSecrets: [],
    spaces: [{ id: "s1", name: "Sales", roles: ["producer"] }],
    apps: [{ id: "app-1", name: "Sales" }],
    warnings: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.registered.clear();
  mocks.quickPickQueue.length = 0;
  mocks.inputBoxQueue.length = 0;
  mocks.warningQueue.length = 0;
  mocks.infoQueue.length = 0;
  mocks.errorQueue.length = 0;
  mocks.createInputBoxValues.length = 0;
  mocks.clipboardWrites.length = 0;
  mocks.openedExternals.length = 0;
  mocks.executedCommands.length = 0;
  mocks.openedDocs.length = 0;
  mocks.workspaceFolders.length = 0;
});

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("connect and create prompts", () => {
  it("picks the first unused context name derived from the tenant URL", () => {
    expect(freeContextName(TENANT_URL, [])).toBe("acme");
    expect(freeContextName(TENANT_URL, [{ name: "acme", current: true }])).toBe("acme-2");
    expect(
      freeContextName(TENANT_URL, [
        { name: "acme", current: true },
        { name: "acme-2", current: false },
      ]),
    ).toBe("acme-3");
  });

  it("lets the user choose between the connected tenant and another tenant", async () => {
    mocks.quickPickQueue.push(0, 1, undefined);
    const active: QlikContext = { name: "acme", current: true, server: TENANT_URL };
    expect(await pickTenantToSetUp("Create Both", active)).toBe("connected");
    expect(await pickTenantToSetUp("Create Both", active)).toBe("another");
    expect(await pickTenantToSetUp("Create Both", active)).toBeUndefined();
  });

  it("parses a pasted team login and replaces an existing team context for the same tenant", async () => {
    mocks.quickPickQueue.push(0); // Team Login
    mocks.inputBoxQueue.push(`${TENANT_URL} client-1 secret-1`);
    const existing: QlikContext[] = [{ name: "acme-team", current: true, server: TENANT_URL }];
    const result = await promptConnectTenant(existing, "Create Context", false, async () => true);
    expect(result).toEqual({
      name: "acme-team",
      replace: true,
      tenantUrl: TENANT_URL,
      authMethod: "oauth",
      clientId: "client-1",
      clientSecret: "secret-1",
    });
  });

  it("skips the auth method picker when adminOnly is true and respects acceptTenant rejection", async () => {
    mocks.inputBoxQueue.push("acme.eu.qlikcloud.com/");
    const declined = await promptConnectTenant([], "Create Both", true, async () => false);
    expect(declined).toBeUndefined();
    expect(mocks.showQuickPick).not.toHaveBeenCalled();
    expect(mocks.createInputBox).not.toHaveBeenCalled();
  });

  it("asks for a custom context name only when the default name is taken", async () => {
    mocks.inputBoxQueue.push("acme.eu.qlikcloud.com", "acme-admin");
    mocks.createInputBoxValues.push("my-api-key");
    const result = await promptConnectTenant(
      [{ name: "acme", current: true, server: TENANT_URL }],
      "Create Both",
      true,
      async () => true,
    );
    expect(result).toEqual({
      name: "acme-admin",
      tenantUrl: TENANT_URL,
      authMethod: "api-key",
      apiKey: "my-api-key",
    });
  });

  it("guides users without credentials into the API key path", async () => {
    mocks.quickPickQueue.push(3); // I Have None of These
    mocks.infoQueue.push("Use an API Key");
    mocks.inputBoxQueue.push(TENANT_URL);
    mocks.createInputBoxValues.push("fresh-key");
    const result = await promptConnectTenant([], "Create Context", false, async () => true);
    expect(result).toEqual({
      name: "acme",
      tenantUrl: TENANT_URL,
      authMethod: "api-key",
      apiKey: "fresh-key",
    });
  });
});

describe("asAdmin flow", () => {
  it("runs directly with the active context when it is already a tenant admin", async () => {
    const { session } = createSession();
    mocks.findAdminContexts.mockResolvedValue({
      active: "acme",
      host: TENANT_HOST,
      admins: ["acme"],
      isClient: false,
    });
    const used: string[] = [];
    await asAdmin(session, async () => undefined)("Create Team Login", async (ctx) => {
      used.push(ctx);
    });
    expect(used).toEqual(["acme"]);
    expect(mocks.showQuickPick).not.toHaveBeenCalled();
  });

  it("lets a team-login user pick an existing admin context without asking for a new key", async () => {
    const { session } = createSession();
    mocks.findAdminContexts.mockResolvedValue({
      active: "acme-team",
      host: TENANT_HOST,
      admins: ["acme-admin"],
      isClient: true,
    });
    mocks.quickPickQueue.push(0); // Use acme-admin
    const used: string[] = [];
    await asAdmin(session, async () => undefined)("Create Team Login", async (ctx) => {
      used.push(ctx);
    });
    expect(used).toEqual(["acme-admin"]);
  });

  it("connects with a temporary API key and restores the previous active context afterward", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "user" && args[1] === "me") {
        return { stdout: JSON.stringify({ id: "u1", name: "Admin", subject: "dir\\admin" }) };
      }
      return { stdout: "ok" };
    });
    const { session, setContexts } = createSession({
      cli,
      contexts: [{ name: "acme-team", current: true, server: TENANT_URL }],
    });
    mocks.findAdminContexts.mockResolvedValue({
      active: "acme-team",
      host: TENANT_HOST,
      admins: [],
      isClient: true,
    });
    mocks.quickPickQueue.push(0); // Use an API Key
    mocks.createInputBoxValues.push("temp-admin-key");

    const ranWith: string[] = [];
    const refreshAll = vi.fn(async () => undefined);
    await asAdmin(session, refreshAll)("Create Team Login", async (ctx) => {
      ranWith.push(ctx);
      setContexts([
        { name: "acme-team", current: false, server: TENANT_URL },
        { name: ctx, current: true, server: TENANT_URL },
      ]);
    });

    expect(ranWith).toEqual(["acme"]);
    expect(cli.invocations()).toContain("context use acme-team");
    expect(refreshAll).toHaveBeenCalledTimes(1);
  });
});

describe("offerTenantSetup (Create Context / Create Both)", () => {
  it("silently returns false for non-admins in Create Context, but shows a modal error in Create Both", async () => {
    const { session } = createSession();
    mocks.planTeamLogin.mockRejectedValue(new NotTenantAdminError(TENANT_HOST));

    expect(await offerTenantSetup(session, async () => undefined, "0.18.0", "not-offered")).toBe(false);
    expect(mocks.showErrorMessage).not.toHaveBeenCalled();

    expect(await offerTenantSetup(session, async () => undefined, "0.18.0", "included")).toBe(false);
    expect(mocks.showErrorMessage).toHaveBeenCalledWith(
      "The setup stopped.",
      expect.objectContaining({ modal: true }),
    );
  });

  it("runs team login and GitHub setup together, then supports copying the login and opening the PR", async () => {
    const root = await mkdtemp(join(tmpdir(), "qlik-forge-setup-flow-"));
    temps.push(root);
    mocks.workspaceFolders.push({ name: "apps", uri: { fsPath: root } });

    const { session } = createSession();
    const teamPlan = sampleTeamPlan();
    const deployPlan = sampleDeployPlan({ warnings: [NO_APPS_WARNING] });
    mocks.planTeamLogin.mockResolvedValue(teamPlan);
    mocks.planDeploySetup.mockResolvedValue(deployPlan);
    mocks.withCurrentClient.mockResolvedValue(deployPlan);
    mocks.runTeamLogin.mockResolvedValue({
      login: `${TENANT_URL} client-1 secret-1`,
      contextName: "acme-team",
      problems: [],
    });
    mocks.runDeploySetup.mockResolvedValue({ clientId: "client-1", problems: [] });
    mocks.openWorkflowPullRequest.mockResolvedValue({
      status: "opened",
      url: "https://github.com/acme/qlik-apps/pull/1",
    });

    mocks.quickPickQueue.push(
      (items: unknown[]) => items, // pickSpaces selects Sales
    );
    mocks.warningQueue.push("Set Up"); // confirm dialog
    mocks.infoQueue.push(COPY_LOGIN, VIEW_PULL_REQUEST, undefined); // result dialog buttons

    const refreshAll = vi.fn(async () => undefined);
    const done = await offerTenantSetup(session, refreshAll, "0.18.0", "included");

    expect(done).toBe(true);
    expect(mocks.runTeamLogin).toHaveBeenCalledTimes(1);
    expect(mocks.runDeploySetup).toHaveBeenCalledTimes(1);
    expect(mocks.clipboardWrites).toEqual([`${TENANT_URL} client-1 secret-1`]);
    expect(mocks.openedExternals).toEqual(["https://github.com/acme/qlik-apps/pull/1"]);
    expect(refreshAll).toHaveBeenCalledTimes(1);
  });

  it("stops before GitHub setup when team login creation fails in Create Both", async () => {
    const root = await mkdtemp(join(tmpdir(), "qlik-forge-setup-fail-"));
    temps.push(root);
    mocks.workspaceFolders.push({ name: "apps", uri: { fsPath: root } });

    const { session } = createSession();
    mocks.planTeamLogin.mockResolvedValue(sampleTeamPlan());
    mocks.planDeploySetup.mockResolvedValue(sampleDeployPlan());
    mocks.runTeamLogin.mockRejectedValue(new Error("OAuth client limit reached"));
    mocks.quickPickQueue.push((items: unknown[]) => items);
    mocks.warningQueue.push("Set Up");

    await offerTenantSetup(session, async () => undefined, "0.18.0", "included");

    expect(mocks.runDeploySetup).not.toHaveBeenCalled();
    expect(mocks.showErrorMessage).toHaveBeenCalledWith(
      "The setup stopped.",
      expect.objectContaining({
        modal: true,
        detail: expect.stringContaining("GitHub integration: not started"),
      }),
    );
  });

  it("offers to retry GitHub setup when GitHub fails after team login succeeded", async () => {
    const root = await mkdtemp(join(tmpdir(), "qlik-forge-setup-retry-"));
    temps.push(root);
    mocks.workspaceFolders.push({ name: "apps", uri: { fsPath: root } });

    const { session } = createSession();
    const deployPlan = sampleDeployPlan();
    mocks.planTeamLogin.mockResolvedValue(sampleTeamPlan());
    mocks.planDeploySetup.mockResolvedValue(deployPlan);
    mocks.withCurrentClient.mockResolvedValue(deployPlan);
    mocks.runTeamLogin.mockResolvedValue({
      login: `${TENANT_URL} client-1 secret-1`,
      contextName: "acme-team",
      problems: [],
    });
    mocks.runDeploySetup
      .mockRejectedValueOnce(new Error("transient GitHub error"))
      .mockResolvedValueOnce({ clientId: "client-1", problems: [] });
    mocks.openWorkflowPullRequest.mockResolvedValue({
      status: "opened",
      url: "https://github.com/acme/qlik-apps/pull/2",
    });

    mocks.quickPickQueue.push((items: unknown[]) => items);
    mocks.warningQueue.push("Set Up", "Try GitHub Again");
    mocks.infoQueue.push(undefined);

    await offerTenantSetup(session, async () => undefined, "0.18.0", "included");

    expect(mocks.runDeploySetup).toHaveBeenCalledTimes(2);
  });
});

describe("deploySetup helpers and fallback behavior", () => {
  it("formats client descriptions, GitHub steps, default-branch warnings, and secrets URL", () => {
    const plan = sampleDeployPlan({
      repository: {
        name: "acme/qlik-apps",
        defaultBranch: "develop",
        secretNames: ["QLIK_TENANT_URL"],
      },
    });
    expect(describeClient(plan)).toContain(`Create the trusted OAuth client "${SHARED_CLIENT_NAME}"`);
    expect(describeClient({ ...plan, existingClient: { id: "c1", name: SHARED_CLIENT_NAME, secretHints: ["h1"] }, replacedSecrets: ["h1"] }))
      .toContain("GitHub's old secret stops working");
    expect(gitHubSteps(plan, SHARED_CLIENT_NAME)[0]).toContain("This replaces QLIK_TENANT_URL.");
    expect(deployWarnings(plan).join("\n")).toContain("the default branch is develop");
    expect(secretsPage(plan)).toBe("https://github.com/acme/qlik-apps/settings/secrets/actions");
  });

  it("writes the workflow file locally when opening a pull request fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "qlik-forge-wf-fallback-"));
    temps.push(root);
    mocks.openWorkflowPullRequest.mockRejectedValue(new Error("HTTP 403 workflow scope missing"));

    const result = await publishWorkflow(sampleDeployPlan(), root, "0.18.0");

    expect(result.url).toBeUndefined();
    expect(result.problems).toEqual(["HTTP 403 workflow scope missing"]);
    expect(result.text).toContain("Wrote .github/workflows/qlik-deploy.yml to this folder");
    expect(await readFile(join(root, ".github/workflows/qlik-deploy.yml"), "utf8")).toContain("name: Qlik Deploy");
  });

  it("offers manual setup when qlik-cli is unavailable", async () => {
    const root = await mkdtemp(join(tmpdir(), "qlik-forge-manual-"));
    temps.push(root);
    const { session } = createSession({ cliAvailable: false });
    mocks.warningQueue.push(undefined); // cancel manual setup

    await setUpGitHubDeploy(session, root, "0.18.0", async () => true, vi.fn());

    expect(mocks.showWarningMessage).toHaveBeenCalledWith(
      "Qlik Forge cannot set this up automatically.",
      expect.objectContaining({
        modal: true,
        detail: expect.stringContaining("qlik-cli is not installed."),
      }),
      "Set Up by Hand",
    );
  });
});

describe("command entry points for Create Context, Create Both, and Create GitHub Integration", () => {
  function register(session: Session) {
    const context = {
      extension: { packageJSON: { version: "0.18.0" } },
      subscriptions: [] as Array<{ dispose(): void }>,
    } as unknown as vscode.ExtensionContext;
    const refreshAll = vi.fn(async () => undefined);
    registerCommands(context, { session, refreshAll });
    return { refreshAll };
  }

  it("checks GitHub first in Create Both and stops without touching Qlik Cloud when cancelled", async () => {
    const root = await mkdtemp(join(tmpdir(), "qlik-forge-cmd-both-"));
    temps.push(root);
    mocks.workspaceFolders.push({ name: "apps", uri: { fsPath: root } });
    mocks.readGitHubRepository.mockRejectedValue(new GitHubAccessError("signed-out", "The GitHub CLI is not signed in."));
    mocks.warningQueue.push(undefined); // user cancels GitHub fix dialog

    const { session } = createSession();
    register(session);
    await mocks.registered.get("qlikForge.createContextAndGitHub")!();

    expect(mocks.readGitHubRepository).toHaveBeenCalledWith(root);
    expect(mocks.showInputBox).not.toHaveBeenCalled();
    expect(mocks.planTeamLogin).not.toHaveBeenCalled();
  });

  it("offers Create Context when Create Team Login is run with no connected contexts", async () => {
    const { session } = createSession({ contexts: [] });
    register(session);
    mocks.infoQueue.push(undefined); // cancel

    await mocks.registered.get("qlikForge.createTeamLogin")!();

    expect(mocks.showInformationMessage).toHaveBeenCalledWith(
      "The team login needs a context first.",
      expect.objectContaining({ modal: true }),
      "Create Context",
    );
  });

  it("warns after connecting an OAuth client that cannot see any spaces", async () => {
    const cli = new FakeCli((args) => {
      if (args[0] === "context" && args[1] === "ls") {
        return { stdout: contextTable([{ name: "acme", current: true, server: TENANT_URL }]) };
      }
      if (args[0] === "user" && args[1] === "me") {
        return { stdout: JSON.stringify({ id: "bot-1", name: "Bot", subject: "qlikbot\\c1" }) };
      }
      if (args[0] === "space" && args[1] === "ls") {
        return { stdout: "[]" };
      }
      return { stdout: "ok" };
    });
    const { session } = createSession({ cli, contexts: [] });
    register(session);
    mocks.quickPickQueue.push(0); // Team Login
    mocks.inputBoxQueue.push(`${TENANT_URL} c1 secret-1`);

    await mocks.registered.get("qlikForge.connectTenant")!();

    expect(mocks.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("cannot see any spaces"),
      expect.objectContaining({ modal: true }),
    );
  });
});
