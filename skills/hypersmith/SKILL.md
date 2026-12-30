---
name: hypersmith
description: Work with downloaded Qlik Cloud apps in git through the hypersmith command line. Use to download, inspect, edit, check, compare, build, and reload Qlik apps. Prefer hypersmith ... --json over raw qlik-cli.
---

# Qlik Cloud apps in this repository

Hypersmith downloads Qlik Cloud apps as files and sends changes back. Use the `hypersmith` command for this, not raw `qlik`, because raw `qlik` skips the safety checks. Run it from the folder that holds `.hypersmith/`, and add `--json` to get a structured result.

If `hypersmith` is not found, use the full path that the VS Code extension creates: `~/.hypersmith/bin/hypersmith`, or `& "$HOME\.hypersmith\bin\hypersmith.cmd"` in PowerShell. If that is missing too, ask the person to open this folder in VS Code or Cursor with the Hypersmith extension installed.

## Files

- `apps/<App>/src/`: measures, dimensions, and one file for each sheet or other object
- `qlik cloud/<App>.app.qvs`: the load script
- `.hypersmith/manifest.json`: the id, name, and paths of each downloaded app

Before you add or edit an app file, read `.hypersmith/FORMAT.md`. If it is missing, run `hypersmith agents init`.

## Workflow

1. Find the app id in `.hypersmith/manifest.json`. To get the latest version from Qlik Cloud, run `hypersmith unbuild <appId> --json`. It replaces the local files, and stops if they have changes that are not committed.
2. `hypersmith inspect "apps/<App>/src" --json` lists measures, dimensions, sheets with their fields and expressions, and the parts of the load script. Reuse what is there before you add something new.
3. Edit the local files.
4. `hypersmith format <appId> --json` writes your files with the same formatting as a download.
5. `hypersmith check <appId> --json` finds broken references, duplicates, and passwords. Fix every error and warning that you caused.
6. `hypersmith compare <appId> --json` lists what differs from the cloud app, and which side changed.

Stop here and report, unless the person asked you to change Qlik Cloud. Then use:

- `hypersmith sandbox <appId> --json`: test everything in a private copy and reload it. The app itself is not touched. Prefer this for trying out a change.
- `hypersmith verify-data [appIdOrName] --json`: copy `lib://DataFiles/` files and app variables into the sandbox, reload a temporary sandbox app, check model health and anchors, compare KPIs against a baseline app under the same bookmark or island-selection context, and delete the temporary app automatically. Empty-in-both measures are `NOT_CHECKED` with a reason. A GUID or evaluation crash is `EVAL_ERROR`, not drift.
- `hypersmith build <appId> --files <path...> --json`: send changed measures, dimensions, and objects to the app. It never sends the load script.
- `hypersmith push-script <appId> --json`: show how the load script in the cloud would change. It replaces the script only with `--approved`.
- `hypersmith reload <appId> --wait --json`: run the load script. Needed only when the script or data must change. If it fails, the cause is at the end of `error.log`.

Other downloads: `unbuild-space <spaceId>`, `update-all`, `automations pull [id]`, and `data-products pull [id]`. `hypersmith --help` lists every command.

## Ask a person first

Never decide these yourself, even if the command suggests the flag. Show the person what would change and wait for a clear yes. A yes covers that one change only.

- `--approved`: replaces the load script in Qlik Cloud.
- `--force`: overwrites changes that someone made in Qlik Cloud.
- `contexts use`, or any command after a tenant mismatch: another tenant can belong to another customer.

You cannot set up deployment from GitHub. Ask the person to run **Hypersmith: Create GitHub Integration** in VS Code, and never create OAuth clients or GitHub secrets yourself.

Do not get around a stop with raw `qlik` commands, `--no-require-clean-git`, or by editing `.hypersmith/`.

## Exit codes

With `--json`, stdout holds one JSON object: `{ "ok": true, "data": ... }`, or `{ "ok": false, "error": { "code", "message", "exitCode" } }`.

| Exit code | Meaning | What to do |
| --- | --- | --- |
| 0 | Success | |
| 1 | The command failed | Read `error.message` |
| 2 | Wrong arguments | See `hypersmith --help` |
| 3 | Local files have uncommitted changes | Ask the person to commit or discard them |
| 4 | Access Denied | Ask the person to check their access |
| 5 | The build left a stray app in Qlik Cloud | Tell the person which app to delete |
| 6 | A script or variables file is in `src/` | Move the script to `qlik cloud/`, and remove the file |
| 7 | The tenant has no Data Products | |
| 8 | `qlik` is not installed | Ask the person to install qlik-cli |
| 9 | The sandbox app is not in the personal space | Tell the person |
| 10 | The cloud app has changes that are not downloaded | Stop. Tell the person which items changed |
| 11 | `check` found errors | Fix those you caused, and report the rest |
| 12 | A person must approve the change | Stop. Show `data.diff` and ask |
| 13 | The active tenant is not the one these apps came from | Stop and ask |
| 14 | `verify-data` failed (reload, model health, or KPI drift) | Inspect the report and fix the load script or assertions |
