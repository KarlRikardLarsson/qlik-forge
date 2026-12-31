# Design principles

Decisions this repository already makes when two approaches both look reasonable. Each line is what the code, tests, and merged PRs show.

Contributor steps live in [CONTRIBUTING.md](../CONTRIBUTING.md). This file is the shorter list agents use before choosing a pattern.

## Principles

1. **Keep `src/core` and `src/cli` free of VS Code, so `dist/cli.js` runs outside the editor.** Example: `src/core/verify/` is used by `hypersmith verify-data` ([#53](https://github.com/KarlRikardLarsson/qlik-forge/pull/53)); editor UI stays in `src/extension/`. **Enforced by:** `npm run lint` (`no-restricted-imports` in `eslint.config.mjs`), `test/lint-guardrails.test.ts`, CI job `typecheck, lint, audit and test (node 24)` ([#50](https://github.com/KarlRikardLarsson/qlik-forge/pull/50)).

2. **Safe Build sends only changed objects, measures, and dimensions, and never reloads.** Example: `appBuildArgs` in `src/core/cli/commands.ts` always passes `--no-reload` and refuses `--script`, `--variables`, `--connections`, `--config`, `--app-properties`, and `--no-data`; `src/core/build/safeBuild.ts` applies that before `qlik app build`. **Enforced by:** `test/safe-build-reload.test.ts`, `test/github-deploy-workflow.test.ts`, `npm test`, CI job `e2e eval (10 journeys)` (`build`).

3. **Stop when git is dirty, the folder belongs to another tenant, or the cloud copy has changed.** Example: `src/core/context/mismatch.ts`; CLI exits `3`, `10`, and `13` in `src/cli/exitCodes.ts`; Create Both stops before it creates anything in a folder of another tenant ([#41](https://github.com/KarlRikardLarsson/qlik-forge/pull/41)). **Enforced by:** `test/exit-codes.test.ts`, `test/compare-cloud.test.ts`, `test/tenant-status.test.ts`, CI job `e2e eval (10 journeys)` (`cli`, `build`).

4. **A person confirms a load-script replace and any setup that creates tenant or GitHub access.** Example: `hypersmith push-script` shows the diff and exits `12` until `--approved` (`test/compare-cloud.test.ts`); GitHub deploy setup stays in the extension and is not a `hypersmith` command ([#24](https://github.com/KarlRikardLarsson/qlik-forge/pull/24), [CONTRIBUTING.md](../CONTRIBUTING.md)). **Enforced by:** `test/compare-cloud.test.ts` (exit `12`). The CLI-boundary for GitHub setup is a documented rule, not a dedicated lint.

5. **Verify the packaged `.vsix` against a simulated tenant; do not point tests or the harness at a live Qlik Cloud. The simulator must cover every qlik-cli command a goal metric depends on, including `qlik app eval`, `qlik app rm`, `qlik app variable layout`, `qlik app meta`, `qlik app tables`, and `qlik data-file create`.** Example: `.claude/skills/verify-hypersmith/SKILL.md` simulates `qlik` and `gh` ([#32](https://github.com/KarlRikardLarsson/qlik-forge/pull/32)); the `verify-data` journey diffs KPIs with simulated `app eval`, copies space DataFiles, and deletes the temporary sandbox with `app rm`. **Enforced by:** CI job `e2e eval (10 journeys)` ([#51](https://github.com/KarlRikardLarsson/qlik-forge/pull/51)).

6. **Share one source of truth when runtime code and generated files must agree.** Example: `FORBIDDEN_SRC_FILES` and access-denied patterns are imported into the generated deploy workflow instead of being copied ([#49](https://github.com/KarlRikardLarsson/qlik-forge/pull/49)); `package.json` commands must match runtime registration ([#48](https://github.com/KarlRikardLarsson/qlik-forge/pull/48)). **Enforced by:** `test/deploy-workflow-run.test.ts`, `test/github-deploy-workflow.test.ts`, `test/extension-manifest.test.ts`, `npm test`.

7. **Keep tests and CI independent of the host machine, and fail on unallowlisted dependency advisories.** Example: `vitest.config.ts` sets `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_NOSYSTEM` ([#46](https://github.com/KarlRikardLarsson/qlik-forge/pull/46)); `scripts/audit.mjs` blocks moderate/high/critical advisories and stale allowlist rows ([#47](https://github.com/KarlRikardLarsson/qlik-forge/pull/47)). **Enforced by:** `test/git-isolation.test.ts`, `test/audit-gate.test.ts`, `npm run audit`, CI job `typecheck, lint, audit and test (node 24)`.

8. **Keep secrets out of logs, command arguments, and generated workflow output.** Example: `src/core/cli/redact.ts` replaces `--api-key` and `--oauth-client-secret` values; GitHub setup passes the client secret to `gh` on stdin ([#24](https://github.com/KarlRikardLarsson/qlik-forge/pull/24)). **Enforced by:** `test/connect-tenant.test.ts` (`secret redaction`), `test/github-deploy-workflow.test.ts` (workflow must not echo `QLIK_API_KEY` or `QLIK_OAUTH_CLIENT_SECRET`).

## Checks

Past tasks with the decision this repository already made. After editing the principles, confirm each still lands the same way.

1. **Should `src/cli` import `vscode` to show a progress notification?** No. Put editor UI in `src/extension/` so `dist/cli.js` stays independent of VS Code. Decided by principle 1. See [#50](https://github.com/KarlRikardLarsson/qlik-forge/pull/50).

2. **Should Safe Build pass `--no-data` to speed up `qlik app build`?** No. Write, build, and verify commands never receive `--no-data`. Decided by principle 2. See `assertNoDataFlagAbsent` in `src/core/cli/commands.ts` and [CONTRIBUTING.md](../CONTRIBUTING.md).

3. **Should unit tests inherit the developer's `~/.gitconfig` so they match a real git setup?** No. Isolate Vitest from global and system git config. Decided by principle 7. See [#46](https://github.com/KarlRikardLarsson/qlik-forge/pull/46).

4. **Should Create GitHub Integration be added to the `hypersmith` CLI so agents can set up deploys?** No. That setup creates tenant access and needs a person's confirmation in the extension. Decided by principle 4. See [#24](https://github.com/KarlRikardLarsson/qlik-forge/pull/24) and [CONTRIBUTING.md](../CONTRIBUTING.md).

5. **Should the generated deploy workflow keep its own access-denied regex?** No. Share the core patterns and keep a parity test so the workflow cannot drift. Decided by principle 6. See [#49](https://github.com/KarlRikardLarsson/qlik-forge/pull/49).

6. **Should the factory harness leave `qlik app eval` unimplemented if Vitest already mocks KPI checks?** No. The simulator must cover every qlik-cli command a goal metric depends on, including `app eval`, `app rm`, `app variable layout`, `app meta`, `app tables`, and `data-file create`. Decided by principle 5.
