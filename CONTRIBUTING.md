# Contributing

Thanks for helping improve Hypersmith.

## Setup

```bash
npm install
npm run compile
npm test
```

Use Node.js 20 or newer.

## Guidelines

- Keep `src/core` and `src/cli` free of VS Code imports.
- Keep the `hypersmith` CLI `--json` contract and guardrail exit codes stable for agents.
- `skills/hypersmith/SKILL.md` and `FORMAT.md` are what Set Up AI Agents writes to app repositories. Update them when a command, exit code, or file format changes.
- `skills/hypersmith-qlik-tenant/SKILL.md` is the tenant skill template. Set Up AI Agents fills `{{tenantUrl}}` from the manifest when it installs the skill.
- Do not put tenant URLs, API keys, customer names, or other secrets in code, tests, or fixtures.
- `--no-data` is allowed for Clean Unbuild and for read-only `qlik app object ls` when listing objects without engine data.
- Never pass `--no-data` to `qlik app build`, pre-flight `qlik app object properties`, `qlik app script set`, publish, reload, or other write/verify commands.
- Safe Build scans `apps/<App>/src/` for leftover `script.qvs`, `script.txt`, `variables.json`, and `variable.json` and refuses to build when any are present.
- Safe Build never passes `--config`, `--script`, `--variables`, `--connections`, or `--app-properties`, and always passes `--no-reload`.
- Only `qlik app object layout` tells whether a sheet is public. `qlik app object ls` and the unbuilt files do not. Leave out a private sheet that a download brings, unless it was in the files before.
- Reloads go through `qlik reload create` and `qlik reload get`.
- Keep download output in `apps/<App name>/src/` and `qlik cloud/<App name>.app.qvs`. Never leave `script.qvs`, `script.txt`, `variables.json`, or `variable.json` in `src/`.
- Read `resource-map.json` when present. Do not rewrite Qlik Code fields.
- Preserve `.hypersmith/manifest.json` `defaults`, `tenant`, and per-app `autoPublish`, `deployScript`, `publishedAppId`, `targetSpaceId`, `sandboxAppId`, and `sandboxAppName` when refreshing downloaded apps.
- Personal sandbox builds may run `qlik app script set` only against `sandboxAppId`. Safe Build never touches the load script. Only Push Load Script, after a comparison and confirmation (or `--force`), and the deploy workflow may write it to a development app. The workflow skips a script only when `deployScript` is `false`.
- Abort if `sandboxAppId` is not verified as a personal-space app from `qlik app get` attributes, `resourceAttributes`, and space metadata. GitHub Actions must keep using `appId`, never `sandboxAppId`.
- Never log API keys, OAuth client secrets, or unredacted `qlik context create` arguments.
- The GitHub deploy setup, also in Create Both, creates access to a tenant, so it needs a person's confirmation in the extension. Do not add it to the `hypersmith` CLI. Pass the client secret to `gh` through stdin only, and never include qlik-cli stdout in an error from a command that returns a secret.
- Add or update unit tests for parser, cleanup, layout, pre-flight, batch, automation, data product, CLI, tenant connection, GitHub deploy workflow, and inspector changes.
- Keep the Data Products view hidden unless `hypersmith.hasDataProducts` is true. Do not show a license error popup when the tenant lacks Data Products.
- Run `npm run typecheck`, `npm run lint`, and `npm test` before opening a pull request. To run them all at once, as CI does, use `scripts/parallel.sh "npm run typecheck" "npm run lint" "npm test"`.

## Simulated E2E eval suite

CI runs all 10 simulated E2E journeys (`cli`, `browse`, `setup`, `connected`, `yourself`, `download`, `build`, `sandbox`, `verify-data`, `first-run`) against a packaged `.vsix` in `code-server` + Playwright. To run them locally:

```bash
npm run eval:e2e:setup    # installs pinned code-server + Playwright Chromium into ~/.cache/hypersmith-e2e
npm run eval:e2e:doctor   # verifies node, code-server, and Playwright Chromium
npm run eval:e2e          # packages the extension and runs all 10 journeys
npm run eval:e2e -- cli browse --concurrency 2  # run a subset
```

Each run writes `results.json`, `summary.md`, logs, and screenshots to the evidence folder (override with `--evidence <dir>`). See `.claude/skills/verify-hypersmith/SKILL.md` for journey details.

## Pull requests

1. Create a branch from `main`.
2. Make a focused change with tests.
3. Confirm `npm run package` still produces a `.vsix`.
4. Describe the user-facing behavior in the pull request.

## Reporting issues

Include the qlik-cli version (`qlik version`), the command that failed, and a redacted snippet of stdout/stderr. Do not paste API keys or tenant credentials.

## Publishing a Release

Merging a new version to `main` publishes it:

1. Run `npm version <version> --no-git-tag-version` and move the **Unreleased** entries in `CHANGELOG.md` under that version.
2. Open a pull request and merge it.
3. The **Release** workflow typechecks, lints, tests, packages the `.vsix`, and creates the GitHub Release `v<version>`. The file is attached as `hypersmith-<version>.vsix`, and as `hypersmith.vsix` for the install command. Two copies have the old name, `qlik-forge-<version>.vsix` and `qlik-forge.vsix`, so that installed versions from before 0.23.0 can still update.

Building the release takes about a minute after the merge. Until it is on the releases page, the install command still gives the previous version.

To publish again after a failed run, open **Actions** → **Release** → **Run workflow** and leave **tag** empty. Pushing a `v*` tag that matches `package.json` also works.

Optional repository secrets enable marketplace publishing after the GitHub Release:

| Secret | Effect |
| --- | --- |
| `OVSX_PAT` | Publish the `.vsix` to [Open VSX](https://open-vsx.org/) |
| `VSCE_PAT` | Publish the `.vsix` to the [VS Code Marketplace](https://marketplace.visualstudio.com/) |

If a secret is unset, that publish step is skipped. The GitHub Release still publishes, so users can install from the `.vsix`.
