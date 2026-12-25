#!/usr/bin/env node
// Drives the packaged extension and CLI against a simulated tenant. See ../SKILL.md.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEMO, seed } from "./seed.mjs";

const scripts = dirname(fileURLToPath(import.meta.url));
const repo = resolve(scripts, "../../../..");
const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    vsix: { type: "string" },
    evidence: { type: "string", default: join(tmpdir(), "verify-qlik-forge-evidence") },
    latency: { type: "string", default: "150" },
    keep: { type: "boolean", default: false },
  },
});
const codeServer = process.env.CODE_SERVER ?? "code-server";
const evidence = resolve(options.evidence);

const journeys = { cli, browse, setup, connected, team, login, download, build, sandbox };
const [action = "run", ...names] = positionals;
if (action === "doctor") {
  doctor();
} else if (action === "run" && names.every((name) => name in journeys)) {
  doctor();
  if (!process.exitCode) {
    await runAll(names.length > 0 ? names : Object.keys(journeys));
  }
} else {
  console.error(`Usage: verify.mjs doctor | run [${Object.keys(journeys).join("] [")}] [--vsix file] [--latency ms] [--evidence dir] [--keep]`);
  process.exitCode = 2;
}

function doctor() {
  const check = (name, test) => {
    try {
      console.log(`ok    ${name}: ${test()}`);
    } catch (error) {
      console.log(`FAIL  ${name}: ${String(error.message).split("\n")[0]}`);
      process.exitCode = 1;
    }
  };
  check("node 20 or newer", () => (Number(process.versions.node.split(".")[0]) >= 20 ? process.version : assert.fail(process.version)));
  check("code-server", () => execFileSync(codeServer, ["--version"], { encoding: "utf8" }).trim().split("\n").at(-1));
  check("playwright and its browser", () => (existsSync(playwright().chromium.executablePath()) ? "found" : assert.fail("no browser")));
  check("package", () => (options.vsix ? (existsSync(options.vsix) ? options.vsix : assert.fail("missing")) : "built from this checkout"));
}

/** Playwright is not a dependency of this repository, so a global install works too. */
function playwright() {
  const global = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
  const require = createRequire(import.meta.url);
  return require(require.resolve("playwright", { paths: [repo, global] }));
}

async function runAll(selected) {
  await rm(evidence, { recursive: true, force: true });
  await mkdir(evidence, { recursive: true });
  let vsix = options.vsix && resolve(options.vsix);
  if (!vsix) {
    vsix = join(evidence, "qlik-forge.vsix");
    execFileSync("npx", ["vsce", "package", "--no-dependencies", "-o", vsix], { cwd: repo, stdio: "inherit" });
  }
  // Each journey has its own editor, folder, and tenant, so they run side by side.
  const results = await Promise.all(selected.map((name) => runJourney(name, vsix)));
  await writeFile(join(evidence, "results.json"), JSON.stringify(results, null, 2));
  for (const { name, passed, seconds, error, timings } of results) {
    console.log(`${passed ? "PASS" : "FAIL"}  ${name}  ${seconds}s  ${JSON.stringify(timings)}${error ? `\n${error}` : ""}`);
  }
  console.log(`Evidence: ${evidence}`);
  process.exitCode = results.every((result) => result.passed) ? 0 : 1;
}

async function runJourney(name, vsix) {
  const started = Date.now();
  const steps = [];
  const timings = {};
  const t = await open(name, vsix, steps, timings);
  let error;
  try {
    await journeys[name](t);
  } catch (failure) {
    error = failure.stack;
    await t.shot("failure").catch(() => undefined);
  } finally {
    await writeFile(join(t.evidence, "steps.txt"), `${steps.join("\n")}\n`);
    await writeFile(join(t.evidence, "qlik-calls.log"), await readFile(join(t.sim, "calls.log"), "utf8").catch(() => ""));
    await t.close();
  }
  return { name, passed: !error, seconds: (Date.now() - started) / 1000, timings, error };
}

