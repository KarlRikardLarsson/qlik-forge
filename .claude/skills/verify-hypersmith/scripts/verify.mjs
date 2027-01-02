#!/usr/bin/env node
// Drives the packaged extension and CLI against a simulated tenant. See ../SKILL.md.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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
const { qlikApiKeyJwt } = createRequire(import.meta.url)(join(repo, "test/fixtures/qlikApiKey.cjs"));
const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    vsix: { type: "string" },
    evidence: { type: "string", default: join(tmpdir(), "verify-hypersmith-evidence") },
    latency: { type: "string", default: "150" },
    concurrency: { type: "string" },
    keep: { type: "boolean", default: false },
  },
});
const codeServer = process.env.CODE_SERVER ?? "code-server";
const evidence = resolve(options.evidence);

/** A colleague opens a configured folder, edits a measure, tests in dev, and sends the change for review. */
async function colleague(t) {
  const pulls = [];
  const server = createHttpServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const send = (status, value) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const url = request.url ?? "";
    if (url === "/user") return send(200, { login: "acme" });
    if (url.startsWith("/repos/acme/reports/pulls?")) return send(200, pulls);
    if (request.method === "POST" && url === "/repos/acme/reports/pulls") {
      const created = {
        number: pulls.length + 1,
        html_url: `https://github.com/acme/reports/pull/${pulls.length + 1}`,
        title: JSON.parse(Buffer.concat(chunks).toString() || "{}").title,
      };
      pulls.push(created);
      return send(201, created);
    }
    if (url.includes("/actions/runs")) return send(200, { workflow_runs: [] });
    return send(404, { message: `No simulated GitHub route for ${url}` });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.env.HYPERSMITH_GITHUB_API = `http://127.0.0.1:${server.address().port}`;
  const close = t.close;
  t.close = async () => {
    server.closeAllConnections();
    server.close();
    await close();
  };

  await writeFile(join(t.sim, "github.json"), JSON.stringify({ scopes: ["repo", "workflow"], pulls: [] }));
  assert.equal((await t.cli("unbuild", "app-stock", "--json")).code, 0);
  const manifest = JSON.parse(await t.read(".hypersmith/manifest.json"));
  manifest.tenant = { url: "https://demo.eu.qlikcloud.com", context: "demo" };
  await writeFile(t.path(".hypersmith/manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  t.git("checkout", "-B", "main");
  t.commit();
  t.git("remote", "add", "origin", "https://github.com/acme/reports.git");
  t.git("remote", "set-url", "--push", "origin", join(t.sim, "remote.git"));
  execFileSync("git", ["init", "--bare", "-q", join(t.sim, "remote.git")]);
  t.git("push", "-q", "origin", "HEAD:main");

  await t.launch();
  await t.row("Qlik: demo").waitFor();
  await t.row("GitHub: acme/reports").waitFor();
  await t.shot("connections");
  await t.expand("Development");
  await t.edit("apps/Stock/src/measures.json", "Sum(Amount)", "Sum(Amount) * 2");
  await t.page.waitForTimeout(1000);
  await t.button("Stock", "Test in dev");
  await t.dialog("Test in dev Stock to demo?", "Build");
  await t.notice("Tested Stock in demo");
  await t.shot("tested");
  await t.button("Stock", "Send for review");
  await t.notice(/Sent for review/);
  await t.shot("sent");
  assert.equal(pulls.length, 1, "Send for review must open one review");
  assert.match(pulls[0].title, /Stock/);
  const status = await t.cli("status", "--json");
  assert.equal(status.code, 0, status.stderr);
  assert.equal(status.json.data.status, "In review");
}

const journeys = { cli, browse, setup, connected, yourself, download, build, sandbox, "verify-data": verifyData, "first-run": firstRun, colleague };
const [action = "run", ...names] = positionals;
if (action === "doctor") {
  doctor();
} else if (action === "run" && names.every((name) => name in journeys)) {
  doctor();
  if (!process.exitCode) {
    await runAll(names.length > 0 ? names : Object.keys(journeys));
  }
} else {
  console.error(`Usage: verify.mjs doctor | run [${Object.keys(journeys).join("] [")}] [--vsix file] [--latency ms] [--concurrency n] [--evidence dir] [--keep]`);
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

/** Playwright is not a dependency of this repository, so a global or cached install works too. */
function playwright() {
  const extra = (process.env.NODE_PATH ?? "").split(delimiter).filter(Boolean);
  let global;
  try {
    global = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
  } catch {
    global = undefined;
  }
  const paths = [repo, ...extra, ...(global ? [global] : [])];
  const require = createRequire(import.meta.url);
  return require(require.resolve("playwright", { paths }));
}

async function runAll(selected) {
  await rm(evidence, { recursive: true, force: true });
  await mkdir(evidence, { recursive: true });
  let vsix = options.vsix && resolve(options.vsix);
  if (!vsix) {
    vsix = join(evidence, "hypersmith.vsix");
    execFileSync("npx", ["vsce", "package", "--no-dependencies", "-o", vsix], { cwd: repo, stdio: "inherit" });
  }
  const rawLimit = options.concurrency ?? process.env.HYPERSMITH_E2E_CONCURRENCY;
  const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : selected.length;
  const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, selected.length) : selected.length;
  // Each journey has its own editor, folder, and tenant, so they run side by side up to the concurrency limit.
  const results = new Array(selected.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < selected.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await runJourney(selected[index], vsix);
    }
  };
  await Promise.all(Array.from({ length: limit }, () => worker()));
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
  let t;
  let error;
  try {
    t = await open(name, vsix, steps, timings);
    await journeys[name](t);
  } catch (failure) {
    error = failure instanceof Error ? (failure.stack ?? failure.message) : String(failure);
    await t?.shot("failure").catch(() => undefined);
  } finally {
    if (t) {
      await writeFile(join(t.evidence, "steps.txt"), `${redactEvidence(steps.join("\n"))}\n`).catch(() => undefined);
      await writeFile(
        join(t.evidence, "qlik-calls.log"),
        redactEvidence(await readFile(join(t.sim, "calls.log"), "utf8").catch(() => "")),
      ).catch(() => undefined);
      await t.close();
    }
  }
  return { name, passed: !error, seconds: (Date.now() - started) / 1000, timings, firstRun: t?.firstRun, error };
}

/** A temporary home, workspace, and tenant, with the package installed the way a user installs it. */
async function open(name, vsix, steps, timings) {
  const root = await mkdtemp(join(tmpdir(), `verify-hypersmith-${name}-`));
  const t = {
    root,
    sim: join(root, "tenant"),
    workspace: join(root, "work"),
    evidence: join(evidence, name),
    timings,
  };
  await mkdir(t.workspace, { recursive: true });
  await mkdir(t.evidence, { recursive: true });
  await seed(t.sim);
  const simulatedPath = `${scripts}${delimiter}${process.env.PATH}`;
  const env = {
    ...process.env,
    HOME: join(root, "home"),
    QLIK_SIM_DIR: t.sim,
    QLIK_SIM_LATENCY: options.latency,
    PATH: name === "first-run" ? pathWithoutQlik(process.env.PATH) : simulatedPath,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "user.name",
    GIT_CONFIG_VALUE_0: "verify",
    GIT_CONFIG_KEY_1: "user.email",
    GIT_CONFIG_VALUE_1: "verify@example.com",
  };
  t.env = env;
  t.useSimulatedCli = () => {
    env.PATH = simulatedPath;
    t.step("put simulated qlik-cli on PATH");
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
      "hypersmith.updates.enabled": false,
      "workbench.startupEditor": "none",
      "window.confirmBeforeClose": "never",
      "telemetry.telemetryLevel": "off",
    }),
  );
  await run(codeServer, [...serverArgs, "--install-extension", vsix], env);
  const installed = (await readdir(extensions)).find((entry) => entry.startsWith("hypersmith."));
  const cliScript = join(extensions, installed, "dist", "cli.js");
  t.cli = async (...args) => {
    const result = await new Promise((done) => {
      execFile(process.execPath, [cliScript, ...args], { cwd: t.workspace, env }, (error, stdout, stderr) =>
        done({ code: error ? error.code : 0, stdout, stderr }),
      );
    });
    t.step(`hypersmith ${args.join(" ")} -> exit ${result.code}\n${result.stdout}${result.stderr}`);
    return { ...result, json: args.includes("--json") ? JSON.parse(result.stdout) : undefined };
  };
  t.shot = async () => undefined;
  let server;
  let browser;
  t.stopEditor = async () => {
    await browser?.close().catch(() => undefined);
    browser = undefined;
    if (server) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        // Server already exited.
      }
      await new Promise((done) => (server.exitCode === null && server.signalCode === null ? server.once("exit", done) : done()));
      server = undefined;
    }
  };
  t.close = async () => {
    await t.stopEditor();
    if (!options.keep) {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };

  /** Starts the editor on the workspace and opens the Hypersmith view. */
  t.launch = async () => {
    if (server) {
      await t.stopEditor();
    }
    const port = await freePort();
    server = spawn(
      codeServer,
      [...serverArgs, "--auth", "none", "--bind-addr", `127.0.0.1:${port}`, "--disable-telemetry", "--disable-update-check", "--disable-workspace-trust", t.workspace],
      { env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    const log = createWriteStream(join(t.evidence, "server.log"), { flags: "a" });
    server.stdout.pipe(log);
    server.stderr.pipe(log);
    await waitFor("the editor server", () => fetch(`http://127.0.0.1:${port}/healthz`).then((response) => response.ok, () => false));
    browser = await playwright().chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await page.goto(`http://127.0.0.1:${port}/?folder=${encodeURIComponent(t.workspace)}`, { timeout: 60_000 });
    drive(t, page);
    await page.getByRole("tab", { name: "Hypersmith" }).click({ timeout: 60_000 });
    t.step("open the Hypersmith view");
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
    // The next dialog can follow at once, so this waits for this one only.
    const shown = await dialog.elementHandle();
    await dialog.getByRole("button", { name: button, exact: true }).click();
    await shown.waitForElementState("hidden");
  };
  t.notice = async (text) => {
    await page.locator(".notifications-toasts .notification-list-item-message").filter({ hasText: text }).first().waitFor();
    t.step(`notification: ${text}`);
  };
  t.dismissOpenExternal = async () => {
    const dialog = page.locator(".monaco-dialog-box").filter({ hasText: "open the external website" });
    // code-server asks before it opens the API keys page. The dialog can arrive after the key box.
    if (await dialog.waitFor({ timeout: 2_000 }).then(() => true, () => false)) {
      t.step("dismiss the open-website dialog");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
    }
  };
  t.submitApiKey = async (key) => {
    await t.dismissOpenExternal();
    t.step("type API key");
    await page.locator(".quick-input-widget .quick-input-box input").fill(key);
    await page.keyboard.press("Enter");
    const prompt = page.getByText("Paste an API key");
    if (await prompt.isVisible().catch(() => false)) {
      await t.dismissOpenExternal();
      if (await prompt.isVisible().catch(() => false)) {
        t.step("type API key");
        await page.locator(".quick-input-widget .quick-input-box input").fill(key);
        await page.keyboard.press("Enter");
      }
    }
  };
}

/** Commands for agents and CI, with the exit codes and JSON that they rely on. */
async function cli(t) {
  const help = await t.cli("--help");
  assert.match(help.stdout, /^hypersmith — /);
  assert.equal((await t.cli("nonsense")).code, 2);
  assert.deepEqual((await t.cli("contexts", "ls", "--json")).json.data.contexts.map((entry) => entry.name), ["demo", "other"]);

  const space = await t.time("cli downloads a space with 3 apps", () => t.cli("unbuild-space", "s-dev", "--json"));
  assert.equal(space.code, 0);
  assert.equal(space.json.data.succeeded.length, 3);
  const manifest = JSON.parse(await t.read(".hypersmith/manifest.json"));
  assert.deepEqual(manifest.apps.map((app) => app.srcPath).sort(), ["apps/Sales (app-sale)/src", "apps/Sales/src", "apps/Stock/src"]);
  assert.ok(manifest.apps.every((app) => app.tenant === DEMO));
  const first = manifest.apps.find((app) => app.srcPath === "apps/Sales/src");
  assert.equal(first.appId, "app-sales", "the first app keeps the plain folder name");
  assert.deepEqual([first.publishedAppId, first.targetSpaceId, first.autoPublish], ["app-sales-prod", "s-prod", undefined]);
  assert.ok(manifest.apps.every((app) => app === first || !app.publishedAppId), "only the published app gets a published copy");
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
  assert.match(await t.read("AGENTS.md"), /hypersmith/);

  const verifyInit = await t.cli("verify-data", "init", "--json");
  assert.equal(verifyInit.code, 0);
  assert.equal(verifyInit.json.data.apps.length, 3);
  assert.equal(verifyInit.json.data.totalMeasures, 6);
  assert.match(await t.read("hypersmith.verify.json"), /Sum\(Amount\)/);

  assert.equal((await t.cli("contexts", "use", "other")).code, 0);
  assert.equal((await t.cli("build", "app-sales", ...files)).code, 13, "another tenant stops a build");
  assert.equal((await t.cli("unbuild", "missing-app", "--json")).code, 1);
}

/** KPI diff vs a baseline app: parity passes, a DRIFT_KPI script fails, and the temp sandbox is deleted. */
async function verifyData(t) {
  assert.equal((await t.cli("unbuild", "app-sales", "--json")).code, 0);
  t.commit();

  await writeFile(
    t.path("hypersmith.verify.json"),
    JSON.stringify(
      {
        app: "Sales",
        baselineAppId: "app-sales-prod",
        reloadTimeoutSec: 30,
        modelHealth: {
          forbidSyntheticKeys: true,
          forbidCircularLoops: true,
          requireNonEmptyTables: true,
          expectedTables: ["Data"],
        },
        measures: [
          { name: "Revenue", expression: "Sum(Amount)", tolerancePct: 0, min: 0 },
          { name: "Scaled", expression: "Sum(Amount)*$(vScale)", tolerancePct: 0 },
          { name: "Blank", expression: "NA_KPI", tolerancePct: 0 },
          { name: "Context KPI", expression: "CONTEXT_KPI", tolerancePct: 0 },
          {
            name: "North Revenue",
            expression: "Sum(Amount)",
            dimension: "Region",
            selections: { Region: ["North"] },
            tolerancePct: 0,
          },
        ],
        anchors: [
          { name: "Data rows", kind: "rowCount", table: "Data", tolerancePct: 0 },
          { name: "Sum(Amount)", kind: "sum", field: "Amount", expression: "Sum(Amount)", tolerancePct: 0 },
        ],
      },
      null,
      2,
    ),
  );
  t.commit();
  await t.edit(
    "qlik cloud/Sales.app.qvs",
    "LOAD * INLINE [Amount, Region\n1, North];",
    "LOAD * INLINE [Amount, Region\n1, North];\nSET vXLSXfile = 'lib://DataFiles/$1.xlsx';\nLOAD * FROM '$(vXLSXfile(KPI_Structure))' (ooxml, embedded labels);",
  );
  t.commit();

  const leftoverVerifyApps = async () => {
    const apps = JSON.parse(await readFile(join(t.sim, DEMO, "apps.json"), "utf8"));
    return apps.filter((app) => String(app.name ?? "").startsWith("[Verify]"));
  };

  const parity = await t.time("verify-data KPI parity vs baseline", () =>
    t.cli("verify-data", "Sales", "--baseline-app", "app-sales-prod", "--json"),
  );
  assert.equal(parity.code, 0, parity.stdout || parity.stderr);
  assert.equal(parity.json.ok, true);
  assert.equal(parity.json.data.passed, true);
  const parityMeasure = parity.json.data.apps[0].measures[0];
  assert.equal(parityMeasure.baselineValue, 1);
  assert.equal(parityMeasure.sandboxValue, 1);
  assert.equal(parityMeasure.deltaAbs, 0);
  assert.equal(parityMeasure.deltaPct, 0);
  const scaled = parity.json.data.apps[0].measures.find((measure) => measure.name === "Scaled");
  assert.equal(scaled.sandboxValue, 1);
  const blank = parity.json.data.apps[0].measures.find((measure) => measure.name === "Blank");
  assert.equal(blank.status, "NOT_CHECKED");
  assert.match(blank.notCheckedReason ?? blank.failures.join(" ") ?? "", /CONTEXT_KPI|empty|island|context/i);
  const contextKpi = parity.json.data.apps[0].measures.find((measure) => measure.name === "Context KPI");
  assert.equal(contextKpi.status, "PASS");
  assert.equal(contextKpi.sandboxValue, 1);
  assert.match(parity.stdout, /Checked 4 \/ 5 measures, 1 not checked \(need context\)/);
  assert.match(parity.stdout, /KPI context:.*Select Range=CM/);
  assert.match(JSON.stringify(parity.json.data.apps[0].copiedVariables ?? []), /vScale/);
  const north = parity.json.data.apps[0].measures.find((measure) => measure.name === "North Revenue");
  assert.equal(north.status, "PASS");
  assert.equal(north.rows?.[0]?.sandboxValue, 1);
  assert.equal(parity.json.data.apps[0].anchors?.every((anchor) => anchor.passed), true);
  assert.match(JSON.stringify(parity.json.data.apps[0].dataFilesCopied ?? []), /KPI_Structure\.xlsx/);
  assert.doesNotMatch(JSON.stringify(parity.json.data.apps[0] ?? {}), /\$1\.xlsx/);
  assert.match(parity.stdout, /KPI_Structure\.xlsx/);
  assert.equal(parity.json.data.apps[0].sandboxCleanedUp, true);
  assert.deepEqual(await leftoverVerifyApps(), []);
  assert.match((await t.cloud("app-sales")).script, /LOAD \* INLINE/);

  await t.edit("qlik cloud/Sales.app.qvs", "// Sales", "// Sales\n// DRIFT_KPI");
  t.commit();

  const drift = await t.time("verify-data KPI drift vs baseline", () =>
    t.cli("verify-data", "Sales", "--baseline-app", "app-sales-prod", "--json"),
  );
  assert.equal(drift.code, 14, drift.stdout || drift.stderr);
  assert.equal(drift.json.ok, false);
  assert.equal(drift.json.error.exitCode, 14);
  assert.equal(drift.json.data.passed, false);
  const driftMeasure = drift.json.data.apps[0].measures[0];
  assert.equal(driftMeasure.baselineValue, 1);
  assert.equal(driftMeasure.sandboxValue, 2);
  assert.equal(driftMeasure.deltaAbs, 1);
  assert.equal(driftMeasure.deltaPct, 100);
  assert.match(driftMeasure.failures.join("\n"), /\+100\.00%/);
  assert.equal(drift.json.data.apps[0].sandboxCleanedUp, true);
  assert.deepEqual(await leftoverVerifyApps(), []);
  assert.match((await t.cloud("app-sales")).script, /LOAD \* INLINE/);
  assert.ok(!(await t.cloud("app-sales")).script.includes("DRIFT_KPI"), "verify-data must not change the live app script");

  await writeFile(
    t.path("hypersmith.verify.json"),
    JSON.stringify(
      {
        app: "Sales",
        baselineAppId: "app-sales-prod",
        reloadTimeoutSec: 30,
        measures: [{ name: "Guid", expression: "GUID_KPI", tolerancePct: 0 }],
      },
      null,
      2,
    ),
  );
  t.commit();
  const guid = await t.time("verify-data GUID object id is EVAL_ERROR", () =>
    t.cli("verify-data", "Sales", "--baseline-app", "app-sales-prod", "--json"),
  );
  assert.equal(guid.code, 14, guid.stdout || guid.stderr);
  assert.equal(guid.json.data.apps[0].measures[0].status, "EVAL_ERROR");
  assert.match(JSON.stringify(guid.json.data.apps[0].measures[0]), /e6fa1028-dc8a-49af-8699-296ea4541b9f|object id|hypercube/i);
  assert.equal(guid.json.data.apps[0].sandboxCleanedUp, true);
}

/** The list of spaces: order, counts, icons, and switching tenant. */
async function browse(t) {
  await t.launch();
  await t.time("open the view until the spaces show", () => t.row("Development").waitFor());
  const names = await t.page.getByRole("treeitem", { level: 1 }).evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")));
  const position = (name) => names.findIndex((label) => label?.startsWith(name));
  await t.row("Qlik: demo").waitFor();
  await t.row("GitHub: Not connected").waitFor();
  await t.row("Personal").waitFor();
  assert.ok(position("Qlik: demo") >= 0 && position("GitHub: Not connected") >= 0, names.join(" | "));
  assert.ok(position("Qlik: demo") < position("Personal") && position("GitHub: Not connected") < position("Personal"), names.join(" | "));
  assert.ok(position("Development") < position("Raw Data") && position("Raw Data") < position("Production"), names.join(" | "));
  assert.ok(position("Team 2") < position("Team 10"), names.join(" | "));
  await t.expand("Development");
  await t.row("Stock").waitFor();
  await t.shot("spaces");
  await t.section("Automations");
  await t.row("Nightly").waitFor();
  await t.shot("automations");

  await t.command("Hypersmith: Switch Tenant");
  await t.pick("other");
  await t.page.getByText("Tenant: other").waitFor();
  assert.equal(JSON.parse(await t.read(".hypersmith/manifest.json")).tenant.context, "other");
  assert.ok(!(await t.calls()).includes("context use other"));
  await t.shot("other-tenant");

  await t.command("Hypersmith: Switch Tenant");
  await t.page.locator(".quick-input-list [role=option]").filter({ hasText: "demo" }).hover();
  await t.page.getByRole("button", { name: "Remove Tenant" }).first().click();
  await t.dialog("Remove demo?", "Remove");
  await t.notice("Removed demo");
  assert.ok((await t.calls()).includes("context rm demo"));
}

/** An admin on a new tenant connects as themselves, and gives GitHub a client of its own, in one go. */
async function setup(t) {
  const tenant = await signInServer(t);
  await writeFile(join(t.sim, "contexts.json"), "[]");
  await t.launch();
  const list = t.page.locator(".quick-input-list");
  const dialog = t.page.locator(".monaco-dialog-box");
  const github = async () => JSON.parse(await readFile(join(t.sim, "github.json"), "utf8"));
  const connect = async () => {
    await t.page.getByText("You need to be a tenant admin").waitFor();
    await t.type(tenant);
    await t.page.getByText("Paste an API key").waitFor();
  };

  // Without a context, the view has one way to start. GitHub stays in the menu for later.
  await t.page.locator(".welcome-view").getByRole("button", { name: "Get started", exact: true }).waitFor();
  await t.shot("empty-view");
  let menu = [];
  // The editor closes an open menu when it finishes starting its extensions.
  for (let attempt = 0; attempt < 5 && menu.length === 0; attempt += 1) {
    await t.page.getByRole("button", { name: "Spaces & Apps Section" }).hover();
    await t.page.locator(".pane-header").filter({ hasText: "Spaces & Apps" }).getByRole("button", { name: /More Actions/ }).click();
    await t.page.getByRole("menuitem", { name: "Create Both", exact: true }).waitFor({ timeout: 5_000 }).catch(() => undefined);
    menu = (await t.page.getByRole("menuitem").allInnerTexts()).map((text) => text.trim()).filter((text) => /^(Get Started|Connect|Create|Set Up|Install)/.test(text));
  }
  await t.shot("menu");
  assert.deepEqual(menu, ["Get Started", "Connect Tenant"]);
  await t.page.keyboard.press("Escape");

  t.step("button Get started");
  await t.page.locator(".welcome-view").getByRole("button", { name: "Get started", exact: true }).click();
  await t.page.getByText("Tenant URL").waitFor();
  await t.type(tenant);
  await t.page.getByText("Paste an API key").waitFor();
  await t.submitApiKey(fakeApiKey(180));
  await t.page.getByText("Tenant: 127").waitFor();
  await t.page.getByText(/Click Download on an app/).waitFor();

  await writeFile(t.path("notes.txt"), "notes");
  await writeFile(t.path(".gitignore"), "private.txt\n");
  await writeFile(t.path("private.txt"), "private");
  await t.row("Development").waitFor();
  if ((await t.row("Development").getAttribute("aria-expanded")) !== "true") {
    await t.expand("Development");
  }
  await t.row("Stock").click();
  await t.notice(/Downloaded Stock/);
  await t.command("Hypersmith: Connect GitHub");

  // After the first download, GitHub setup can publish the folder.
  await dialog.waitFor();
  await t.shot("not-published");
  await t.dialog(["GitHub is not ready yet", "not connected to a repository on github.com"], "Publish to GitHub");
  await t.dialog("The GitHub CLI is not signed in", "Sign In to GitHub");
  await t.dialog("not connected to a repository on github.com", "Publish to GitHub");
  await t.page.getByText("Name of the new private repository").waitFor();
  await t.type("acme/reports");
  await dialog.waitFor();
  await t.shot("publish");
  await t.dialog(["Publish this folder to acme/reports?", "The repository is private"], "Publish as Private");
  await waitFor("the folder to be published", async () => (await github()).created?.name === "acme/reports");
  await dialog.waitFor();
  await t.shot("confirm");
  assert.ok(!(await t.calls()).some((call) => call.startsWith("oauth-client create")), "nothing before the confirmation");

  // GitHub fails after the client was created. Trying again uses the same client.
  await writeFile(join(t.sim, "github.json"), JSON.stringify({ ...(await github()), refuseSecrets: true }));
  await t.dialog(["Let GitHub deploy this repository to the tenant?", "put the deploy workflow on main"], "Set Up");
  await dialog.filter({ hasText: "GitHub is not connected yet." }).waitFor();
  const failureText = await dialog.innerText();
  assert.doesNotMatch(failureText, /HTTP|OAuth client type|team-client|Administration > OAuth|QLIK_OAUTH/);
  assert.match(failureText, /Already created|Nothing was changed/);
  assert.match(failureText, /Try GitHub Again/);
  await t.shot("github-failed");
  await writeFile(join(t.sim, "github.json"), JSON.stringify({ ...(await github()), refuseSecrets: false }));
  await t.dialog("GitHub is not connected yet.", "Try GitHub Again");
  await t.pick("Skip");
  await dialog.filter({ hasText: "GitHub can now deploy this folder" }).waitFor();
  await t.shot("done");
  await t.dialog(["GitHub can now deploy this folder to", "deploy client \"Hypersmith\"", "QLIK_TENANT_URL and QLIK_OAUTH_CLIENT_ID", "Workflow pushed to main", "Open in GitHub"], "Cancel");
  await t.page.getByText("Tenant: 127").waitFor();
  const calls = await t.calls();
  assert.deepEqual(
    calls.filter((call) => call.startsWith("oauth-client") && call.includes("create")).map((call) => call.split(" --")[0]),
    ["oauth-client create", "oauth-client client-secret create"],
    "one client, also after the retry",
  );
  assert.equal(calls.filter((call) => call.startsWith("context create")).length, 1, "only the person's own context");
  assert.ok(!calls.some((call) => call.includes("--oauth-client-id")), "the client does not get a context");
  const [client] = JSON.parse(await readFile(join(tenantFolder(t, tenant), "clients.json"), "utf8"));
  assert.equal(client.clientSecrets.length, 1, "the secret of the failed attempt is gone");
  const saved = await github();
  assert.deepEqual(Object.keys(saved.secrets), ["QLIK_OAUTH_CLIENT_SECRET"]);
  assert.equal(saved.variables.QLIK_OAUTH_CLIENT_ID, "team-client");
  assert.ok(saved.variables.QLIK_TENANT_URL);
  assert.match(saved.variables.QLIK_OAUTH_SECRET_HINT, /^team-client s/);
  assert.equal(saved.pulls.length, 0);
  assert.match(execFileSync("git", ["--git-dir", join(t.sim, "remote.git"), "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" }), /\.github\/workflows\/qlik-deploy\.yml/);

  // Without a GitHub sign-in, it goes on only when the person says so, and the end repeats it.
  await rm(join(t.sim, "github.json"));
  await writeFile(join(t.sim, "contexts.json"), "[]");
  await t.command("Hypersmith: Create Both");
  await connect();
  await t.submitApiKey(fakeApiKey(180));
  await dialog.waitFor();
  await t.shot("signed-out");
  await t.dialog(["GitHub is not ready yet", "The GitHub CLI is not signed in"], "Continue Without GitHub");
  await dialog.filter({ hasText: "but GitHub is not" }).waitFor();
  await t.shot("without-github");
  await t.dialog(["127 is connected, but GitHub is not.", "Run Connect GitHub"], "OK");

  // Connect Tenant only connects. The folder already names the tenant, so it asks only for a key.
  await writeFile(join(t.sim, "contexts.json"), "[]");
  await t.command("Hypersmith: Connect Tenant");
  await t.page.getByText("Paste an API key").waitFor();
  await t.shot("sign-in-choices");
  await t.submitApiKey(fakeApiKey(180));
  await t.page.getByText("Tenant: 127 ·").waitFor();
  assert.equal(await dialog.count(), 0);

  // A colleague who clones the folder has the binding, and no context on this computer.
  const binding = JSON.parse(await t.read(".hypersmith/manifest.json")).tenant;
  assert.deepEqual(Object.keys(binding).sort(), ["context", "url"]);
  assert.equal(binding.url, tenant);
  assert.equal(JSON.stringify(binding).includes("eyJ"), false);
  await writeFile(join(t.sim, "contexts.json"), "[]");
  await t.launch();
  await t.page.getByText("Paste an API key").waitFor();
  const prefilled = await t.page.locator(".quick-input-widget .quick-input-box input").inputValue().catch(() => "");
  assert.equal(prefilled.includes("Tenant URL"), false);
  await t.shot("cloned-folder");
  await t.submitApiKey(fakeApiKey(180));
  await t.page.getByText("Tenant: 127").waitFor();
  const restored = JSON.parse(await readFile(join(t.sim, "contexts.json"), "utf8"));
  assert.equal(restored.some((entry) => entry.name === binding.context), true);
}

/** With a tenant connected, no key is asked for, and a folder of another tenant is left alone. */
async function connected(t) {
  const tenant = await signInServer(t);
  const contexts = join(t.sim, "contexts.json");
  const other = join(t.sim, "other.eu.qlikcloud.com");
  await writeFile(join(t.sim, "github.json"), "{}");
  t.git("remote", "add", "origin", "https://github.com/acme/reports.git");
  t.git("remote", "set-url", "--push", "origin", join(t.sim, "remote.git"));
  execFileSync("git", ["init", "--bare", "-q", join(t.sim, "remote.git")]);
  await writeFile(t.path("README.md"), "apps\n");
  t.git("checkout", "-B", "main");
  t.commit();
  t.git("push", "-q", "origin", "HEAD:main");
  await t.launch();
  await t.row("Development").waitFor();
  const list = t.page.locator(".quick-input-list");
  const dialog = t.page.locator(".monaco-dialog-box");
  const changed = async () => (await t.calls()).filter((call) => / (create|rm) /.test(call));
  const github = async () => JSON.parse(await readFile(join(t.sim, "github.json"), "utf8"));

  await t.command("Hypersmith: Create Both");
  await list.getByText("Connect Another Tenant").waitFor();
  await t.shot("choose-tenant");
  await t.pick("Use the Connected Tenant (demo)");
  await list.getByText("Development").click();
  await t.page.keyboard.press("Enter");
  await t.dialog(["Let GitHub deploy this repository to the tenant?", "put the deploy workflow on main"], "Set Up");
  await t.pick("Yes, generate hypersmith.verify.json");
  await t.dialog(["GitHub can now deploy this folder to", "Workflow pushed to main", "Open in GitHub"], "Cancel");
  await t.page.getByText("Tenant: demo").waitFor();
  assert.ok(!(await t.calls()).some((call) => call.startsWith("context create")), "no key was needed");

  // The login that earlier versions shared cannot create clients. The admin's own still can.
  await useTeamContext(t, tenant);
  await t.command("Hypersmith: Refresh");
  await t.page.getByText("Tenant: 127-team").waitFor();
  await t.command("Hypersmith: Connect GitHub");
  await list.getByText("Use demo").waitFor();
  await t.shot("not-an-admin");
  await t.pick("Use demo");
  await t.dialog(["Let GitHub deploy this repository to the tenant?", "put the deploy workflow on main"], "Cancel");
  await t.page.getByText("Tenant: 127-team").waitFor();

  // The latest workflow needs no admin.
  await t.command("Hypersmith: Connect GitHub");
  await t.pick("Update Workflow Only");
  await waitFor("the workflow on main", async () => execFileSync("git", ["--git-dir", join(t.sim, "remote.git"), "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" }).includes(".github/workflows/qlik-deploy.yml"));

  // Without an admin login, paste the client ID and secret the admin sent.
  await writeFile(contexts, JSON.stringify(JSON.parse(await readFile(contexts, "utf8")).filter(({ name }) => name !== "demo")));
  await t.command("Hypersmith: Connect GitHub");
  await dialog.filter({ hasText: "Copied a request for your tenant admin" }).waitFor();
  await t.shot("paste-credentials");
  await t.dialog("Copied a request for your tenant admin", "Paste client ID and secret");
  await t.page.getByText("OAuth client ID").waitFor();
  await t.type("team-client");
  await t.page.getByText("OAuth client secret").waitFor();
  await t.type("secret-s1");
  const verifyPick = t.page.locator(".quick-input-list").getByText("Skip");
  if (await verifyPick.waitFor({ timeout: 3_000 }).then(() => true, () => false)) {
    await t.pick("Skip");
  }
  await t.notice(/GitHub can now deploy this folder/);
  await writeFile(
    contexts,
    JSON.stringify([
      ...JSON.parse(await readFile(contexts, "utf8")),
      { name: "127", server: tenant, current: false },
    ]),
  );

  // The repository has the secrets of another tenant's client.
  await writeFile(join(t.sim, "github.json"), JSON.stringify({ ...(await github()), variables: { QLIK_OAUTH_SECRET_HINT: "elsewhere s1" } }));
  const before = [await changed(), await github()];
  await t.command("Hypersmith: Connect GitHub");
  await t.pick("Use 127");
  await dialog.waitFor();
  await t.shot("wrong-repository");
  await t.dialog(["This folder belongs to another tenant", "acme/reports already has Qlik secrets", "delete its secrets"], "Cancel");

  // Create Both also moves the person from the shared login to their own.
  await t.command("Hypersmith: Create Both");
  await t.pick("Use the Connected Tenant (127-team)");
  await t.pick("Use 127");
  await t.dialog("acme/reports already has Qlik secrets", "Continue Without GitHub");
  await t.dialog("127 is connected, but GitHub is not.", "OK");

  // The folder's apps come from this tenant, and the person connects a new one.
  assert.equal((await t.cli("unbuild", "app-stock", "--json")).code, 0);
  await t.command("Hypersmith: Create Both");
  await t.pick("Connect Another Tenant");
  await t.page.getByText("You need to be a tenant admin").waitFor();
  await t.type("https://new.eu.qlikcloud.com");
  await dialog.waitFor();
  await t.shot("wrong-folder");
  await t.dialog(["This folder belongs to another tenant", new URL(tenant).host, "not from new.eu.qlikcloud.com"], "Cancel");
  await writeFile(contexts, JSON.stringify([{ name: "other", server: "https://other.eu.qlikcloud.com", current: true }]));
  await t.command("Hypersmith: Connect GitHub");
  await t.dialog("This folder belongs to another tenant", "Cancel");
  assert.ok(!existsSync(join(other, "clients.json")), "nothing was created in the other tenant");
  assert.deepEqual([(await changed()).filter((call) => !call.startsWith("app ")), await github()], before);
}

/** Someone who still has the login that earlier versions shared switches to their own. */
async function yourself(t) {
  const tenant = await signInServer(t);
  const contexts = join(t.sim, "contexts.json");
  const folder = tenantFolder(t, tenant);
  await useTeamContext(t, tenant);
  await writeFile(contexts, JSON.stringify(JSON.parse(await readFile(contexts, "utf8")).filter(({ name }) => name !== "demo")));
  assert.equal((await t.cli("unbuild", "app-stock", "--json")).code, 0);
  // The sandbox of an earlier test belongs to the bot user.
  assert.equal((await t.cli("sandbox", "app-stock", "--no-reload", "--json")).code, 0);
  const sandboxOf = async () => JSON.parse(await t.read(".hypersmith/manifest.json")).apps[0].sandboxAppId;
  const owner = async (id) => JSON.parse(await readFile(join(folder, "apps.json"), "utf8")).find((app) => app.id === id).ownerId;
  const botSandbox = await sandboxOf();
  assert.equal(await owner(botSandbox), "bot-1");

  await t.launch();
  await t.page.getByText("Tenant: 127-team").waitFor();
  await t.expand("Development");
  await waitFor("the row to say Draft or Published", async () => /Draft|Published/.test(await t.row("Stock").innerText()));
  const test = "Test in Personal Sandbox (Build & Reload)";
  const before = (await t.calls()).filter((call) => call.startsWith("app create")).length;
  await t.menu("Stock", test);
  await t.dialog("Connect as yourself to test this app.", "Cancel");
  assert.equal((await t.calls()).filter((call) => call.startsWith("app create")).length, before, "Cancel creates nothing");

  await t.menu("Stock", test);
  await t.page.locator(".monaco-dialog-box").waitFor();
  await t.shot("connect-as-yourself");
  await t.dialog(["nobody can open it", "your personal space"], "Connect as Yourself");
  await t.page.getByText("Paste an API key").waitFor();
  await t.submitApiKey(fakeApiKey(180));
  await t.notice("Sandbox [Sandbox] Stock reloaded (SUCCEEDED)");
  await t.page.getByText("Tenant: 127 ·").waitFor();
  await t.shot("own-sandbox");
  assert.notEqual(await sandboxOf(), botSandbox);
  assert.equal(await owner(await sandboxOf()), "user-1");

  // The list of tenants offers the switch too, now with the login that is on this computer.
  await t.command("Hypersmith: Switch Tenant");
  await t.pick("127-team");
  await t.page.getByText("Tenant: 127-team").waitFor();
  await t.command("Hypersmith: Switch Tenant");
  await t.page.locator(".quick-input-list").getByText("Connect as Yourself").waitFor();
  await t.shot("switch-tenant");
  await t.page.locator(".quick-input-list [role=option]").filter({ hasText: "Connect as Yourself" }).click();
  await t.pick("Use 127");
  await t.page.getByText("Tenant: 127 ·").waitFor();

  // A client that is in no space gets an explanation.
  await writeFile(contexts, "[]");
  await writeFile(join(folder, "spaces.json"), "[]");
  {
    const manifestPath = t.path(".hypersmith/manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    delete manifest.tenant;
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  await t.command("Hypersmith: Connect Tenant");
  await t.page.getByText("Tenant URL").waitFor();
  await t.page.locator(".quick-input-widget .quick-input-box input").fill(tenant);
  await t.page.getByRole("button", { name: "Advanced" }).click();
  await t.page.getByText("OAuth client ID").waitFor();
  await t.type("team-client");
  await t.page.getByText("OAuth client secret").waitFor();
  await t.type("secret-s1");
  await t.page.locator(".monaco-dialog-box").waitFor();
  await t.shot("no-spaces");
  await t.dialog(["it cannot see any spaces", "Professional license"], "OK");
}

/** Makes the login active that earlier versions let a whole team share. */
async function useTeamContext(t, server) {
  const file = join(t.sim, "contexts.json");
  const others = JSON.parse(await readFile(file, "utf8")).map((entry) => ({ ...entry, current: false }));
  await writeFile(file, JSON.stringify([...others, { name: "127-team", server, clientId: "team-client", current: true }]));
  t.step("the shared login of an earlier version is active");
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
    await t.notice(/Downloaded Stock\. Edit a measure, then Test in dev.*Left out 1 private sheet: My scratch\./);
  });
  await waitFor("the row to say Draft or Published", async () => /Draft|Published/.test(await t.row("Stock").innerText()));
  await t.shot("downloaded");
  assert.ok(existsSync(t.path("apps/Stock/src/objects/sheet-1.json")));
  assert.ok(!existsSync(t.path("apps/Stock/src/objects/sheet-3.json")), "a private sheet stays out of the files");
  t.commit();

  // The list refreshes half a second after a download. See the feature's gotchas.
  await t.page.waitForTimeout(1500);
  await t.menu("Stock", "Open Inspector");
  await t.page.getByRole("tab", { name: "Inspector: Stock" }).waitFor();
  const inspector = t.page.frameLocator("iframe.webview.ready").frameLocator("#active-frame");
  await inspector.getByText("Revenue").first().waitFor();
  await t.shot("inspector");

  await t.edit("apps/Stock/src/measures.json", "Sum(Amount)", "Sum(Mine)");
  await t.page.waitForTimeout(1000);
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
  await waitFor("the row to say Draft or Published", async () => /Draft|Published/.test(await t.row("Sales").innerText()));

  await t.edit("apps/Sales/src/measures.json", "Sum(Amount)", "Sum(Amount) * 2");
  await t.page.waitForTimeout(1000);
  await t.button("Sales", "Test in dev");
  await t.dialog(["Test in dev Sales to demo?", "Revenue"], "Cancel");
  assert.ok(!(await t.calls()).some((call) => call.startsWith("app build")), "Cancel must not build");
  await t.button("Sales", "Test in dev");
  await t.time("build after the confirmation", async () => {
    await t.dialog("Test in dev Sales to demo?", "Build");
    await t.notice("Tested Sales in demo");
  });
  assert.match(JSON.stringify(await t.cloud("app-sales")), /Sum\(Amount\) \* 2/);
  await t.shot("built");

  await t.editCloud("app-sales", (content) => {
    content.objects["sheet-1"].qProperty.qMetaDef.title = "Theirs";
  });
  await t.edit("apps/Sales/src/objects/sheet-1.json", "Sales overview", "Mine");
  await t.page.waitForTimeout(1000);
  await t.button("Sales", "Test in dev");
  await t.dialog("Changed in the cloud since your last download", "Cancel");
  assert.match(JSON.stringify(await t.cloud("app-sales")), /Theirs/);

  await t.edit("qlik cloud/Sales.app.qvs", "LOAD *", "LOAD Amount");
  await t.page.waitForTimeout(1000);
  await t.menu("Sales", "Update Load Script");
  await t.dialog("Send the load script to Sales in demo?", "Send");
  await t.notice("Sent the load script");
  assert.match((await t.cloud("app-sales")).script, /LOAD Amount/);

  await t.command("Hypersmith: Compare with Cloud");
  await t.pick("Sales");
  await t.page.getByText("local and cloud differences").waitFor();
  await t.shot("compare");
  await t.page.keyboard.press("Escape");

  // The folder belongs to demo, so another tenant gets a question first.
  await t.cli("contexts", "use", "other");
  await t.button("Sales", "Test in dev");
  await t.dialog(["This folder belongs to another tenant", DEMO], "Cancel");
  await t.shot("after-tenant-warning");
}

/** Build and reload a personal copy, then a reload that fails. */
async function sandbox(t) {
  assert.equal((await t.cli("unbuild", "app-stock", "--json")).code, 0);
  t.commit();
  await t.launch();
  await t.expand("Development");
  await waitFor("the row to say Draft or Published", async () => /Draft|Published/.test(await t.row("Stock").innerText()));
  await t.menu("Stock", "Test in Personal Sandbox (Build & Reload)");
  await t.notice("Sandbox [Sandbox] Stock reloaded (SUCCEEDED)");
  await t.shot("sandbox");
  const { sandboxAppId } = JSON.parse(await t.read(".hypersmith/manifest.json")).apps[0];
  assert.match((await t.cloud(sandboxAppId)).script, /^\/\/ Stock/);
  assert.equal(Object.keys((await t.cloud(sandboxAppId)).objects).length, 2);

  // Only the private sheets are offered.
  await t.menu("Stock", "Publish Sheet");
  const sheets = t.page.locator(".quick-input-list");
  await sheets.getByText("My scratch").waitFor();
  await t.shot("publish-sheet");
  assert.ok(!(await sheets.innerText()).includes("overview"));
  await sheets.getByText("My scratch").click();
  await t.page.keyboard.press("Enter");
  await t.notice("Published My scratch");
  assert.equal((await t.cloud("app-stock")).objects["sheet-3"].published, true);

  await t.editCloud("app-stock", (content) => {
    content.script = "FAIL_RELOAD";
  });
  await t.menu("Stock", "Reload App");
  await t.page.getByRole("button", { name: "Show Log" }).click();
  await t.page.getByText("FAIL_RELOAD is not a statement").first().waitFor();
  await t.shot("failed-reload-log");
}

/**
 * A new colleague: empty home, no qlik-cli, packaged vsix. Records how many
 * actions and prompts it takes to reach the first Test in dev, and which dead ends remain.
 */
async function firstRun(t) {
  const baseline = JSON.parse(await readFile(join(scripts, "../first-run-baseline.json"), "utf8"));
  const deadEnds = [];
  const metrics = { steps: 0, prompts: 0, stepsAfterCli: 0, promptsAfterCli: 0, msToFirstBuild: 0, deadEnds };
  t.firstRun = metrics;
  const step = (afterCli) => {
    metrics.steps += 1;
    if (afterCli) {
      metrics.stepsAfterCli += 1;
    }
  };
  const prompt = (afterCli) => {
    metrics.prompts += 1;
    if (afterCli) {
      metrics.promptsAfterCli += 1;
    }
  };

  await writeFile(join(t.sim, "contexts.json"), "[]");
  await t.launch();
  step(false);
  await t.page.getByText("qlik-cli was not found").waitFor();
  await t.page.locator(".welcome-view").getByRole("button", { name: "Install qlik-cli", exact: true }).waitFor();
  assert.equal(await t.page.locator(".welcome-view").getByRole("button", { name: "Set CLI Path" }).count(), 0, "missing-CLI view must offer Install qlik-cli as the only button");
  await t.shot("missing-cli");
  assert.equal(await cliOnPath(t.env.PATH), false, "first-run must start with no qlik-cli on PATH");

  await t.command("Hypersmith: Connect Tenant");
  step(false);
  // The welcome view already has Install qlik-cli, so wait for the command prompt itself.
  const missingCliPrompt = t.page
    .locator(".notifications-toasts .notification-list-item, .monaco-dialog-box")
    .filter({ hasText: /qlik-cli was not found/ });
  const refused = await missingCliPrompt
    .first()
    .waitFor({ timeout: 5_000 })
    .then(() => true, () => false);
  const askedWithoutCli = !refused && (await t.page.getByText("Tenant URL").count()) > 0;
  if (askedWithoutCli) {
    prompt(false);
    deadEnds.push("connect-asks-for-key-without-cli");
    await t.page.keyboard.press("Escape");
    t.step("Connect Tenant asked for a tenant even though qlik-cli is missing");
  } else {
    assert.ok(refused, "Connect Tenant must say that qlik-cli is missing");
    await missingCliPrompt.getByRole("button", { name: "Install qlik-cli" }).waitFor({ timeout: 5_000 });
    t.step("Connect Tenant refused to start without qlik-cli");
    await t.page.keyboard.press("Escape");
  }
  await t.shot("connect-without-cli");

  t.useSimulatedCli();
  await t.launch();
  const afterCliStarted = Date.now();
  step(true);
  await t.page.locator(".welcome-view").getByRole("button", { name: "Get started", exact: true }).waitFor();
  await t.shot("empty-view");

  await t.page.locator(".welcome-view").getByRole("button", { name: "Get started", exact: true }).click();
  step(true);
  t.step("button Get started");
  const methodVisible = await t.page.locator(".quick-input-list").getByText("Personal API Key").waitFor({ timeout: 2_000 }).then(() => true, () => false);
  if (methodVisible) {
    prompt(true);
    await t.pick("Personal API Key");
    step(true);
  }
  await t.page.getByText("Tenant URL").waitFor();
  prompt(true);
  await t.type(`https://${DEMO}`);
  step(true);
  await t.page.getByText("Paste an API key").waitFor();
  await t.dismissOpenExternal();
  await t.page.evaluate((key) => navigator.clipboard.writeText(key), fakeApiKey(180));
  t.step("copy a Qlik API key");
  await t.dismissOpenExternal();
  await t.page.getByRole("button", { name: "Use copied key" }).click();
  step(true);
  await t.page.getByText("Tenant: demo").waitFor();
  await t.page.getByText(/Click Download on an app/).waitFor();
  assert.equal(
    await t.page.locator(".notifications-toasts .notification-list-item-message").filter({ hasText: "Expand a space" }).count(),
    0,
    "after connect the hint must not say Expand a space",
  );
  await t.shot("connected");

  await waitFor("a space to expand after connect", async () => (await t.page.locator("[role=treeitem][aria-expanded=true]").count()) > 0, 8_000).catch(() => undefined);
  const development = t.row("Development");
  const expanded = (await development.getAttribute("aria-expanded")) === "true";
  if (!expanded) {
    deadEnds.push("spaces-stay-collapsed-after-connect");
    await t.expand("Development");
    step(true);
  }
  await t.row("Stock").waitFor();
  const salesRows = t.page.getByRole("treeitem").filter({ hasText: /^Sales/ });
  if ((await salesRows.count()) >= 2) {
    const salesText = await salesRows.allInnerTexts();
    assert.ok(
      salesText.every((text) => /Download|local/.test(text)) && new Set(salesText.map((text) => text.trim())).size === salesText.length,
      `duplicate Sales rows must be told apart, saw ${salesText.join(" | ")}`,
    );
  }
  const downloadLabel = (await t.row("Stock").innerText()).includes("Download");
  const downloadVisible = await t.row("Stock").getByRole("button", { name: "Download App" }).isVisible().catch(() => false);
  if (!downloadLabel && !downloadVisible) {
    deadEnds.push("download-hidden-until-hover");
  }
  if (downloadLabel) {
    await t.row("Stock").click();
    t.step("Stock: click the row to download");
  } else {
    await t.button("Stock", "Download App");
  }
  step(true);
  await t.notice(/Downloaded Stock/);
  await waitFor("the row to say Draft or Published", async () => /Draft|Published/.test(await t.row("Stock").innerText()));
  const downloadToasts = t.page.locator(".notifications-toasts .notification-list-item");
  assert.ok((await downloadToasts.count()) <= 1, `after download expected at most 1 toast, saw ${await downloadToasts.count()}`);
  assert.equal(
    await t.page.locator(".notifications-toasts").getByRole("button", { name: "Connect GitHub" }).count(),
    0,
    "GitHub setup must wait until after the first Test in dev",
  );
  await t.shot("downloaded");

  const measures = "apps/Stock/src/measures.json";
  const opened = await t.page.getByRole("tab", { name: /measures\.json/ }).count();
  if (opened === 0) {
    deadEnds.push("download-does-not-open-files");
    await t.page.keyboard.press("Control+P");
    prompt(true);
    await t.page.locator(".quick-input-widget .quick-input-box input").fill(measures);
    const fileHit = t.page.locator(".quick-input-list [role=option]").filter({ hasText: "measures.json" }).first();
    await fileHit.waitFor();
    await fileHit.click();
    step(true);
    t.step(`open ${measures}`);
    await t.page.getByRole("tab", { name: /measures\.json/ }).waitFor();
  }

  await t.button("Stock", "Test in dev");
  t.step("probe Test in dev with no edits");
  const noEdits = t.page.locator(".notifications-toasts .notification-list-item-message").filter({ hasText: "Nothing to test for Stock" });
  const noEditsShown = await noEdits.first().waitFor({ timeout: 8_000 }).then(() => true, () => false);
  if (noEditsShown) {
    const openFiles = await t.page.getByRole("button", { name: "Open Files" }).count();
    if (openFiles === 0) {
      deadEnds.push("safe-build-no-edits-no-open-files");
    } else {
      await t.page.keyboard.press("Escape");
    }
    t.step("Test in dev with no edits");
    await t.shot("no-edits");
  } else if (await t.page.locator(".monaco-dialog-box").count()) {
    await t.page.locator(".monaco-dialog-box").getByRole("button", { name: "Cancel", exact: true }).click();
  }

  await t.edit(measures, "Sum(Amount)", "Sum(Amount) * 2");
  step(true);
  await t.page.waitForTimeout(1000);
  await t.button("Stock", "Test in dev");
  step(true);
  prompt(true);
  const buildDialog = t.page.locator(".monaco-dialog-box");
  await buildDialog.waitFor();
  const buildButtons = (await buildDialog.getByRole("button").allInnerTexts()).map((text) => text.trim()).filter(Boolean);
  const primary = buildButtons.at(-1);
  assert.equal(primary, "Build", `Test in dev primary button must be Build, saw ${buildButtons.join(", ")}`);
  await t.dialog("Test in dev Stock to demo?", "Build");
  step(true);
  await t.notice("Tested Stock in demo");
  metrics.msToFirstBuild = Date.now() - afterCliStarted;
  t.timings.msToFirstBuild = metrics.msToFirstBuild;
  await t.shot("built");
  assert.match(JSON.stringify(await t.cloud("app-stock")), /Sum\(Amount\) \* 2/);

  const verifyMissing = await t.cli("verify-data", "--json");
  if (verifyMissing.code !== 0 && !/verify-data init|Set Up Data Checks/i.test(`${verifyMissing.stdout}${verifyMissing.stderr}`)) {
    deadEnds.push("verify-data-missing-config-no-next-action");
  }
  await t.command("Hypersmith: Set Up Data Checks");
  await t.page.getByRole("tab", { name: /verify\.json/ }).waitFor({ timeout: 20_000 });
  await t.page.getByRole("button", { name: "Run data checks" }).waitFor({ timeout: 5_000 });
  await t.page.getByRole("button", { name: "Run data checks" }).click();
  t.step("Set Up Data Checks wrote hypersmith.verify.json and offered Run data checks");
  const checksDone = await Promise.race([
    t.page.locator(".notifications-toasts .notification-list-item-message").filter({ hasText: /Data checks (passed|failed)/ }).first().waitFor({ timeout: 60_000 }).then(() => true, () => false),
  ]);
  assert.ok(checksDone, "Run data checks must finish with a pass or fail message");

  metrics.deadEnds = deadEnds;
  t.step(`first-run metrics: ${JSON.stringify(metrics)}`);
  await writeFile(join(t.evidence, "first-run.json"), `${JSON.stringify({ metrics, baseline }, null, 2)}\n`);

  const gate = baseline.gate;
  assert.ok(metrics.stepsAfterCli <= gate.maxStepsAfterCli, `steps after qlik-cli ${metrics.stepsAfterCli} > ${gate.maxStepsAfterCli}`);
  assert.ok(metrics.promptsAfterCli <= gate.maxPromptsAfterCli, `prompts after qlik-cli ${metrics.promptsAfterCli} > ${gate.maxPromptsAfterCli}`);
  assert.ok(metrics.deadEnds.length <= gate.maxDeadEnds, `deadEnds ${metrics.deadEnds.length} > ${gate.maxDeadEnds}: ${metrics.deadEnds.join(", ")}`);
  assert.ok(metrics.msToFirstBuild <= gate.maxMsToFirstBuild, `msToFirstBuild ${metrics.msToFirstBuild} > ${gate.maxMsToFirstBuild}`);
}

function redactEvidence(text) {
  return text
    .replace(/--api-key(?:\s+|",\s*")\S+/g, (match) => match.replace(/\S+$/, "***"))
    .replace(/--oauth-client-secret(?:\s+|",\s*")\S+/g, (match) => match.replace(/\S+$/, "***"))
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "***");
}

function fakeApiKey(days) {
  return qlikApiKeyJwt({ exp: Math.floor(Date.now() / 1000) + days * 86_400 });
}

function pathWithoutQlik(pathValue) {
  return (pathValue ?? "")
    .split(delimiter)
    .filter((directory) => directory && !existsSync(join(directory, "qlik")) && !existsSync(join(directory, "qlik.exe")) && !existsSync(join(directory, "qlik.cmd")))
    .join(delimiter);
}

async function cliOnPath(pathValue) {
  return pathValue.split(delimiter).some((directory) => directory && (existsSync(join(directory, "qlik")) || existsSync(join(directory, "qlik.exe"))));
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
