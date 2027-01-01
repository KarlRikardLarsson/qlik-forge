import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import type { QlikContext } from "../src/core/types";
import { qlikApiKeyJwt } from "./fixtures/qlikApiKey.cjs";
import { contextTable, FakeCli } from "./helpers/fakeCli";

const mocks = vi.hoisted(() => {
  const registered = new Map<string, (...args: unknown[]) => unknown>();
  const quickPickQueue: unknown[] = [];
  const inputBoxQueue: Array<string | undefined> = [];
  const warningQueue: Array<string | undefined> = [];
  const infoQueue: Array<string | undefined> = [];
  const errorQueue: Array<string | undefined> = [];
  const createInputBoxValues: Array<string | undefined> = [];
  const createInputBoxActions: Array<"accept" | "advanced" | undefined> = [];
  const createQuickPickItems: Array<Array<{ label: string; name?: string; asYourself?: boolean }>> = [];
  const createQuickPickSelections: Array<number | undefined> = [];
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
    createInputBoxActions,
    createQuickPickItems,
    createQuickPickSelections,
    openedExternals,
    executedCommands,
    openedDocs,
    workspaceFolders,
    next,
    planDeploySetup: vi.fn(),
    runDeploySetup: vi.fn(),
    withCurrentClient: vi.fn(),
    readGitHubRepository: vi.fn(),
    openWorkflowPullRequest: vi.fn(),
    deliverDeployWorkflow: vi.fn(),
    findAdminContexts: vi.fn(),
    findPersonalContexts: vi.fn(),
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
    createQuickPick: vi.fn(() => {
      let acceptHandler: (() => void) | undefined;
      let hideHandler: (() => void) | undefined;
      const picker = {
        title: "",
        placeholder: "",
        matchOnDetail: false,
        items: [] as Array<{ label: string; name?: string; asYourself?: boolean }>,
        selectedItems: [] as Array<{ label: string; name?: string; asYourself?: boolean }>,
        onDidAccept: vi.fn((cb: () => void) => {
          acceptHandler = cb;
        }),
        onDidTriggerItemButton: vi.fn(),
        onDidHide: vi.fn((cb: () => void) => {
          hideHandler = cb;
        }),
        show: vi.fn(() => {
          createQuickPickItems.push([...picker.items]);
          const index = next(createQuickPickSelections);
          if (index === undefined) {
            hideHandler?.();
          } else {
            picker.selectedItems = [picker.items[index]!];
            acceptHandler?.();
          }
        }),
        hide: vi.fn(() => hideHandler?.()),
        dispose: vi.fn(),
      };
      return picker;
    }),
    createInputBox: vi.fn(() => {
      let acceptHandler: (() => void) | undefined;
      let hideHandler: (() => void) | undefined;
      let buttonHandler: ((button: unknown) => void) | undefined;
      const box = {
        title: "",
        prompt: "",
        password: false,
        ignoreFocusOut: false,
        buttons: [] as unknown[],
        value: "",
        validationMessage: undefined as string | undefined,
        onDidTriggerButton: vi.fn((cb: (button: unknown) => void) => {
          buttonHandler = cb;
        }),
        onDidChangeValue: vi.fn(),
        onDidAccept: vi.fn((cb: () => void) => {
          acceptHandler = cb;
        }),
        onDidHide: vi.fn((cb: () => void) => {
          hideHandler = cb;
        }),
        show: vi.fn(() => {
          const action = next(createInputBoxActions) ?? "accept";
          const val = next(createInputBoxValues);
          if (val === undefined && action !== "advanced") {
            hideHandler?.();
          } else {
            if (val !== undefined) {
              box.value = val;
            }
            if (action === "advanced") {
              buttonHandler?.(box.buttons[0]);
            } else {
              acceptHandler?.();
            }
          }
        }),
        hide: vi.fn(() => hideHandler?.()),
        dispose: vi.fn(),
      };
      return box;
    }),
    withProgress: vi.fn(async (_opts: unknown, task: (progress: { report: (v: unknown) => void }, token: { isCancellationRequested: boolean }) => Promise<unknown>) =>
      task({ report: () => undefined }, { isCancellationRequested: false }),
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
      readText: vi.fn(async () => ""),
      writeText: vi.fn(async () => undefined),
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
    createQuickPick: mocks.createQuickPick,
    createInputBox: mocks.createInputBox,
    onDidChangeWindowState: vi.fn(() => ({ dispose: () => undefined })),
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

vi.mock("../src/core/gitops/commitWorkflow", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    deliverDeployWorkflow: mocks.deliverDeployWorkflow,
  };
});

vi.mock("../src/core/context/adminContext", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    findAdminContexts: mocks.findAdminContexts,
    findPersonalContexts: mocks.findPersonalContexts,
  };
});

