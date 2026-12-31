# Project goals

How this repository and each subsystem measure success. "Done" is a number an agent can check.

Local commands were run on Hypersmith 0.21.1 from the repository root on Node 24 after `npm ci --no-audit --no-fund`, on the `cursor/verify-data-kpi-context-1bb0` branch. GitHub numbers were refreshed on 2026-12-29 after `eval: simulated verify-data KPI journey (#58)` landed on `main` at `7980721` (0 issues).

A current value of `not measurable yet` means this checkout cannot produce the number. The cell says what would make it measurable. Do not invent a substitute.

The owner's aim is a software factory colleagues drive from Google Chat: agents pick up requests, open pull requests, and the owner merges. Factory rows below use GitHub, which is what this repository records today.

## Goals

| Subsystem | Metric | How to measure | Current | Target |
| --- | --- | --- | --- | --- |
| Whole project | CI jobs green on `main` | GitHub check runs on `main`: `test and package (node 20)`, `typecheck, lint, audit and test (node 24)`, `e2e eval (10 journeys)` in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | 3/3 success on `7980721` ([CI run](https://github.com/KarlRikardLarsson/qlik-forge/actions/runs/52476086200)) | 3/3 success |
| Whole project | Unit tests passing | `npm test` | 380/380 tests, 41/41 files, 0 failed | 0 failed; every test passes |
| Whole project | Typecheck | `npm run typecheck` | exit 0 | exit 0 |
| Whole project | Lint warnings | `npm run lint` (`eslint src test --max-warnings=0`) | exit 0, 0 warnings | exit 0, 0 warnings |
| VS Code extension | Contributed commands registered, with no orphan registrations | `npx vitest run test/extension-manifest.test.ts` (reads `package.json` `contributes.commands` and `registerCommands`) | 29 commands in the manifest; test passed as part of `npm test` | test passes; every contributed command is registered |
| VS Code extension | Packaged extension journeys that drive the editor | `npm run eval:e2e` journeys `browse`, `setup`, `connected`, `yourself`, `download`, `build`, `sandbox`, `first-run` (CI job `e2e eval (10 journeys)`) | 7/7 of those journeys passed in the local 9/9 run | 8/8 pass |
| Agent CLI | `hypersmith --help` exit code | `npm run compile && node dist/cli.js --help` | exit 0 | exit 0 |
| Agent CLI | Unknown-command exit code | `node dist/cli.js not-a-command` | exit 2 (`Unknown command: not-a-command`) | exit 2 |
| Agent CLI | Guardrail exit codes 0–14 covered | `npx vitest run test/exit-codes.test.ts test/hypersmith-cli.test.ts test/check.test.ts test/compare-cloud.test.ts test/verify-data-e2e.test.ts test/personal-sandbox.test.ts` | tests passed as part of `npm test`; `src/cli/exitCodes.ts` defines 0–14 | those tests pass; documented codes stay 0–14 |
| Agent CLI | Simulated CLI journey | `npm run eval:e2e -- cli` | PASS (34.0s in the local 9/9 run) | PASS |
| Safe Build / deploy | Safe Build unit tests | `npx vitest run test/safe-build-reload.test.ts test/preflight.test.ts` | passed as part of `npm test` | those tests pass |
| Safe Build / deploy | Simulated Safe Build journey | `npm run eval:e2e -- build` | PASS (43.2s in the local 9/9 run) | PASS |
| Safe Build / deploy | Live Safe Build or deploy against a real Qlik Cloud tenant | A job that runs Safe Build or the generated deploy workflow with real `QLIK_*` secrets and records success/fail | not measurable yet here: this environment has no Qlik tenant or secrets. Make it measurable with a CI job in an app repository's generated `qlik-deploy.yml` (or a scheduled job) that records deploy success | job exists and reports a pass rate; target 100% of deploys on `main` succeed |
| Generated GitHub deploy workflow | Generator and local workflow-step tests | `npx vitest run test/github-deploy-workflow.test.ts test/deploy-workflow-run.test.ts test/deploy-setup.test.ts` | passed as part of `npm test` | those tests pass |
| Generated GitHub deploy workflow | Live `qlik-deploy.yml` runs on GitHub | GitHub Actions on an app repository that merged the generated workflow | not measurable yet here: this repository has no `qlik-deploy.yml` and no Qlik secrets. Make it measurable by installing the workflow in an app repository and reading that repository's Actions pass rate | workflow installed; PR `pr-check` and `main` deploy jobs succeed |
| verify-data | Vitest mock KPI checks | `npx vitest run test/verify-data-unit.test.ts test/verify-data-e2e.test.ts test/verify-data-live-fixes.test.ts test/engine-eval.test.ts test/verify-data-context.test.ts` | 71/71 tests passed (exit 14 on verification failure is asserted in `test/verify-data-e2e.test.ts`) | those tests pass |
| verify-data | Factory harness verify-data KPI diff | `npm run eval:e2e -- verify-data` (CI job `e2e eval (10 journeys)`). Packaged CLI against the simulated tenant | PASS (48.3s in the local 9/9 run). Parity: exit 0, `Sum(Amount)` 1 → 1, delta 0. `vScale` copied from the baseline app. Anchors passed. `NA_KPI` reported as `NOT_CHECKED` with a reason. `CONTEXT_KPI` passed after island default `Select Range=CM`. Drift (`DRIFT_KPI`): exit 14, 1 → 2, +100.00%. `GUID_KPI`: exit 14, `EVAL_ERROR`. Temporary `[Verify]` sandbox deleted in every case | PASS; parity exit 0 with delta 0; drift exit 14 with the delta shown; GUID layout is EVAL_ERROR; temp sandbox deleted |
| verify-data | Live sandbox reload, model health, KPI diff vs baseline, within tolerance | `hypersmith verify-data --json` (or the generated workflow job `verify-data`) against a real tenant with `qlik-forge.verify.json` or `hypersmith.verify.json` | 2026-12-30, a live run against a real app, Hypersmith build `a85b4f9` (0.23.0): an unchanged app passed, verify job 8m 5s, 33/33 measures and 12/12 anchors, `Sum(#Amount)` equal on both sides, sandbox deleted. Doubled `#Amount` without a declaration failed, verify job 13m 15s: `Sum(#Amount)` and `AC` both +100.00%. The same change with `qlik-forge.verify-changes.json` passed, verify job 10m 29s, and showed those before and after values as expected changes. A documentation-only pull request skipped, verify job 6s, and logged the reason. A later live run against a real app passed with filtered current-month values. | job runs on app-repo PRs that touch the app, load script, verify config, or workflow; exit 0 when undeclared KPIs stay within tolerance; declared changes show before and after values |
| E2E eval | Simulated journeys passed | `npm run eval:e2e` (CI job `e2e eval (10 journeys)`). Scorecard: evidence `summary.md` / `results.json` | 10/10 passed, wall time 70.0s, simulated latency 150ms | 10/10 pass |
| E2E eval | First-run steps after qlik-cli is on PATH | `npm run eval:e2e -- first-run`. Metrics in `first-run/first-run.json` and `results.json`. Gate: [`.claude/skills/verify-hypersmith/first-run-baseline.json`](../.claude/skills/verify-hypersmith/first-run-baseline.json) | 2026-12-31 baseline: before the first-run UX work, 11 actions / 5 prompts / 6 dead ends after qlik-cli was present; now 8 / 2 / 0 (`stepsAfterCli` 8, `promptsAfterCli` 2, `deadEnds` empty, `msToFirstBuild` 11910). Gate `maxStepsAfterCli` is 8 | stepsAfterCli ≤ 8 once qlik-cli is present; counts must not get worse than the baseline |
| E2E eval | Real colleague first run | A person on a clean VS Code or Cursor follows [docs/first-run-checklist.md](first-run-checklist.md) and fills the record table (total time, steps, blockers) | not measured yet. Make it measurable by having a colleague complete that checklist and recording the table | once measurable: the required steps reach Safe Build; total time and blockers recorded |
| E2E eval | E2E wall time | same run, `Wall time` in `summary.md` | 70.0s locally | ≤ 120s locally with tools already installed; CI job stays under its 15 minute timeout |
| Security / supply chain | Unallowlisted moderate/high/critical advisories | `npm run audit` (`scripts/audit.mjs`) | exit 0; 0 unallowlisted; 6 documented allowlist exceptions. Raw `npm audit --json` reported 5 high findings, all in the allowlisted `@vscode/vsce` / cheerio / domutils chain | 0 unallowlisted; 0 stale allowlist rows |
| Packaging / release | Packaged `.vsix` size | Size of the `hypersmith.vsix` asset on the GitHub release (also `hypersmith-0.26.0.vsix`) | 181325 bytes on the [v0.26.0 release](https://github.com/KarlRikardLarsson/qlik-forge/releases/tag/v0.26.0) | ≤ 204800 bytes (200 KiB) |
| Packaging / release | Release workflow | GitHub Actions workflow `Release` (`.github/workflows/release.yml`) | 28/28 completed runs success; latest `v0.20.0` published 2026-12-28 | 100% of release runs for a new `package.json` version succeed and attach `hypersmith.vsix` |
| Packaging / release | `main` CI on push | GitHub Actions workflow `CI`, `event=push`, `branch=main` | 51/51 success | 100% success |
| Factory / delivery | Pull-request CI pass rate | GitHub Actions workflow `CI`, `event=pull_request`. Pass rate = success / completed runs excluding `cancelled`. In-progress runs are left out | 70/72 = 97.2% (2 failures, later fixed on the same PRs; 2 cancelled). Including cancelled as not-success: 70/74 = 94.6% | 100% of non-cancelled pull-request CI runs succeed |
| Factory / delivery | Merged PRs whose head commit CI succeeded | For each merged PR, CI run on `pull_request.head.sha` | 51/51 merged PRs | 100% |
| Factory / delivery | Time from PR open to green CI on the merged head commit | Merged PR `created_at` → successful CI `updated_at` on `head.sha` | median 0.6 min, p90 3.45 min, max 4366.7 min (PR #45, Release 0.19.0, sat open). 49/51 merged PRs ≤ 5 min | median ≤ 15 min; p90 ≤ 60 min |
| Factory / delivery | Time from PR open to merge | Merged PR `created_at` → `merged_at` | median 3.38 min, p90 49.97 min, max 4368.7 min (PR #45). 48/51 merged PRs ≤ 60 min | median ≤ 60 min; p90 ≤ 24 h |
| Factory / delivery | Time from issue to green PR | GitHub issue `created_at` → first successful CI on a PR that closes that issue | not measurable yet: this repository has 0 GitHub issues (`GET /search/issues?q=repo:KarlRikardLarsson/qlik-forge+is:issue` returned 0). Make it measurable by filing each colleague request as a GitHub issue (or mirroring Google Chat requests to issues) and requiring PRs to say `Fixes #N` | once measurable: median ≤ 24 h from issue open to green CI on the closing PR |
| Factory / delivery | Google Chat request → agent PR → owner merge | A log of Chat requests, the PR each agent opened, and whether the owner merged it | not measurable yet: this repository has no Google Chat integration and no request log. Make it measurable by recording each Chat request as a GitHub issue (or a checked-in request log) with the PR URL | once measurable: 100% of accepted Chat requests have a linked PR; owner-merge time tracked with the PR rows above |

## How to refresh the current column

Run these from the repository root. Fill a cell only with the command's output.

```bash
npm ci --no-audit --no-fund
npm test
npm run typecheck
npm run lint
npm run audit
npm run eval:e2e:setup    # once per machine
npm run eval:e2e
npm run package
node dist/cli.js --help
node dist/cli.js not-a-command
```

GitHub factory numbers: list workflow runs for `ci.yml` and `release.yml`, list pull requests, and search issues. Recompute pass rates and times from those timestamps. Do not copy a previous current value forward without re-running the measurement.

## Findings

- 2026-12-31, live test on a real tenant: a Qlik OAuth PKCE user token (Native client, `user_default`) can sign in and read `users/me` and the API key config, but `POST /api/v1/api-keys` returns `403 APIKEYS-8` even for a TenantAdmin with the api-keys permission. Automatic key creation after browser sign-in is not possible today. Personal connect uses a pasted key, with clipboard pickup (**Use copied key**) and expiry **Renew**.

## What this checkout cannot measure

- Real Qlik Cloud: sign-in, reload engines, live Safe Build, live deploy, and live `verify-data` (sandbox reload, model health, KPI diff vs baseline, tolerance). The simulated harness never points at a real tenant.
- Desktop VS Code, Cursor, Windows, and macOS. E2E uses code-server.
- Real colleague first run. Measurable with [docs/first-run-checklist.md](first-run-checklist.md).
- Google Chat intake. No Chat app or request log lives in this repository yet.
- Issue-to-PR cycle time. There are no GitHub issues to join to pull requests.
