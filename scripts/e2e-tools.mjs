import { execFileSync } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

export const CODE_SERVER_VERSION = "4.151.0";
export const PLAYWRIGHT_VERSION = "1.66.1";

const PLATFORM_MAP = {
  linux: "linux",
  darwin: "macos",
};

const ARCH_MAP = {
  x64: "amd64",
  arm64: "arm64",
};

export function getToolPaths(env = process.env) {
  const osName = PLATFORM_MAP[process.platform];
  const archName = ARCH_MAP[process.arch];
  if (!osName || !archName) {
    throw new Error(`Unsupported platform/arch for automated E2E tool setup: ${process.platform}/${process.arch}`);
  }
  const cacheRoot = resolve(env.QLIK_FORGE_E2E_CACHE || join(homedir(), ".cache", "qlik-forge-e2e"));
  const codeServerDir = join(cacheRoot, `code-server-${CODE_SERVER_VERSION}-${osName}-${archName}`);
  const codeServerBin = join(codeServerDir, "bin", "code-server");
  const playwrightDir = join(cacheRoot, `playwright-${PLAYWRIGHT_VERSION}`);
  const playwrightNodePath = join(playwrightDir, "node_modules");
  const browsersDir = join(cacheRoot, `ms-playwright-${PLAYWRIGHT_VERSION}`);
  const codeServerUrl = `https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server-${CODE_SERVER_VERSION}-${osName}-${archName}.tar.gz`;
  return {
    osName,
    archName,
    cacheRoot,
    codeServerDir,
    codeServerBin,
    codeServerUrl,
    playwrightDir,
    playwrightNodePath,
    browsersDir,
  };
}

/**
 * Merges cached E2E tool paths into an environment object without overriding
 * explicit user settings (CODE_SERVER, PLAYWRIGHT_BROWSERS_PATH, NODE_PATH).
 */
export function resolveToolEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  let paths;
  try {
    paths = getToolPaths(baseEnv);
  } catch {
    return env;
  }

  if (!env.CODE_SERVER && existsSync(paths.codeServerBin)) {
    env.CODE_SERVER = paths.codeServerBin;
  }
  if (existsSync(join(paths.playwrightNodePath, "playwright", "package.json"))) {
    const existing = (env.NODE_PATH ?? "").split(delimiter).filter(Boolean);
    if (!existing.includes(paths.playwrightNodePath)) {
      env.NODE_PATH = [...existing, paths.playwrightNodePath].join(delimiter);
    }
  }
  if (!env.PLAYWRIGHT_BROWSERS_PATH && existsSync(paths.browsersDir)) {
    env.PLAYWRIGHT_BROWSERS_PATH = paths.browsersDir;
  }
  return env;
}

async function downloadFile(url, destination) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status} ${response.statusText}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
}