import { NotTenantAdminError, SHARED_CLIENT_NAME } from "../src/core/cloud/oauthClient";
import type { DeploySetupPlan } from "../src/core/gitops/deploySetup";
import { GitHubAccessError } from "../src/core/gitops/github";
import { asAdmin, connectAsYourself } from "../src/extension/adminContext";
import { registerCommands } from "../src/extension/commands";
import { connectRepository, setUpGitHubDeploy } from "../src/extension/deploySetup";
import { freeContextName, pickTenant, pickTenantToSetUp, promptConnectTenant } from "../src/extension/prompts";
import type { Session } from "../src/extension/session";

const TENANT_URL = "https://acme.eu.qlikcloud.com";
const TENANT_HOST = "acme.eu.qlikcloud.com";
const API_KEY = qlikApiKeyJwt();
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
    folderBinding: () => undefined,
    needsFolderConnect: () => false,
    bindFolder: async () => undefined,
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

function sampleDeployPlan(overrides: Partial<DeploySetupPlan> = {}): DeploySetupPlan {
  const space = { id: "s1", name: "Sales", roles: ["producer"] };
  return {
    contextName: "acme",
    tenantUrl: TENANT_URL,
    tenantHost: TENANT_HOST,
    repository: { name: "acme/qlik-apps", defaultBranch: "main", secretNames: [] },
    clientName: SHARED_CLIENT_NAME,
    replacedSecrets: [],
    spaces: [space],
    choices: [space],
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
  mocks.createInputBoxActions.length = 0;
  mocks.createQuickPickItems.length = 0;
  mocks.createQuickPickSelections.length = 0;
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

  it("connects with a personal API key by default, and Client ID and Secret from Advanced", async () => {
    mocks.createInputBoxValues.push(TENANT_URL, API_KEY);
    const apiKeyResult = await promptConnectTenant([], "Create Context", false, async () => true);
    expect(apiKeyResult).toEqual({
      name: "acme",
      tenantUrl: TENANT_URL,
      authMethod: "api-key",
      apiKey: API_KEY,
    });
    expect(mocks.showQuickPick).not.toHaveBeenCalled();

    mocks.createInputBoxActions.push("advanced");
    mocks.createInputBoxValues.push(TENANT_URL);
    mocks.inputBoxQueue.push("client-1", "secret-1");
    const oauthResult = await promptConnectTenant([], "Create Context", false, async () => true);
    expect(oauthResult).toEqual({
      name: "acme",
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
    mocks.createInputBoxValues.push(API_KEY);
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
      apiKey: API_KEY,
    });
  });

  it("offers Connect as Yourself in the tenant picker when a legacy -team context is active", async () => {
    mocks.createQuickPickSelections.push(1); // Connect as Yourself...
    const choice = await pickTenant([{ name: "acme-team", current: true, server: TENANT_URL }]);
    expect(choice).toEqual({ action: "as-yourself" });
    expect(mocks.createQuickPickItems[0]?.map((item) => item.label)).toContain("$(account) Connect as Yourself...");
  });
});

