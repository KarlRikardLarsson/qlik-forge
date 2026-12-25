---
name: qlik-forge
description: Use the standalone qlik-forge CLI for git-safe Qlik Cloud unbuild, inspect, Safe Build, personal sandbox test, reload, automations, and data products. Prefer qlik-forge ... --json over raw qlik-cli.
---

# Qlik Forge CLI

Use `qlik-forge` for Qlik Cloud app work. Call `qlik-forge ... --json` and read the structured result. Use raw `qlik-cli` only when a `qlik-forge` command does not cover the task.

## Workflow

1. `qlik-forge contexts ls --json` and `qlik-forge contexts use <name> --json` if needed.
2. `qlik-forge unbuild <appId> --json` to write `apps/<App>/src/` and `qlik cloud/<App>.app.qvs`.
3. `qlik-forge inspect apps/<App>/src --json` to list master measures, master dimensions, master visualizations, sheets with the fields and expressions of each object, and the load script tabs, connections, sources, and stored files.
4. Edit the local files.
5. `qlik-forge check <appIdOrName> --json` after editing. Fix every error before you build (exit 11).
6. `qlik-forge compare <appId> --json` to see what differs from the cloud app and which side changed.
7. `qlik-forge build <appId> --files <path...> --json` to Safe Build only the changed files.
8. `qlik-forge push-script <appId> --json` after editing `qlik cloud/<App>.app.qvs`. `build` never sends the script.
9. `qlik-forge reload <appId> --wait --json` only when the load script or data model must run. If it fails, read the end of `error.log` for the cause.
10. `qlik-forge sandbox <appIdOrName> --json` to push the full local app into a personal sandbox and reload it. This never writes to the development `appId` used by CI.

Batch and catalog commands:

- `qlik-forge unbuild-space <spaceId> --json`
- `qlik-forge update-all --json`
- `qlik-forge automations pull [automationId] --json`
- `qlik-forge data-products pull [productId] --json`

## Guardrails

`qlik-forge` enforces these automatically:

- Clean Unbuild writes `apps/<App>/src/` and `qlik cloud/<App>.app.qvs`, strips volatile timestamps and secrets, removes stale objects, sorts private sheets, and updates `.qlik-forge/manifest.json`.
- Dirty git aborts a single-app unbuild (exit 3). `update-all` and `unbuild-space` skip dirty apps.
- Safe Build scans `apps/*/src/` for leftover script and variable files, pre-flights with data, never passes `--config`, `--script`, `--variables`, `--connections`, `--app-properties`, or `--no-data`, always passes `--no-reload`, and fails on a stray app named after the app id.
- `build` and `push-script` refuse to overwrite cloud changes that were not downloaded (exit 10). Tell the user which items changed. Pass `--force` only when the user agrees to overwrite them.
- Variables are not saved by default. When the app has `"saveVariables": true` in `.qlik-forge/manifest.json`, they are in `apps/<App>/variables.json`, beside `src/`. Push them with `build --files`. Variables that the load script sets are not in the file: change those in the script.
- Forbidden files in `apps/*/src/` (`script.qvs`, `script.txt`, `variables.json`, `variable.json`) fail the build (exit 6).
- Access Denied fails closed (exit 4) so qlik-cli cannot create an empty junk app.
- Unlicensed Data Products fail with exit 7.
- Personal sandbox reuses `sandboxAppId` from `.qlik-forge/manifest.json`, recreates it after a 404, and aborts if `qlik app get` metadata does not verify a personal-space app (exit 9).

Every command supports `--json`. Non-zero exit codes mean a guardrail or command failure; inspect `error.code` and `error.exitCode`.