/** A temporary home, workspace, and tenant, with the package installed the way a user installs it. */
async function open(name, vsix, steps, timings) {
  const root = await mkdtemp(join(tmpdir(), `verify-qlik-forge-${name}-`));
  const t = {
    root,
    sim: join(root, "tenant"),
    workspace: join(root, "work"),
    evidence: join(evidence, name),
  };
  await mkdir(t.workspace, { recursive: true });
  await mkdir(t.evidence, { recursive: true });
  await seed(t.sim);
  const env = {
    ...process.env,
    // The simulated tenants are on this computer, so a proxy must not see their requests.
    NO_PROXY: [process.env.NO_PROXY, "127.0.0.1", "127.0.0.2"].filter(Boolean).join(),
    no_proxy: [process.env.no_proxy, "127.0.0.1", "127.0.0.2"].filter(Boolean).join(),
    HOME: join(root, "home"),
    QLIK_SIM_DIR: t.sim,
    QLIK_SIM_LATENCY: options.latency,
    PATH: `${scripts}${delimiter}${process.env.PATH}`,
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "user.name",
    GIT_CONFIG_VALUE_0: "verify",
    GIT_CONFIG_KEY_1: "user.email",
    GIT_CONFIG_VALUE_1: "verify@example.com",
  };
  await mkdir(env.HOME, { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: t.workspace, env, encoding: "utf8" });
  git("init", "-q");

  t.step = (text) => steps.push(`${((Date.now() - begun) / 1000).toFixed(1)}s  ${text}`);
  const begun = Date.now();
  t.git = git;
  t.commit = () => {
    git("add", "-A");
    git("commit", "-qm", "verify");
  };
  t.path = (file) => join(t.workspace, file);
  t.read = (file) => readFile(t.path(file), "utf8");
  t.edit = async (file, from, to) => {
    const text = await t.read(file);
    assert.ok(text.includes(from), `${file} does not contain ${from}`);
    await writeFile(t.path(file), text.replace(from, to));
    t.step(`edit ${file}: ${from} -> ${to}`);
  };
  const cloudFile = (id) => join(t.sim, DEMO, id, "content.json");
  t.cloud = async (id) => JSON.parse(await readFile(cloudFile(id), "utf8"));
  t.editCloud = async (id, change) => {
    const content = await t.cloud(id);
    change(content);
    await writeFile(cloudFile(id), JSON.stringify(content));
    t.step(`someone else edits ${id} in the cloud`);
  };
  t.calls = async () =>
    (await readFile(join(t.sim, "calls.log"), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line).args.join(" "));
  t.time = async (label, task) => {
    const start = Date.now();
    const result = await task();
    timings[label] = Date.now() - start;
    return result;
  };
  t.waitFor = waitFor;
  t.close = async () => undefined;

  const data = join(root, "code");
  const extensions = join(root, "extensions");
  const serverArgs = ["--user-data-dir", data, "--extensions-dir", extensions];
  await mkdir(join(data, "User"), { recursive: true });
  await writeFile(
    join(data, "User", "settings.json"),
    JSON.stringify({
      "qlikForge.updates.enabled": false,
      "workbench.startupEditor": "none",
      "window.confirmBeforeClose": "never",
      "telemetry.telemetryLevel": "off",
    }),
  );
  await run(codeServer, [...serverArgs, "--install-extension", vsix], env);
  const installed = (await readdir(extensions)).find((entry) => entry.startsWith("qlik-forge."));
  const cliScript = join(extensions, installed, "dist", "cli.js");
  t.cli = async (...args) => {
    const result = await new Promise((done) => {
      execFile(process.execPath, [cliScript, ...args], { cwd: t.workspace, env }, (error, stdout, stderr) =>
        done({ code: error ? error.code : 0, stdout, stderr }),
      );
    });
    t.step(`qlik-forge ${args.join(" ")} -> exit ${result.code}\n${result.stdout}${result.stderr}`);
    return { ...result, json: args.includes("--json") ? JSON.parse(result.stdout) : undefined };
  };
  t.shot = async () => undefined;
  let server;
  let browser;
  t.close = async () => {
    await browser?.close();
    if (server) {
      process.kill(-server.pid, "SIGTERM");
      await new Promise((done) => (server.exitCode === null && server.signalCode === null ? server.once("exit", done) : done()));
    }
    if (!options.keep) {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };

  /** Starts the editor on the workspace and opens the Qlik Forge view. */
  t.launch = async () => {
    const port = await freePort();
    server = spawn(
      codeServer,
      [...serverArgs, "--auth", "none", "--bind-addr", `127.0.0.1:${port}`, "--disable-telemetry", "--disable-update-check", "--disable-workspace-trust", t.workspace],
      { env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    const log = createWriteStream(join(t.evidence, "server.log"));
    server.stdout.pipe(log);
    server.stderr.pipe(log);
    await waitFor("the editor server", () => fetch(`http://127.0.0.1:${port}/healthz`).then((response) => response.ok, () => false));
    browser = await playwright().chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    page.setDefaultTimeout(30_000);
    await page.goto(`http://127.0.0.1:${port}/?folder=${encodeURIComponent(t.workspace)}`);
    drive(t, page);
    await page.getByRole("tab", { name: "Qlik Forge" }).click();
    t.step("open the Qlik Forge view");
  };
  return t;
}

/** The actions a user has in the editor, with the names that the user sees. */
function drive(t, page) {
  t.page = page;
  const exact = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
  t.row = (name) => page.getByRole("treeitem", { name: exact(name) }).first();
  t.shot = (name) => page.screenshot({ path: join(t.evidence, `${name}.png`) });
  t.expand = async (name) => {
    t.step(`expand ${name}`);
    await t.row(name).click();
    await waitFor(`${name} to open`, async () => (await t.row(name).getAttribute("aria-expanded")) === "true");
  };
  t.section = async (name) => {
    t.step(`open the ${name} section`);
    await page.getByRole("button", { name: `${name} Section` }).click();
  };
  t.button = async (row, name) => {
    t.step(`${row}: button ${name}`);
    await t.row(row).hover();
    await t.row(row).getByRole("button", { name }).click();
  };
  t.menu = async (row, name) => {
    t.step(`${row}: right-click, ${name}`);
    await t.row(row).click({ button: "right" });
    // The editor ignores a click that comes right after the menu opens, so choose with the keyboard.
    const item = page.getByRole("menuitem", { name, exact: true });
    await item.hover();
    await page.keyboard.press("Enter");
    await item.waitFor({ state: "detached" });
  };
  t.command = async (title) => {
    t.step(`command palette: ${title}`);
    await page.keyboard.press("F1");
    await page.locator(".quick-input-widget .quick-input-box input").fill(`>${title}`);
    await page.locator(".quick-input-list [role=option]").filter({ hasText: title }).first().click();
  };
  t.pick = async (text) => {
    t.step(`pick ${text}`);
    // The whole name, because rows of the list before this one can still be there for a moment.
    const label = page.locator(".label-name").filter({ hasText: new RegExp(`^\\s*${exact(text).source.slice(1)}\\s*$`) });
    await page.locator(".quick-input-list [role=option]").filter({ has: label }).first().click();
  };
  t.type = async (text) => {
    t.step(`type ${text}`);
    await page.locator(".quick-input-widget .quick-input-box input").fill(text);
    await page.keyboard.press("Enter");
  };
  t.dialog = async (contains, button) => {
    const dialog = page.locator(".monaco-dialog-box");
    await dialog.waitFor();
    const text = await dialog.innerText();
    t.step(`dialog, choose ${button}:\n${text}`);
    for (const part of [contains].flat()) {
      assert.ok(text.includes(part), `The dialog does not say "${part}":\n${text}`);
    }
    await dialog.getByRole("button", { name: button, exact: true }).click();
    await dialog.waitFor({ state: "detached" });
  };
  t.notice = async (text) => {
    await page.locator(".notifications-toasts .notification-list-item-message").filter({ hasText: text }).first().waitFor();
    t.step(`notification: ${text}`);
  };
}

/** Commands for agents and CI, with the exit codes and JSON that they rely on. */
async function cli(t) {
  const help = await t.cli("--help");
  assert.match(help.stdout, /^qlik-forge — /);
  assert.equal((await t.cli("nonsense")).code, 2);
  assert.deepEqual((await t.cli("contexts", "ls", "--json")).json.data.contexts.map((entry) => entry.name), ["demo", "other"]);

  const space = await t.time("cli downloads a space with 3 apps", () => t.cli("unbuild-space", "s-dev", "--json"));
  assert.equal(space.code, 0);
  assert.equal(space.json.data.succeeded.length, 3);
  const manifest = JSON.parse(await t.read(".qlik-forge/manifest.json"));
  assert.deepEqual(manifest.apps.map((app) => app.srcPath).sort(), ["apps/Sales (app-sale)/src", "apps/Sales/src", "apps/Stock/src"]);
  assert.ok(manifest.apps.every((app) => app.tenant === DEMO));
  const first = manifest.apps.find((app) => app.srcPath === "apps/Sales/src");
  assert.equal(first.appId, "app-sales", "the first app keeps the plain folder name");
  for (const gone of ["script.qvs", "variables.json"]) {
    assert.ok(!existsSync(t.path(`apps/Sales/src/${gone}`)), `${gone} must not stay in src`);
  }
  assert.ok(!(await t.read("apps/Sales/src/measures.json")).includes("modifiedDate"));
  assert.ok(!(await t.read("apps/Sales/src/objects/sheet-1.json")).includes("secret-value"));
  assert.match(await t.read("qlik cloud/Sales.app.qvs"), /^\/\/ Sales\nLOAD/);
  t.commit();

  assert.equal((await t.cli("update-all", "--json")).json.data.succeeded.length, 3);
  assert.equal(t.git("status", "--porcelain"), "", "a second download of the same apps changes nothing");
  assert.equal((await t.cli("format", "--json")).json.data.filesRewritten.length, 0);
  assert.equal((await t.cli("check", "--json")).code, 0);
  assert.equal((await t.cli("inspect", "apps/Sales", "--json")).json.data.sheets.length, 2);
  assert.deepEqual((await t.cli("compare", "app-sales", "--json")).json.data.changes, []);

  await t.edit("apps/Sales/src/measures.json", "Sum(Amount)", "Sum(Amount) * 2");
  assert.equal((await t.cli("unbuild", "app-sales", "--json")).code, 3, "local edits stop a download");
  const files = ["--files", "apps/Sales/src/measures.json", "--json"];
  assert.equal((await t.cli("build", "app-sales", ...files)).code, 0);
  assert.equal((await t.cloud("app-sales")).measures.find((item) => item.qInfo.qId === "m-1").qMeasure.qDef, "Sum(Amount) * 2");
  await t.editCloud("app-sales", (content) => {
    content.measures.find((item) => item.qInfo.qId === "m-1").qMeasure.qDef = "Sum(Theirs)";
  });
  await t.edit("apps/Sales/src/measures.json", "Sum(Amount) * 2", "Sum(Amount) * 3");
  assert.equal((await t.cli("build", "app-sales", ...files)).code, 10, "cloud edits stop a build");
  assert.match(JSON.stringify(await t.cloud("app-sales")), /Sum\(Theirs\)/);
  assert.equal((await t.cli("build", "app-sales", ...files, "--force")).code, 0);

  await t.edit("qlik cloud/Sales.app.qvs", "LOAD *", "LOAD Amount");
  const script = await t.cli("push-script", "app-sales", "--json");
  assert.equal(script.code, 12, "a script push needs approval");
  assert.match(script.json.data.diff, /LOAD Amount/);
  assert.ok(!(await t.cloud("app-sales")).script.includes("LOAD Amount"));
  assert.equal((await t.cli("push-script", "app-sales", "--approved", "--json")).code, 0);
  assert.match((await t.cloud("app-sales")).script, /LOAD Amount/);

  assert.equal((await t.cli("reload", "app-sales", "--wait", "--json")).json.data.status, "SUCCEEDED");
  assert.equal((await t.cli("sandbox", "app-sales", "--no-reload", "--json")).json.data.sandboxAppName, "[Sandbox] Sales");
  assert.equal((await t.cli("automations", "pull", "--json")).json.data.succeeded.length, 2);
  assert.equal((await t.cli("data-products", "pull", "--json")).json.data.succeeded.length, 1);
  assert.match(await t.read("data-products/Sales Data/documentation.md"), /documentation/);
  assert.equal((await t.cli("agents", "init", "--json")).code, 0);
  assert.match(await t.read("AGENTS.md"), /qlik-forge/);

  assert.equal((await t.cli("contexts", "use", "other")).code, 0);
  assert.equal((await t.cli("build", "app-sales", ...files)).code, 13, "another tenant stops a build");
  assert.equal((await t.cli("unbuild", "missing-app", "--json")).code, 1);
}

/** The list of spaces: order, counts, icons, and switching tenant. */
async function browse(t) {
  await t.launch();
  await t.time("open the view until the spaces show", () => t.row("Development").waitFor());
  const names = await t.page.getByRole("treeitem", { level: 1 }).evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")));
  const position = (name) => names.findIndex((label) => label?.startsWith(name));
  assert.equal(position("Personal"), 0, names.join(" | "));
  assert.ok(position("Development") < position("Raw Data") && position("Raw Data") < position("Production"), names.join(" | "));
  assert.ok(position("Team 2") < position("Team 10"), names.join(" | "));
  await t.expand("Development");
  await t.row("Stock").waitFor();
  await t.shot("spaces");
  await t.section("Automations");
  await t.row("Nightly").waitFor();
  await t.shot("automations");

  await t.command("Qlik Forge: Switch Tenant");
  await t.pick("other");
  await t.page.getByText("Tenant: other").waitFor();
  assert.ok((await t.calls()).includes("context use other"));
  await t.shot("other-tenant");

  await t.command("Qlik Forge: Switch Tenant");
  await t.page.locator(".quick-input-list [role=option]").filter({ hasText: "demo" }).hover();
  await t.page.getByRole("button", { name: "Remove Tenant" }).first().click();
  await t.dialog("Remove demo?", "Remove");
  await t.notice("Removed demo");
  assert.ok((await t.calls()).includes("context rm demo"));
}

/** An admin on a new tenant connects, and sets up the team login and GitHub in one go. */
async function setup(t) {
  const tenant = await signInServer(t);
  await writeFile(join(t.sim, "contexts.json"), "[]");
  await writeFile(join(t.sim, "github.json"), "{}");
  t.git("remote", "add", "origin", "https://github.com/acme/reports.git");
  await t.launch();
  const list = t.page.locator(".quick-input-list");
  const accept = () => t.page.keyboard.press("Enter");
  const connect = async () => {
    await t.page.getByText("You need to be a tenant admin").waitFor();
    await t.type(tenant);
    await t.page.getByText("To create one, open the tenant").waitFor();
  };

  // Without a context, the view and its menu show the three ways to start.
  const names = ["Create Context", "Create GitHub Integration", "Create Both"];
  for (const name of names) {
    await t.page.locator(".welcome-view").getByRole("button", { name, exact: true }).waitFor();
  }
  await t.shot("empty-view");
  await t.page.getByRole("button", { name: "Spaces & Apps Section" }).hover();
  await t.page.locator(".pane-header").filter({ hasText: "Spaces & Apps" }).getByRole("button", { name: /More Actions/ }).click();
  await t.page.getByRole("menuitem", { name: "Create Both", exact: true }).waitFor();
  await t.shot("menu");
  const menu = (await t.page.getByRole("menuitem").allInnerTexts()).map((text) => text.trim()).filter((text) => /^(Create|Set Up)/.test(text));
  assert.deepEqual(menu, [...names, "Set Up AI Agents"]);
  await t.page.keyboard.press("Escape");

  t.step("button Create GitHub Integration");
  await t.page.locator(".welcome-view").getByRole("button", { name: "Create GitHub Integration", exact: true }).click();
  await t.page.locator(".monaco-dialog-box").waitFor();
  await t.shot("needs-context");
  await t.dialog("The GitHub integration needs a context first", "Create Both");
  await connect();
  const popup = t.page.waitForEvent("popup");
  await t.page.getByRole("button", { name: "Open Tenant" }).click();
  await (await popup).close();
  await t.shot("api-key");
  await t.type("admin-key");
  await list.getByText("GitHub integration for acme/reports").waitFor();
  await t.shot("choose-parts");
  assert.equal(await list.locator("input:checked").count(), 2, "both parts are preselected");
  await accept();
  await list.getByText("Development").click();
  await accept();
  await t.page.locator(".monaco-dialog-box").waitFor();
  await t.shot("confirm");
  assert.ok(!(await t.calls()).some((call) => / (create|rm) /.test(call.replace("context create", ""))), "nothing before the confirmation");
  await t.dialog(["Create the trusted OAuth client", "Create a secret of its own for GitHub", "GitHub, acme/reports", "Development: Can edit"], "Set Up");
  await t.page.locator(".monaco-dialog-box").filter({ hasText: "is set up." }).waitFor();
  await t.shot("done");
  await t.dialog(["uses it, as 127-team", "acme/reports is connected", "Opened a pull request", "you can delete the key"], "Copy Team Login");
  await t.notice("Copied the team login");
  await t.page.getByText("Tenant: 127-team").waitFor();
  const created = (await t.calls()).filter((call) => call.startsWith("oauth-client") && call.includes("create"));
  assert.deepEqual(created.map((call) => call.split(" --")[0]), ["oauth-client create", "oauth-client client-secret create"], "one client, two secrets");
  const github = JSON.parse(await readFile(join(t.sim, "github.json"), "utf8"));
  assert.deepEqual(Object.keys(github.secrets), ["QLIK_TENANT_URL", "QLIK_OAUTH_CLIENT_ID", "QLIK_OAUTH_CLIENT_SECRET"]);
  assert.equal(github.variables.QLIK_OAUTH_SECRET_HINT, "team-client s2");
  assert.equal(github.pulls.length, 1);

  // Without a GitHub sign-in, and with a team login that exists, nothing is preselected and nothing is required.
  await rm(join(t.sim, "github.json"));
  await writeFile(join(t.sim, "contexts.json"), "[]");
  await t.command("Qlik Forge: Create Both");
  await connect();
  await t.type("admin-key");
  await list.getByText("This tenant already has one").waitFor();
  await t.notice("The GitHub integration is not available: The GitHub CLI is not signed in. Run gh auth login");
  await t.shot("without-github");
  assert.equal(await list.locator("input:checked").count(), 0);
  await t.page.keyboard.press("Escape");
  await t.notice("Connected 127 as Demo User");

  // Create Context offers an admin the team login, and nothing about GitHub.
  await writeFile(join(t.sim, "contexts.json"), "[]");
  await t.command("Qlik Forge: Create Context");
  await t.pick("Personal API Key");
  await t.type(tenant);
  await t.page.getByText("To create one, open the tenant").waitFor();
  await t.type("admin-key");
  await list.getByText("Create One More Secret for the Team Login").waitFor();
  await t.shot("context-only");
  assert.ok(!(await list.innerText()).includes("GitHub"));
  await t.pick("Create One More Secret for the Team Login");
  await list.getByText("Development").waitFor();
  await accept();
  await t.dialog(["Create a new secret", "Connect this computer"], "Set Up");
  const done = t.page.locator(".monaco-dialog-box").filter({ hasText: "is set up." });
  await done.waitFor();
  assert.ok(!(await done.innerText()).includes("GitHub"));
  await t.dialog("The team login is ready", "Copy Team Login");
}

/** With a tenant connected, no key is asked for, and a folder of another tenant is left alone. */
async function connected(t) {
  const tenant = await signInServer(t);
  const contexts = join(t.sim, "contexts.json");
  const other = join(t.sim, "other.eu.qlikcloud.com");
  await writeFile(join(t.sim, "github.json"), "{}");
  t.git("remote", "add", "origin", "https://github.com/acme/reports.git");
  await t.launch();
  await t.row("Development").waitFor();
  const list = t.page.locator(".quick-input-list");
  const dialog = t.page.locator(".monaco-dialog-box");
  const changed = async () => (await t.calls()).filter((call) => / (create|rm) /.test(call));
  const github = async () => JSON.parse(await readFile(join(t.sim, "github.json"), "utf8"));

  await t.command("Qlik Forge: Create Both");
  await list.getByText("Connect Another Tenant").waitFor();
  await t.shot("choose-tenant");
  await t.pick("Use the Connected Tenant (demo)");
  await list.getByText("GitHub integration for acme/reports").waitFor();
  await t.page.keyboard.press("Enter");
  await list.getByText("Development").click();
  await t.page.keyboard.press("Enter");
  await t.dialog("Create the trusted OAuth client", "Set Up");
  await t.dialog(["as 127-team", "acme/reports is connected"], "Copy Team Login");
  assert.ok(!(await t.calls()).some((call) => call.includes("--api-key")), "no key was needed");

  // The team login is active now, and it cannot create clients. The admin's context still can.
  await t.page.getByText("Tenant: 127-team").waitFor();
  await t.command("Qlik Forge: Create GitHub Integration");
  await list.getByText("Use demo").waitFor();
  await t.shot("not-an-admin");
  await t.pick("Use demo");
  await t.dialog("This repository is already set up", "Cancel");
  await t.page.getByText("Tenant: 127-team").waitFor();

  // Without one, a key is used for the setup only.
  await writeFile(contexts, JSON.stringify(JSON.parse(await readFile(contexts, "utf8")).filter(({ name }) => name !== "demo")));
  await t.command("Qlik Forge: Create GitHub Integration");
  await t.pick("Use an API Key");
  await t.page.getByText("To create one, open the tenant").waitFor();
  await t.type("admin-key");
  await t.dialog("This repository is already set up", "Cancel");
  await waitFor("the team login to be active again", async () => (await t.calls()).at(-1) && JSON.parse(await readFile(contexts, "utf8")).find(({ current }) => current)?.name === "127-team");

  // The repository has the secrets of another tenant's client.
  await writeFile(join(t.sim, "github.json"), JSON.stringify({ ...(await github()), variables: { QLIK_OAUTH_SECRET_HINT: "elsewhere s1" } }));
  const before = [await changed(), await github()];
  await t.command("Qlik Forge: Create GitHub Integration");
  await t.pick("Use 127");
  await dialog.waitFor();
  await t.shot("wrong-repository");
  await t.dialog(["This folder belongs to another tenant", "acme/reports already has Qlik secrets", "delete its secrets"], "Cancel");
  await t.command("Qlik Forge: Create Both");
  await t.pick("Use the Connected Tenant (127-team)");
  await t.pick("Use 127");
  await t.dialog("acme/reports already has Qlik secrets", "Continue Without GitHub");
  await list.getByText("Create One More Secret for the Team Login").waitFor();
  assert.ok(!(await list.innerText()).includes("GitHub"));
  await t.page.keyboard.press("Escape");

  // The folder's apps come from this tenant, and the person connects a new one.
  assert.equal((await t.cli("unbuild", "app-stock", "--json")).code, 0);
  await t.command("Qlik Forge: Create Both");
  await t.pick("Connect Another Tenant");
  await t.page.getByText("You need to be a tenant admin").waitFor();
  await t.type("https://new.eu.qlikcloud.com");
  await dialog.waitFor();
  await t.shot("wrong-folder");
  await t.dialog(["This folder belongs to another tenant", new URL(tenant).host, "not from new.eu.qlikcloud.com"], "Cancel");
  await writeFile(contexts, JSON.stringify([{ name: "other", server: "https://other.eu.qlikcloud.com", current: true }]));
  await t.command("Qlik Forge: Create GitHub Integration");
  await t.dialog("This folder belongs to another tenant", "Cancel");
  assert.ok(!existsSync(join(other, "clients.json")), "nothing was created in the other tenant");
  assert.deepEqual([(await changed()).filter((call) => !call.startsWith("app ")), await github()], before);
}

/** Qlik Forge registers itself, the person logs in and approves, and qlik-cli reads as them. */
async function login(t) {
  const calls = [];
  let canRegister = false;
  let redirects;
  const server = createHttpServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    const body = text ? JSON.parse(text) : Object.fromEntries(url.searchParams);
    const send = (status, value) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (url.pathname.startsWith("/.well-known")) return send(200, { client_id_metadata_document_supported: true });
    calls.push({ path: url.pathname, body });
    if (url.pathname === "/oauth/register") {
      if (!canRegister) return send(403, { errors: [{ title: "Registration is off" }] });
      redirects = body.redirect_uris;
      return send(201, { client_id: "dcr-1", client_secret: "dcr-secret", scope: "user_default mcp:execute offline_access" });
    }
    if (url.pathname === "/oauth/authorize") {
      if (!redirects.includes(body.redirect_uri)) return send(400, "wrong redirect");
      response.writeHead(302, { Location: `${body.redirect_uri}?${new URLSearchParams({ code: "code-1", state: body.state })}` });
      return response.end();
    }
    if (body.client_secret !== "dcr-secret") return send(401, { error: "invalid_client" });
    if (body.grant_type === "refresh_token") return send(200, { access_token: "access-2", refresh_token: "refresh-2" });
    return send(200, { access_token: "access-1", refresh_token: "refresh-1" });
  });
  // code-server sends links to 127.0.0.1 through its own proxy, so this is another address of this computer.
  await new Promise((done) => server.listen(0, "127.0.0.2", done));
  const close = t.close;
  t.close = async () => {
    server.closeAllConnections();
    server.close();
    await close();
  };
  const host = `127.0.0.2:${server.address().port}`;
  await cp(join(t.sim, DEMO), join(t.sim, host), { recursive: true });
  const contexts = await readFile(join(t.sim, "contexts.json"), "utf8");
  await t.launch();

  const start = async () => {
    await t.command("Qlik Forge: Test Browser Login (Preview)");
    await t.type(`http://${host}`);
    await t.dialog(["Log in to 127.0.0.2", "log in as one"], "Log In");
  };
  await start();
  await t.dialog(["did not work all the way", "Registration is off", "Dynamic client registration"], "Cancel");

  canRegister = true;
  const popup = t.page.waitForEvent("popup");
  await start();
  await t.dialog("open the external website", "Open");
  const browser = await popup;
  await browser.getByText("You can close this tab").waitFor();
  await browser.close();
  await t.pick("Stock");
  await t.page.locator(".monaco-dialog-box").getByText("The browser login works").waitFor();
  await t.shot("works");
  await t.dialog(["Stays logged in: yes", "Downloaded an app: yes", "Private sheets left out"], "Copy Result");
  assert.ok(!(await t.calls()).some((call) => /access-|refresh-|dcr-secret/.test(call)), "no secret in a command");
  assert.equal(await readFile(join(t.sim, "contexts.json"), "utf8"), contexts);
  assert.ok(!existsSync(t.path("apps/Stock")));
  assert.deepEqual(calls.map(({ path }) => path.split("/").at(-1)), ["register", "register", "authorize", "token", "token"]);
}

/** An admin creates the login that the team shares, and a colleague connects with it. */
async function team(t) {
  const tenant = await signInServer(t);
  await t.launch();
  await t.row("Development").waitFor();
  const chooseSpace = async (name) => {
    await t.page.locator(".quick-input-list [role=checkbox], .quick-input-list [role=option]").filter({ hasText: name }).first().click();
    await t.page.keyboard.press("Enter");
  };

  await t.command("Qlik Forge: Create Team Login");
  await t.page.locator(".quick-input-list").getByText("Development").waitFor();
  await t.shot("choose-spaces");
  await chooseSpace("Development");
  await t.dialog(["Create a team login", "takes one Professional license", "Development: Can edit"], "Create");
  const ready = t.page.locator(".monaco-dialog-box").filter({ hasText: "is ready" });
  await ready.waitFor();
  assert.ok(!(await ready.innerText()).includes("secret-s1"), "the secret must not be on the screen");
  await t.shot("ready");
  await t.dialog(["This computer now uses it, as 127-team", "password manager"], "Copy Team Login");
  await t.page.getByText("Tenant: 127-team").waitFor();
  const calls = await t.calls();
  assert.ok(calls.some((call) => call.startsWith("space assignment create --spaceId s-dev") && call.includes("bot-1")));
  assert.equal(calls.filter((call) => call.startsWith("space assignment create")).length, 1, "only the chosen space");

  // The bot user is no admin, so the command offers the login that is.
  await t.command("Qlik Forge: Create Team Login");
  await t.pick("Use demo");
  await t.pick("Add It to More Spaces");
  await chooseSpace("Production");
  await t.dialog("Production: Can view and Can publish", "Add");
  await t.notice("is in the spaces you chose");
  assert.equal((await t.calls()).filter((call) => call.startsWith("oauth-client client-secret create")).length, 0);

  // A colleague has no context for the tenant yet.
  await writeFile(join(t.sim, "contexts.json"), "[]");
  await t.command("Qlik Forge: Create Context");
  await t.pick("Team Login");
  await t.type("something else");
  await t.page.getByText("This is not a team login").first().waitFor();
  await t.type(`${tenant} team-client secret-s1`);
  await t.notice("Connected 127-team as");
  await t.row("Development").waitFor();
  await t.shot("colleague-connected");

  // Someone without a login gets an explanation. A client that is in no space gets one too.
  const spaces = await readFile(join(tenantFolder(t, tenant), "spaces.json"), "utf8");
  await writeFile(join(t.sim, "contexts.json"), "[]");
  await t.command("Qlik Forge: Create Context");
  await t.pick("I Have None of These");
  await t.page.locator(".monaco-dialog-box").waitFor();
  await t.shot("no-login");
  await t.dialog(["paste an API key once", "Administration > OAuth"], "Cancel");
  await writeFile(join(tenantFolder(t, tenant), "spaces.json"), "[]");
  await t.command("Qlik Forge: Create Context");
  await t.page.locator(".quick-input-list").getByText("Client ID and Secret", { exact: true }).waitFor();
  await t.shot("sign-in-choices");
  await t.pick("Client ID and Secret");
  await t.type(tenant);
  await t.page.getByText("OAuth client ID").waitFor();
  await t.type("team-client");
  await t.page.getByText("OAuth client secret").waitFor();
  await t.type("secret-s1");
  await t.page.locator(".monaco-dialog-box").waitFor();
  await t.shot("no-spaces");
  await t.dialog(["it cannot see any spaces", "Professional license"], "OK");
  await writeFile(join(tenantFolder(t, tenant), "spaces.json"), spaces);
  await t.command("Qlik Forge: Refresh");

  assert.equal((await t.cli("unbuild", "app-stock", "--json")).code, 0);
  await t.expand("Development");
  await waitFor("the row to say local", async () => (await t.row("Stock").innerText()).includes("local"));
  await t.menu("Stock", "Test in Personal Sandbox (Build & Reload)");
  await t.dialog("Nobody can open this sandbox", "Cancel");
  assert.ok(!(await t.calls()).some((call) => call.startsWith("app create")), "Cancel must not create a sandbox");
}

function tenantFolder(t, url) {
  return join(t.sim, new URL(url).host);
}

/** Moves the demo tenant to an address where the new client can sign in over HTTP. */
async function signInServer(t) {
  const server = createHttpServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const send = (status, value) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.url === "/oauth/token") {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const valid = body.client_id === "team-client" && /^secret-s\d$/.test(body.client_secret);
      return valid ? send(200, { access_token: "access-1" }) : send(401, { errors: [{ title: "Invalid client" }] });
    }
    return send(200, { id: "bot-1", subject: "qlikbot\\team-client" });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const host = `127.0.0.1:${server.address().port}`;
  await rename(join(t.sim, DEMO), join(t.sim, host));
  await writeFile(join(t.sim, "contexts.json"), JSON.stringify([{ name: "demo", server: `http://${host}`, current: true }]));
  const close = t.close;
  t.close = async () => {
    server.closeAllConnections();
    server.close();
    await close();
  };
  return `http://${host}`;
}