describe("asAdmin and connectAsYourself flows", () => {
  it("runs directly with the active context when it is already a tenant admin", async () => {
    const { session } = createSession();
    mocks.findAdminContexts.mockResolvedValue({
      active: "acme",
      host: TENANT_HOST,
      admins: ["acme"],
      isClient: false,
    });
    const used: string[] = [];
    await asAdmin(session, async () => undefined)("Create GitHub Integration", async (ctx) => {
      used.push(ctx);
    });
    expect(used).toEqual(["acme"]);
    expect(mocks.showQuickPick).not.toHaveBeenCalled();
  });

  it("lets a client-login user pick an existing admin context without asking for a new key", async () => {
    const { session } = createSession();
    mocks.findAdminContexts.mockResolvedValue({
      active: "acme-team",
      host: TENANT_HOST,
      admins: ["acme-admin"],
      isClient: true,
    });
    mocks.quickPickQueue.push(0); // Use acme-admin
    const used: string[] = [];
    await asAdmin(session, async () => undefined)("Create GitHub Integration", async (ctx) => {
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
    mocks.createInputBoxValues.push(API_KEY);

    const ranWith: string[] = [];
    const refreshAll = vi.fn(async () => undefined);
    await asAdmin(session, refreshAll)("Create GitHub Integration", async (ctx) => {
      ranWith.push(ctx);
      setContexts([
        { name: "acme-team", current: false, server: TENANT_URL },
        { name: ctx, current: true, server: TENANT_URL },
      ]);
    });

    expect(ranWith).toEqual(["acme"]);
    expect(cli.invocations().some((line) => line.startsWith("context use"))).toBe(false);
    expect(refreshAll).toHaveBeenCalledTimes(1);
  });

  it("switches a client login to an existing personal context in connectAsYourself", async () => {
    const cli = new FakeCli(() => ({ stdout: "ok" }));
    const { session } = createSession({ cli });
    mocks.findPersonalContexts.mockResolvedValue({
      name: "acme-team",
      server: TENANT_URL,
      isClient: true,
      personal: ["acme"],
    });
    mocks.quickPickQueue.push(0); // Use acme
    const refreshAll = vi.fn(async () => undefined);

    expect(await connectAsYourself(session, refreshAll)).toBe(true);
    expect(cli.invocations()).toContain("context use acme");
    expect(refreshAll).toHaveBeenCalledTimes(1);
  });
});

describe("connectRepository and deploySetup flows", () => {
  it("picks spaces, confirms plan with warnings, runs setup, and opens PR and secrets links", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-setup-flow-"));
    temps.push(root);

    const { session } = createSession();
    const deployPlan = sampleDeployPlan({
      repository: {
        name: "acme/qlik-apps",
        defaultBranch: "develop",
        secretNames: ["QLIK_TENANT_URL"],
      },
      warnings: ["No downloaded apps in this folder yet."],
    });
    mocks.planDeploySetup.mockResolvedValue(deployPlan);
    mocks.runDeploySetup.mockResolvedValue({ clientId: "client-1", problems: [] });
    mocks.deliverDeployWorkflow.mockResolvedValue({
      outcome: "pushed",
      url: "https://github.com/acme/qlik-apps/actions/workflows/qlik-deploy.yml",
      summary: "Workflow pushed to main.",
    });

    mocks.quickPickQueue.push((items: unknown[]) => items); // pickSpaces selects Sales
    mocks.warningQueue.push("Set Up", "Open in GitHub");

    const done = await connectRepository(
      session,
      root,
      "0.19.0",
      "acme",
      "You are connected as yourself, with acme.",
    );

    expect(done).toBe(true);
    expect(mocks.runDeploySetup).toHaveBeenCalledTimes(1);
    const confirmCall = mocks.showWarningMessage.mock.calls[0] as unknown[];
    const confirmOpts = confirmCall[1] as { detail: string };
    expect(confirmCall[0]).toBe("Let GitHub deploy this repository to the tenant?");
    expect(confirmOpts.detail).toContain("put the deploy workflow on main");
    expect(confirmOpts.detail).not.toMatch(/HTTP|OAuth client type/);
    const resultCall = mocks.showWarningMessage.mock.calls[1] as unknown[];
    expect(resultCall[0]).toBe(
      'GitHub can now deploy this folder to acme.eu.qlikcloud.com. Created deploy client "Hypersmith" in the tenant. Saved QLIK_TENANT_URL and QLIK_OAUTH_CLIENT_ID as GitHub variables and the client secret as a GitHub secret. Workflow pushed to main.',
    );
    expect(mocks.openedExternals).toEqual([
      "https://github.com/acme/qlik-apps/actions/workflows/qlik-deploy.yml",
    ]);
    expect(mocks.openedExternals.join("\n")).not.toContain("settings/secrets");
  });

  it("offers to retry GitHub setup when runDeploySetup fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-setup-retry-"));
    temps.push(root);

    const { session } = createSession();
    const deployPlan = sampleDeployPlan();
    mocks.planDeploySetup.mockResolvedValue(deployPlan);
    mocks.withCurrentClient.mockResolvedValue(deployPlan);
    mocks.runDeploySetup
      .mockRejectedValueOnce(new Error("transient GitHub error"))
      .mockResolvedValueOnce({ clientId: "client-1", problems: [] });
    mocks.deliverDeployWorkflow.mockResolvedValue({
      outcome: "pushed",
      url: "https://github.com/acme/qlik-apps/actions/workflows/qlik-deploy.yml",
      summary: "Workflow pushed to main.",
    });

    mocks.quickPickQueue.push((items: unknown[]) => items);
    mocks.warningQueue.push("Set Up");
    mocks.errorQueue.push("Try GitHub Again");
    mocks.infoQueue.push(undefined);

    const done = await connectRepository(session, root, "0.19.0", "acme", "Connected.");

    expect(done).toBe(true);
    expect(mocks.runDeploySetup).toHaveBeenCalledTimes(2);
    expect(mocks.withCurrentClient).toHaveBeenCalledTimes(1);
  });

  it("keeps the workflow file when GitHub refuses the push", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-wf-fallback-"));
    temps.push(root);

    const { session } = createSession();
    mocks.planDeploySetup.mockResolvedValue(sampleDeployPlan({ choices: [] }));
    mocks.runDeploySetup.mockResolvedValue({ clientId: "client-1", problems: [] });
    mocks.deliverDeployWorkflow.mockRejectedValue(new Error("GitHub did not accept the deploy workflow."));

    mocks.warningQueue.push("Set Up", undefined);

    await connectRepository(session, root, "0.19.0", "acme");

    const resultCall = mocks.showWarningMessage.mock.calls[1] as unknown[];
    const resultOpts = resultCall[1] as { detail: string };
    expect(String(resultCall[0])).toContain("is connected to");
    expect(resultOpts.detail).toContain("GitHub did not accept the deploy workflow.");
    expect(await readFile(join(root, ".github/workflows/qlik-deploy.yml"), "utf8")).toContain("name: Qlik Deploy");
  });

  it("offers manual setup when qlik-cli is unavailable or user is not a tenant admin", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-manual-"));
    temps.push(root);
    const { session: noCliSession } = createSession({ cliAvailable: false });
    mocks.warningQueue.push(undefined); // cancel manual setup

    await setUpGitHubDeploy(noCliSession, root, "0.19.0", async () => true, vi.fn());

    expect(mocks.showWarningMessage).toHaveBeenCalledWith(
      "Hypersmith cannot set this up automatically.",
      expect.objectContaining({
        modal: true,
        detail: expect.stringContaining("qlik-cli is not installed."),
      }),
      "Set Up by Hand",
    );

    vi.clearAllMocks();
    const { session } = createSession();
    mocks.planDeploySetup.mockRejectedValue(new NotTenantAdminError(TENANT_HOST));
    mocks.infoQueue.push(undefined);

    await connectRepository(session, root, "0.19.0", "acme");

    expect(mocks.showInformationMessage).toHaveBeenCalledWith(
      "Copied a request for your tenant admin. When they send the client ID and secret, paste them here.",
      expect.objectContaining({ modal: true }),
      "Paste client ID and secret",
      "Set Up by Hand",
    );
  });

  it("includes generated hypersmith.verify.json in the setup PR when the user opts in", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-hook-yes-"));
    temps.push(root);

    const cli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "ls") {
        return { stdout: JSON.stringify([{ resourceId: "app-1", name: "Sales", spaceId: "s1" }]) };
      }
      if (args[0] === "app" && args[1] === "measure" && args[2] === "ls") {
        return {
          stdout: JSON.stringify([
            {
              qInfo: { qId: "m-1" },
              qMeasure: { qLabel: "Total Revenue", qDef: "Sum(Sales)" },
              qMetaDef: { title: "Total Revenue" },
            },
          ]),
        };
      }
      if (args[0] === "app" && args[1] === "data" && args[2] === "metadata") {
        return {
          stdout: JSON.stringify({
            tables: [{ name: "Orders", no_of_rows: 100, is_system: false }],
          }),
        };
      }
      return { stdout: "[]" };
    });

    const { session } = createSession({ cli });
    mocks.planDeploySetup.mockResolvedValue(sampleDeployPlan({ choices: [] }));
    mocks.runDeploySetup.mockResolvedValue({ clientId: "client-1", problems: [] });
    mocks.deliverDeployWorkflow.mockResolvedValue({
      outcome: "pushed",
      url: "https://github.com/acme/qlik-apps/actions/workflows/qlik-deploy.yml",
      summary: "Workflow pushed to main.",
    });

    mocks.warningQueue.push("Set Up");
    mocks.quickPickQueue.push(0); // "Yes, generate hypersmith.verify.json"
    mocks.infoQueue.push(undefined);

    const done = await connectRepository(session, root, "0.19.0", "acme");

    expect(done).toBe(true);
    expect(mocks.deliverDeployWorkflow).toHaveBeenCalledTimes(1);
    expect(mocks.deliverDeployWorkflow.mock.calls[0]?.[1]).toEqual([
      ".github/workflows/qlik-deploy.yml",
      "hypersmith.verify.json",
    ]);
    const verifyConfig = JSON.parse(await readFile(join(root, "hypersmith.verify.json"), "utf8")) as {
      app: string;
      modelHealth: { expectedTables: string[] };
      measures: Array<{ name: string; expression: string; tolerancePct: number }>;
    };
    expect(verifyConfig.app).toBe("Sales");
    expect(verifyConfig.modelHealth.expectedTables).toEqual(["Orders"]);
    expect(verifyConfig.measures).toEqual([
      { name: "Total Revenue", expression: "Sum(Sales)", tolerancePct: 0 },
    ]);
  });

  it("proceeds cleanly without blocking setup when user skips or no measures are found", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-verify-hook-skip-"));
    temps.push(root);

    // Case 1: user picks Skip
    const { session: skipSession } = createSession();
    mocks.planDeploySetup.mockResolvedValue(sampleDeployPlan({ choices: [] }));
    mocks.runDeploySetup.mockResolvedValue({ clientId: "client-1", problems: [] });
    mocks.deliverDeployWorkflow.mockResolvedValue({
      outcome: "pushed",
      url: "https://github.com/acme/qlik-apps/actions/workflows/qlik-deploy.yml",
      summary: "Workflow pushed to main.",
    });
    mocks.warningQueue.push("Set Up");
    mocks.quickPickQueue.push("Skip");
    mocks.infoQueue.push(undefined);

    expect(await connectRepository(skipSession, root, "0.19.0", "acme")).toBe(true);
    expect(mocks.deliverDeployWorkflow).toHaveBeenCalledTimes(1);
    expect(mocks.deliverDeployWorkflow.mock.calls[0]?.[1]).toEqual([".github/workflows/qlik-deploy.yml"]);

    // Case 2: user picks Yes, but 0 measures exist in target space
    vi.clearAllMocks();
    const emptyCli = new FakeCli((args) => {
      if (args[0] === "app" && args[1] === "ls") {
        return { stdout: JSON.stringify([{ resourceId: "app-1", name: "Sales", spaceId: "s1" }]) };
      }
      if (args[0] === "app" && args[1] === "measure" && args[2] === "ls") {
        return { stdout: "[]" };
      }
      return { stdout: "{}" };
    });
    const { session: emptySession } = createSession({ cli: emptyCli });
    mocks.planDeploySetup.mockResolvedValue(sampleDeployPlan({ choices: [] }));
    mocks.runDeploySetup.mockResolvedValue({ clientId: "client-1", problems: [] });
    mocks.deliverDeployWorkflow.mockResolvedValue({
      outcome: "pushed",
      url: "https://github.com/acme/qlik-apps/actions/workflows/qlik-deploy.yml",
      summary: "Workflow pushed to main.",
    });
    mocks.warningQueue.push("Set Up");
    mocks.quickPickQueue.push(0); // Yes, generate hypersmith.verify.json
    mocks.infoQueue.push(undefined);

    expect(await connectRepository(emptySession, root, "0.19.0", "acme")).toBe(true);
    expect(mocks.deliverDeployWorkflow).toHaveBeenCalledTimes(1);
    expect(mocks.deliverDeployWorkflow.mock.calls[0]?.[1]).toEqual([".github/workflows/qlik-deploy.yml"]);
  });
});

