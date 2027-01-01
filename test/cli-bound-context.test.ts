import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli/run";
import { writeFolderTenant } from "../src/core/context/binding";
import { contextTable, FakeCli } from "./helpers/fakeCli";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function boundFolder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hypersmith-cli-bind-"));
  temps.push(root);
  await writeFolderTenant(root, { tenantUrl: "https://acme.eu.qlikcloud.com", context: "acme" });
  await mkdir(join(root, "apps", "Sales", "src"), { recursive: true });
  return root;
}

function tenantCli(contexts: Array<{ name: string; current: boolean; server?: string }>): FakeCli {
  return new FakeCli((args) => {
    if (args[0] === "context" && args[1] === "ls") {
      return { stdout: contextTable(contexts) };
    }
    if (args[0] === "app" && args[1] === "get") {
      return { stdout: JSON.stringify({ id: "app-1", name: "Sales" }) };
    }
    return { stdout: "[]" };
  });
}

const ACME = [
  { name: "other", current: true, server: "https://other.example" },
  { name: "acme", current: false, server: "https://acme.eu.qlikcloud.com" },
];

describe("hypersmith CLI folder tenant", () => {
  it("always passes the bound --context, including from a nested folder", async () => {
    const root = await boundFolder();
    const nested = join(root, "apps", "Sales", "src");
    const cli = tenantCli(ACME);

    const listed = await runCli(["--cwd", nested, "qlik", "space", "ls", "--json"], { cli });
    expect(listed.exitCode).toBe(0);
    expect(cli.calls.some((call) => call.args[0] === "space" && call.args.includes("--context") && call.args.includes("acme"))).toBe(true);
    expect(cli.calls.filter((call) => call.args[0] !== "context").every((call) => call.args.includes("acme"))).toBe(true);
    expect(cli.calls.some((call) => call.args.includes("other"))).toBe(false);

    const before = cli.calls.length;
    const downloaded = await runCli(["--cwd", nested, "unbuild", "app-1", "--json", "--no-require-clean-git"], { cli });
    expect(downloaded.exitCode).not.toBe(2);
    const tenantCalls = cli.calls.slice(before).filter((call) => call.args[0] !== "context" && call.args[0] !== "version");
    expect(tenantCalls.length).toBeGreaterThan(0);
    expect(tenantCalls.every((call) => call.args.includes("--context") && call.args.includes("acme"))).toBe(true);
  });

  it("fails clearly when the bound context is missing, and does not use the global context", async () => {
    const root = await boundFolder();
    const cli = tenantCli([{ name: "other", current: true, server: "https://other.example" }]);
    const result = await runCli(["--cwd", root, "qlik", "space", "ls"], { cli });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.trim()).toBe("Open this folder in VS Code and run Hypersmith: Connect Tenant.");
    expect(result.stderr.trim().includes("\n")).toBe(false);
    expect(cli.calls.some((call) => call.args[0] === "space")).toBe(false);
  });

  it("replaces a caller --context with the bound context", async () => {
    const root = await boundFolder();
    const cli = tenantCli(ACME);
    await runCli(["--cwd", root, "qlik", "app", "ls", "--context", "other"], { cli });
    const call = cli.calls.find((entry) => entry.args[0] === "app");
    expect(call?.args).toEqual(["app", "ls", "--context", "acme"]);
  });

  it("refuses qlik context use", async () => {
    const root = await boundFolder();
    const cli = tenantCli(ACME);
    const result = await runCli(["--cwd", root, "qlik", "context", "use", "other"], { cli });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("Connect Tenant");
    expect(cli.calls.some((call) => call.args[0] === "context" && call.args[1] === "use")).toBe(false);
  });
});