/** Download one app, see it marked as local, inspect it, and stop when files have local edits. */
async function download(t) {
  assert.equal((await t.cli("unbuild", "app-sales", "--json")).code, 0);
  t.commit();
  await t.launch();
  await t.expand("Development");
  await t.time("download one app", async () => {
    await t.button("Stock", "Download App");
    await t.notice("Downloaded Stock to");
  });
  await waitFor("the row to say local", async () => (await t.row("Stock").innerText()).includes("local"));
  await t.shot("downloaded");
  assert.ok(existsSync(t.path("apps/Stock/src/objects/sheet-1.json")));
  t.commit();

  // The list refreshes half a second after a download. See the feature's gotchas.
  await t.page.waitForTimeout(1500);
  await t.menu("Stock", "Open Inspector");
  await t.page.getByRole("tab", { name: "Inspector: Stock" }).waitFor();
  const inspector = t.page.frameLocator("iframe.webview.ready").frameLocator("#active-frame");
  await inspector.getByText("Revenue").first().waitFor();
  await t.shot("inspector");

  await t.edit("apps/Stock/src/measures.json", "Sum(Amount)", "Sum(Mine)");
  await t.menu("Stock", "Download App");
  await t.notice("Uncommitted git changes");
  assert.match(await t.read("apps/Stock/src/measures.json"), /Sum\(Mine\)/);

  // Broken JSON shows as an error on the row. Sales was there before the editor started: see the feature's gotchas.
  await t.edit("apps/Sales/src/dimensions.json", "[", "");
  await waitFor("the row to show the error", async () => (await t.row("Sales").innerText()).includes("1 error"));
  await t.shot("app-check");
}