describe("command entry points for Create Context, Create Both, and Create GitHub Integration", () => {
  function register(session: Session) {
    const context = {
      extension: { packageJSON: { version: "0.19.0" } },
      subscriptions: [] as Array<{ dispose(): void }>,
    } as unknown as vscode.ExtensionContext;
    const refreshAll = vi.fn(async () => undefined);
    registerCommands(context, { session, refreshAll });
    return { refreshAll };
  }

  it("connects first in Create Both, then stops GitHub setup when cancelled", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-cmd-both-"));
    temps.push(root);
    mocks.workspaceFolders.push({ name: "apps", uri: { fsPath: root } });
    mocks.readGitHubRepository.mockRejectedValue(new GitHubAccessError("signed-out", "The GitHub CLI is not signed in."));
    mocks.inputBoxQueue.push(TENANT_URL);
    mocks.createInputBoxValues.push(API_KEY);
    mocks.warningQueue.push(undefined); // user cancels GitHub fix dialog

    const cli = new FakeCli((args) => {
      if (args[0] === "user" && args[1] === "me") {
        return { stdout: JSON.stringify({ id: "user-1", name: "Ada", subject: "ada" }) };
      }
      return { stdout: "ok" };
    });
    const { session } = createSession({ cli, contexts: [] });
    register(session);
    await mocks.registered.get("hypersmith.createContextAndGitHub")!();

    expect(mocks.showInputBox).toHaveBeenCalled();
    expect(mocks.readGitHubRepository).toHaveBeenCalledWith(root);
    expect(mocks.planDeploySetup).not.toHaveBeenCalled();
  });

  it("runs Create Both end to end for a new tenant", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-cmd-both-ok-"));
    temps.push(root);
    mocks.workspaceFolders.push({ name: "apps", uri: { fsPath: root } });
    mocks.readGitHubRepository.mockResolvedValue({
      name: "acme/qlik-apps",
      defaultBranch: "main",
      secretNames: [],
    });

    const cli = new FakeCli((args) => {
      if (args[0] === "user" && args[1] === "me") {
        return { stdout: JSON.stringify({ id: "u1", name: "Ada", subject: "dir\\ada" }) };
      }
      return { stdout: "ok" };
    });
    const { session, setContexts } = createSession({ cli, contexts: [] });
    const origLoadContexts = session.loadContexts;
    session.loadContexts = async () => {
      await origLoadContexts();
    };
    const origConnect = cli.run.bind(cli);
    cli.run = async (args, opts) => {
      const result = await origConnect(args, opts);
      if (args[0] === "context" && args[1] === "use") {
        setContexts([{ name: "acme", current: true, server: TENANT_URL }]);
      }
      return result;
    };

    mocks.findAdminContexts.mockResolvedValue({
      active: "acme",
      host: TENANT_HOST,
      admins: ["acme"],
      isClient: false,
    });
    mocks.planDeploySetup.mockResolvedValue(sampleDeployPlan({ choices: [] }));
    mocks.runDeploySetup.mockResolvedValue({ clientId: "client-1", problems: [] });
    mocks.deliverDeployWorkflow.mockResolvedValue({
      outcome: "pushed",
      url: "https://github.com/acme/qlik-apps/actions/workflows/qlik-deploy.yml",
      summary: "Workflow pushed to main.",
    });

    mocks.inputBoxQueue.push(TENANT_URL);
    mocks.createInputBoxValues.push(API_KEY);
    mocks.warningQueue.push("Set Up");
    mocks.infoQueue.push(undefined);

    register(session);
    await mocks.registered.get("hypersmith.createContextAndGitHub")!();

    expect(mocks.runDeploySetup).toHaveBeenCalledTimes(1);
    expect(mocks.deliverDeployWorkflow).toHaveBeenCalledTimes(1);
  });

  it("offers Create Both when Create GitHub Integration is run with no connected contexts", async () => {
    const root = await mkdtemp(join(tmpdir(), "hypersmith-cmd-gh-no-ctx-"));
    temps.push(root);
    mocks.workspaceFolders.push({ name: "apps", uri: { fsPath: root } });
    const { session } = createSession({ contexts: [] });
    register(session);
    mocks.infoQueue.push(undefined); // cancel

    await mocks.registered.get("hypersmith.generateGitHubDeployWorkflow")!();

    expect(mocks.showInformationMessage).toHaveBeenCalledWith(
      "The GitHub integration needs a context first.",
      expect.objectContaining({ modal: true }),
      "Create Both",
    );
  });

  it("offers to install qlik-cli when Create Context runs without it", async () => {
    const { session } = createSession({ contexts: [], cliAvailable: false });
    register(session);
    mocks.errorQueue.push(undefined);

    await mocks.registered.get("hypersmith.connectTenant")!();

    expect(mocks.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("qlik-cli was not found"),
      "Install qlik-cli",
      "Set CLI Path",
    );
    expect(mocks.createInputBox).not.toHaveBeenCalled();
  });

  it("offers the same install prompt from Get started", async () => {
    const { session } = createSession({ contexts: [], cliAvailable: false });
    register(session);
    mocks.errorQueue.push(undefined);

    await mocks.registered.get("hypersmith.getStarted")!();

    expect(mocks.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("qlik-cli was not found"),
      "Install qlik-cli",
      "Set CLI Path",
    );
    expect(mocks.createInputBox).not.toHaveBeenCalled();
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
    mocks.createInputBoxActions.push("advanced");
    mocks.createInputBoxValues.push(TENANT_URL);
    mocks.inputBoxQueue.push("c1", "secret-1");

    await mocks.registered.get("hypersmith.connectTenant")!();

    expect(mocks.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("cannot see any spaces"),
      expect.objectContaining({ modal: true }),
    );
  });
});