async function ensureCodeServer(paths) {
  if (existsSync(paths.codeServerBin)) {
    console.log(`code-server v${CODE_SERVER_VERSION} already cached at ${paths.codeServerDir}`);
    return;
  }
  await mkdir(paths.cacheRoot, { recursive: true });
  const stage = await mkdtemp(join(paths.cacheRoot, ".code-server-stage-"));
  const archive = join(stage, "code-server.tar.gz");
  const extractDir = join(stage, "extracted");
  try {
    console.log(`Downloading code-server v${CODE_SERVER_VERSION} (${paths.osName}-${paths.archName})...`);
    await downloadFile(paths.codeServerUrl, archive);
    await mkdir(extractDir, { recursive: true });
    execFileSync("tar", ["-xzf", archive, "--strip-components=1", "-C", extractDir], { stdio: "inherit" });
    await rm(paths.codeServerDir, { recursive: true, force: true });
    await rename(extractDir, paths.codeServerDir);
    console.log(`Installed code-server v${CODE_SERVER_VERSION} to ${paths.codeServerDir}`);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

function getChromiumPath(paths) {
  const pkg = join(paths.playwrightNodePath, "playwright", "package.json");
  if (!existsSync(pkg)) {
    return undefined;
  }
  const previous = process.env.PLAYWRIGHT_BROWSERS_PATH;
  process.env.PLAYWRIGHT_BROWSERS_PATH = paths.browsersDir;
  try {
    const require = createRequire(import.meta.url);
    const pw = require(require.resolve("playwright", { paths: [paths.playwrightNodePath] }));
    const executable = pw.chromium.executablePath();
    return existsSync(executable) ? executable : undefined;
  } catch {
    return undefined;
  } finally {
    if (previous === undefined) {
      delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    } else {
      process.env.PLAYWRIGHT_BROWSERS_PATH = previous;
    }
  }
}

function hasMissingLinuxSharedLibs(binaryPath) {
  if (!binaryPath || process.platform !== "linux") {
    return false;
  }
  try {
    const output = execFileSync("ldd", [binaryPath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return output.includes("not found");
  } catch {
    return true;
  }
}

async function ensurePlaywright(paths, { withDeps = false } = {}) {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const pkg = join(paths.playwrightNodePath, "playwright", "package.json");
  if (!existsSync(pkg)) {
    await mkdir(paths.playwrightDir, { recursive: true });
    await writeFile(join(paths.playwrightDir, "package.json"), JSON.stringify({ private: true }, null, 2));
    console.log(`Installing playwright@${PLAYWRIGHT_VERSION} into ${paths.playwrightDir}...`);
    execFileSync(
      npm,
      ["install", "--prefix", paths.playwrightDir, "--no-save", "--no-audit", "--no-fund", `playwright@${PLAYWRIGHT_VERSION}`],
      { stdio: "inherit" },
    );
  } else {
    console.log(`playwright@${PLAYWRIGHT_VERSION} already cached at ${paths.playwrightDir}`);
  }

  const pwBin = join(paths.playwrightNodePath, ".bin", process.platform === "win32" ? "playwright.cmd" : "playwright");
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: paths.browsersDir };

  let chromiumPath = getChromiumPath(paths);
  if (!chromiumPath) {
    await mkdir(paths.browsersDir, { recursive: true });
    console.log(`Installing Playwright Chromium into ${paths.browsersDir}...`);
    execFileSync(pwBin, ["install", "chromium"], { env, stdio: "inherit" });
    chromiumPath = getChromiumPath(paths);
  } else {
    console.log(`Playwright Chromium already cached at ${paths.browsersDir}`);
  }

  if (withDeps && process.platform === "linux") {
    if (hasMissingLinuxSharedLibs(chromiumPath)) {
      console.log("Installing missing Playwright Chromium system dependencies...");
      execFileSync(pwBin, ["install-deps", "chromium"], { env, stdio: "inherit" });
    } else {
      console.log("Playwright Chromium system dependencies already satisfied.");
    }
  }
}

function printGithubOutputs(paths) {
  const outputs = [
    `code_server_version=${CODE_SERVER_VERSION}`,
    `playwright_version=${PLAYWRIGHT_VERSION}`,
    `cache_root=${paths.cacheRoot}`,
    `code_server_dir=${paths.codeServerDir}`,
    `playwright_dir=${paths.playwrightDir}`,
    `browsers_dir=${paths.browsersDir}`,
    `code_server_cache_key=e2e-code-server-${paths.osName}-${paths.archName}-${CODE_SERVER_VERSION}`,
    `playwright_cache_key=e2e-playwright-${paths.osName}-${paths.archName}-${PLAYWRIGHT_VERSION}`,
  ];
  for (const line of outputs) {
    console.log(line);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command = "install", ...rest] = process.argv.slice(2);
  const paths = getToolPaths();
  if (command === "install") {
    const withDeps = rest.includes("--with-deps");
    await ensureCodeServer(paths);
    await ensurePlaywright(paths, { withDeps });
  } else if (command === "github-outputs") {
    printGithubOutputs(paths);
  } else {
    console.error("Usage: node scripts/e2e-tools.mjs install [--with-deps] | github-outputs");
    process.exitCode = 2;
  }
}