/** Safe Build and Push Load Script: name the tenant, warn about cloud edits, and change nothing before Yes. */
async function build(t) {
  assert.equal((await t.cli("unbuild", "app-sales", "--json")).code, 0);
  t.commit();
  await t.launch();
  await t.expand("Development");
  await waitFor("the row to say local", async () => (await t.row("Sales").innerText()).includes("local"));

  await t.edit("apps/Sales/src/measures.json", "Sum(Amount)", "Sum(Amount) * 2");
  await t.button("Sales", "Safe Build");
  await t.dialog(["Safe Build Sales to demo?", "Revenue"], "Cancel");
  assert.ok(!(await t.calls()).some((call) => call.startsWith("app build")), "Cancel must not build");
  await t.button("Sales", "Safe Build");
  await t.time("build after the confirmation", async () => {
    await t.dialog("Safe Build Sales to demo?", "Build");
    await t.notice("Built Sales in demo");
  });
  assert.match(JSON.stringify(await t.cloud("app-sales")), /Sum\(Amount\) \* 2/);
  await t.shot("built");

  await t.editCloud("app-sales", (content) => {
    content.objects["sheet-1"].qProperty.qMetaDef.title = "Theirs";
  });
  await t.edit("apps/Sales/src/objects/sheet-1.json", "Sales overview", "Mine");
  await t.button("Sales", "Safe Build");
  await t.dialog("Changed in the cloud since your last download", "Cancel");
  assert.match(JSON.stringify(await t.cloud("app-sales")), /Theirs/);

  await t.edit("qlik cloud/Sales.app.qvs", "LOAD *", "LOAD Amount");
  await t.menu("Sales", "Push Load Script");
  await t.dialog("Push the load script to Sales in demo?", "Push");
  await t.notice("Pushed the load script");
  assert.match((await t.cloud("app-sales")).script, /LOAD Amount/);

  await t.command("Qlik Forge: Compare with Cloud");
  await t.pick("Sales");
  await t.page.getByText("local and cloud differences").waitFor();
  await t.shot("compare");
  await t.page.keyboard.press("Escape");

  // The folder belongs to demo, so another tenant gets a question first.
  await t.cli("contexts", "use", "other");
  await t.button("Sales", "Safe Build");
  await t.dialog(["This folder belongs to another tenant", DEMO], "Cancel");
  await t.shot("after-tenant-warning");
}

