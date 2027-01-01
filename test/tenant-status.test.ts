import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeTenantHost, findTenantMismatch } from "../src/core/context/mismatch";
import { manifestPath } from "../src/core/layout/paths";
import { upsertDownloadedApp } from "../src/core/layout/manifest";
import { runCli } from "../src/cli/run";
import type { QlikContext } from "../src/core/types";
import { findAppForPath } from "../src/extension/paths";
import type { Session } from "../src/extension/session";
import { TenantStatus } from "../src/extension/tenantStatus";
import { contextTable, FakeCli } from "./helpers/fakeCli";

const { item, workspace } = vi.hoisted(() => ({
  item: { text: "", command: "", backgroundColor: undefined, show: vi.fn(), hide: vi.fn() },
  workspace: {
    workspaceFolders: [] as Array<{ name: string; uri: { fsPath: string } }>,
    getConfiguration: () => ({ get: () => undefined, inspect: () => undefined }),
  },
}));

vi.mock("vscode", () => ({
  StatusBarAlignment: { Left: 1 },
  ThemeColor: class {
    constructor(readonly id: string) {}
  },
  commands: { executeCommand: vi.fn() },
  window: { createStatusBarItem: () => item },
  workspace,
}));

const prod: QlikContext = { name: "prod", current: true, server: "https://acme.eu.qlikcloud.com" };
const other: QlikContext = { name: "other", current: true, server: "https://northwind.eu.qlikcloud.com" };
let root: string;

beforeEach(async () => {
  vi.clearAllMocks();
  root = await mkdtemp(join(tmpdir(), "hypersmith-tenant-"));
  workspace.workspaceFolders = [{ name: "sales-repo", uri: { fsPath: root } }];
});

afterEach(() => rm(root, { recursive: true, force: true }));

async function addApp(appId: string, tenant?: string): Promise<void> {
  const srcPath = `apps/${appId}/src`;
  await mkdir(join(root, srcPath), { recursive: true });
  await writeFile(join(root, srcPath, "config.yml"), "");
  await upsertDownloadedApp(root, {
    appId,
    appName: appId,
    tenant,
    srcPath,
    scriptPath: `qlik cloud/${appId}.app.qvs`,
  });
}

async function statusFor(contexts: QlikContext[], cliAvailable = true) {
  const view: { message?: string } = {};
  const session = {
    contexts: () => contexts,
    tenant: () => contexts.find((context) => context.current),
    folderBinding: () => undefined,
    isCliAvailable: async () => cliAvailable,
  } as unknown as Session;
  await new TenantStatus(session, view).update();
  return view;
}

describe("active tenant and folder", () => {
  it("shows both, without a warning when they match", async () => {
    await addApp("a", "acme.eu.qlikcloud.com");
    const view = await statusFor([prod]);
    expect(view.message).toBe("Tenant: prod  ·  Folder: sales-repo");
    expect(item).toMatchObject({
      text: "$(cloud) prod  $(folder) sales-repo",
      command: "hypersmith.switchTenant",
      backgroundColor: undefined,
    });
  });

  it("warns when the folder came from another tenant", async () => {
    await addApp("a", "acme.eu.qlikcloud.com");
    const view = await statusFor([other]);
    expect(view.message).toContain("downloaded from acme.eu.qlikcloud.com, but the active tenant is other");
    expect(item.backgroundColor).toEqual({ id: "statusBarItem.warningBackground" });
  });

  it("offers to connect or choose a tenant", async () => {
    expect((await statusFor([])).message).toBeUndefined();
    expect(item).toMatchObject({ command: "hypersmith.connectTenant" });
    await statusFor([{ ...prod, current: false }]);
    expect(item.text).toContain("Choose tenant");
  });

  it("is hidden without qlik-cli", async () => {
    await statusFor([], false);
    expect(item.hide).toHaveBeenCalled();
  });
});

describe("folder and tenant mismatch", () => {
  it("does not question folders downloaded before tenants were recorded", async () => {
    await addApp("a");
    expect(await findTenantMismatch(root, "acme.eu.qlikcloud.com")).toEqual([]);
    expect(await findTenantMismatch(root, undefined)).toEqual([]);
  });

  it("checks the app itself, and otherwise the whole folder", async () => {
    await addApp("a", "one.example");
    await addApp("b", "two.example");
    expect(await findTenantMismatch(root, "two.example")).toEqual([]);
    expect(await findTenantMismatch(root, "two.example", "a")).toEqual(["one.example"]);
    expect(await findTenantMismatch(root, "three.example", "not-downloaded")).toEqual([
      "one.example",
      "two.example",
    ]);
  });

  it("keeps the recorded tenant when a later download cannot tell", async () => {
    await addApp("a", "one.example");
    await addApp("a");
    expect(await readFile(manifestPath(root), "utf8")).toContain('"tenant": "one.example"');
  });

  it.each([
    ["build", "a", "--files", "apps/a/src/config.yml"],
    ["push-script", "a"],
    ["reload", "a"],
    ["sandbox", "a"],
  ])("stops hypersmith %s before it reaches the cloud", async (...args) => {
    await addApp("a", "acme.eu.qlikcloud.com");
    const cli = new FakeCli(() => ({ stdout: contextTable([other]) }));
    const result = await runCli([...args, "--cwd", root, "--json"], { cli });
    expect(result.exitCode).toBe(13);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: "TENANT_MISMATCH" } });
    expect(cli.invocations()).toEqual(["context ls"]);
  });

  it("reads the host of the active context", async () => {
    const cli = new FakeCli(() => ({ stdout: contextTable([{ ...other, current: false }, prod]) }));
    expect(await activeTenantHost(cli)).toBe("acme.eu.qlikcloud.com");
    expect(await activeTenantHost(new FakeCli(() => ({ exitCode: 1 })))).toBeUndefined();
  });
});

it("finds the app for a file or folder in the Explorer", async () => {
  await addApp("a");
  for (const path of ["apps/a", "apps/a/src/measures.json", "qlik cloud/a.app.qvs"]) {
    expect((await findAppForPath(join(root, path)))?.id).toBe("a");
  }
  expect(await findAppForPath(join(root, "apps/ab"))).toBeUndefined();
});
