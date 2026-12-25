# Contributing

Thanks for helping improve Qlik Forge.

## Setup

```bash
npm install
npm run compile
npm test
```

Use Node.js 20 or newer.

## Guidelines

- Keep `src/core` and `src/cli` free of VS Code imports.
- Keep the `qlik-forge` CLI `--json` contract and guardrail exit codes stable for agents.
- `skills/qlik-forge/SKILL.md` and `FORMAT.md` are what Set Up AI Agents writes to app repositories. Update them when a command, exit code, or file format changes.
- Do not put tenant URLs, API keys, customer names, or other secrets in code, tests, or fixtures.
- `--no-data` is allowed for Clean Unbuild and for read-only `qlik app object ls` when listing objects without engine data.
- Never pass `--no-data` to `qlik app build`, pre-flight `qlik app object properties`, `qlik app script set`, publish, reload, or other write/verify commands.
- Safe Build scans `apps/<App>/src/` for leftover `script.qvs`, `script.txt`, `variables.json`, and `variable.json` and refuses to build when any are present.
- Safe Build never passes `--config`, `--script`, `--variables`, `--connections`, or `--app-properties`, and always passes `--no-reload`.
- Reloads go through `qlik reload create` and `qlik reload get`.
- Keep download output in `apps/<App name>/src/` and `qlik cloud/<App name>.app.qvs`. Never leave `script.qvs`, `script.txt`, `variables.json`, or `variable.json` in `src/`.
- Read `resource-map.json` when present. Do not rewrite Qlik Code fields.
- Preserve `.qlik-forge/manifest.json` `defaults` and per-app `autoPublish`, `deployScript`, `publishedAppId`, `targetSpaceId`, `sandboxAppId`, and `sandboxAppName` when refreshing downloaded apps.
- Personal sandbox builds may run `qlik app script set` only against `sandboxAppId`. Safe Build never touches the load script. Only Push Load Script, after a comparison and confirmation (or `--force`), and a deploy workflow with `deployScript` set to `true` may write it to a development app.
- Abort if `sandboxAppId` is not verified as a personal-space app from `qlik app get` attributes, `resourceAttributes`, and space metadata. GitHub Actions must keep using `appId`, never `sandboxAppId`.
- Never log API keys, OAuth client secrets, or unredacted `qlik context create` arguments.
- The GitHub deploy setup creates access to a tenant, so it needs a person's confirmation in the extension. Do not add it to the `qlik-forge` CLI. Pass the client secret to `gh` through stdin only, and never include qlik-cli stdout in an error from a command that returns a secret.
- Add or update unit tests for parser, cleanup, layout, pre-flight, batch, automation, data product, CLI, tenant connection, GitHub deploy workflow, and inspector changes.
- Keep the Data Products view hidden unless `qlikForge.hasDataProducts` is true. Do not show a license error popup when the tenant lacks Data Products.
- Run `npm run typecheck`, `npm run lint`, and `npm test` before opening a pull request. To run them all at once, as CI does, use `scripts/parallel.sh "npm run typecheck" "npm run lint" "npm test"`.

## Pull requests

1. Create a branch from `main`.
2. Make a focused change with tests.
3. Confirm `npm run package` still produces a `.vsix`.
4. Describe the user-facing behavior in the pull request.

## Reporting issues

Include the qlik-cli version (`qlik version`), the command that failed, and a redacted snippet of stdout/stderr. Do not paste API keys or tenant credentials.
