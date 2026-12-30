#!/usr/bin/env node
// Runs the simulated E2E verification harness with discovered/cached tools and
// writes a Markdown scorecard to <evidence>/summary.md and $GITHUB_STEP_SUMMARY.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveToolEnv } from "./e2e-tools.mjs";
import { formatScorecard } from "./eval-e2e-summary.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsDir, "..");
const verifyScript = join(repoRoot, ".claude", "skills", "verify-hypersmith", "scripts", "verify.mjs");

function parseFlag(argv, flag) {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === flag && index + 1 < argv.length) {
      return argv[index + 1];
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

function normalizeArgs(rawArgs) {
  const args = [...rawArgs];
  const isDoctor = args[0] === "doctor";
  if (!isDoctor && args[0] !== "run") {
    args.unshift("run");
  }
  const hasEvidence = Boolean(parseFlag(args, "--evidence"));
  const evidenceDir = resolve(
    parseFlag(args, "--evidence") ||
      process.env.HYPERSMITH_E2E_EVIDENCE ||
      join(tmpdir(), "verify-hypersmith-evidence"),
  );
  if (!hasEvidence && !isDoctor) {
    args.push("--evidence", evidenceDir);
  }
  return {
    args,
    isDoctor,
    evidenceDir,
    latencyMs: parseFlag(args, "--latency") ?? "150",
  };
}

function runVerify(args, env) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [verifyScript, ...args], {
      cwd: repoRoot,
      env,
      stdio: "inherit",
    });
    child.once("error", fail);
    child.once("exit", (code, signal) => {
      if (signal) {
        done(1);
      } else {
        done(code ?? 1);
      }
    });
  });
}

async function readStepTails(evidenceDir, results) {
  const tails = {};
  for (const entry of results) {
    if (entry.passed) {
      continue;
    }
    const stepsFile = join(evidenceDir, entry.name, "steps.txt");
    if (!existsSync(stepsFile)) {
      continue;
    }
    const lines = (await readFile(stepsFile, "utf8")).trimEnd().split(/\r?\n/);
    tails[entry.name] = lines.slice(-40).join("\n");
  }
  return tails;
}

const { args, isDoctor, evidenceDir, latencyMs } = normalizeArgs(process.argv.slice(2));
const toolEnv = resolveToolEnv(process.env);
const started = Date.now();
const exitCode = await runVerify(args, toolEnv);
const wallSeconds = (Date.now() - started) / 1000;

if (!isDoctor) {
  let results = [];
  const resultsFile = join(evidenceDir, "results.json");
  if (existsSync(resultsFile)) {
    try {
      results = JSON.parse(await readFile(resultsFile, "utf8"));
    } catch {
      results = [];
    }
  }
  const stepTails = await readStepTails(evidenceDir, results);
  const scorecard = formatScorecard(results, { wallSeconds, latencyMs, stepTails });
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(join(evidenceDir, "summary.md"), scorecard, "utf8");
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, scorecard, "utf8");
  }
  console.log(`\nScorecard written to ${join(evidenceDir, "summary.md")}`);
}

process.exitCode = exitCode;