/** Build and reload a personal copy, then a reload that fails. */
async function sandbox(t) {
  assert.equal((await t.cli("unbuild", "app-stock", "--json")).code, 0);
  t.commit();
  await t.launch();
  await t.expand("Development");
  await waitFor("the row to say local", async () => (await t.row("Stock").innerText()).includes("local"));
  await t.menu("Stock", "Test in Personal Sandbox (Build & Reload)");
  await t.notice("Sandbox [Sandbox] Stock reloaded (SUCCEEDED)");
  await t.shot("sandbox");
  const { sandboxAppId } = JSON.parse(await t.read(".qlik-forge/manifest.json")).apps[0];
  assert.match((await t.cloud(sandboxAppId)).script, /^\/\/ Stock/);
  assert.equal(Object.keys((await t.cloud(sandboxAppId)).objects).length, 2);

  await t.editCloud("app-stock", (content) => {
    content.script = "FAIL_RELOAD";
  });
  await t.menu("Stock", "Reload App");
  await t.page.getByRole("button", { name: "Show Log" }).click();
  await t.page.getByText("FAIL_RELOAD is not a statement").first().waitFor();
  await t.shot("failed-reload-log");
}

async function waitFor(what, test, timeout = 30_000) {
  const end = Date.now() + timeout;
  while (!(await test())) {
    if (Date.now() > end) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((done) => setTimeout(done, 100));
  }
}

function run(file, args, env) {
  return new Promise((done, fail) => {
    execFile(file, args, { env }, (error, stdout, stderr) => (error ? fail(new Error(`${error.message}\n${stderr}`)) : done(stdout)));
  });
}

function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}
