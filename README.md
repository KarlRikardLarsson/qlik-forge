# Qlik Forge

A modern toolkit that wraps [`qlik-cli`](https://qlik.dev/toolkits/qlik-cli/) for git-friendly app unbuild, safe build, reload, automation download, data products, and local inspection.

Qlik Forge has three surfaces that share `src/core/`:

- **VS Code / Cursor UI** for humans
- **`qlik-forge` CLI + Skill** for AI coding agents (Cursor, Claude Code, Codex, herdr)
- **GitHub Actions** for CI/CD

To let an AI agent work in your app repository, see [AI agents](#ai-agents).

Qlik Forge writes the same workspace layout used by qlik-cli development repos: unbuilt source under `apps/<App name>/src/`, the load script under `qlik cloud/<App name>.app.qvs`, and automations under `automations/`.

## Why Qlik Forge instead of Qlik Code

[Qlik for VS Code](https://marketplace.visualstudio.com/items?itemName=QlikTechInc.qlik-code) (Qlik Code) is a capable script editor: Cloud sign-in, load-script sync, reload, and data-model preview.

Qlik Forge targets a different job:

| | Qlik Code | Qlik Forge |
| --- | --- | --- |
| Primary artifact | Load script | Full unbuilt app (`qlik app unbuild`) |
| Auth | Built-in Cloud OAuth | Connect Tenant, or existing `qlik-cli` contexts |
| Git diffs | Script-centric | Timestamp-stripped JSON/YAML |
| Build safety | Script push | Pre-flight open check before `qlik app build` |
| Reload | Extension-managed | Reloads API (`qlik reload create` / `get`) |
| Inspection | Data model | Master items, sheets, click-to-open files |
| Agent use | Editor session | Deterministic CLI + local files |
| Personal test | Reload working copy / script | Full sandbox build of script + measures + dimensions + sheets |

Use Qlik Code when you mainly edit script in the IDE. Use Qlik Forge when you version the whole app, review master items, and need predictable CLI behavior. Qlik Forge reads an existing `resource-map.json` and never rewrites Qlik Code fields.

## Features

- **Active tenant and folder** — shown above the list of spaces and in the status bar. Click the status bar to switch tenant. Each download records its tenant in `.qlik-forge/manifest.json`. If the active tenant is a different one, Qlik Forge shows a warning and asks before it downloads, builds, pushes, publishes, or reloads. Safe Build and Push Load Script also name the tenant before they change anything.
- **Contexts view** — at the bottom of the sidebar. Lists `qlik context ls`, highlights the active context, and switches with one click.
- **Connect Tenant** — guided in-extension flow that creates a `qlik-cli` context with a personal API key or OAuth M2M client, activates it, and verifies `qlik user me`. No terminal `qlik context init` required.
- **Remove Context** — delete a local context from the Contexts view after confirmation.
- **Spaces & Apps view** — browse `qlik space ls` and `qlik app ls`, with **Download App** on each app that is not downloaded, and **Show Files in Explorer** and **Safe Build** on each app that is. Right-click an app for Open Inspector, Compare with Cloud, Push Load Script, Test in Personal Sandbox, Reload, and Publish Sheet.
- **Published apps** — apps in managed spaces have no buttons on the row, because you change them in the development app and publish again. Right-click one to download a copy, or to reload it after a confirmation. If the development app has the same name, the copy gets its own folder. See [Workspace layout](#workspace-layout).
- **Download All Apps in Space** — button and right-click action on every space, and right-click only for managed spaces. Continues after a dirty git tree or a failed app and reports succeeded / skipped / failed.
- **Update All Downloaded Apps** — toolbar button and Command Palette command `Qlik Forge: Update All Downloaded Apps`. Re-unbuilds every app found in `.qlik-forge/manifest.json`, `resource-map.json`, or `apps/*/src`.
- **Downloaded apps** — apps with files in the open folder are marked **local** in Spaces & Apps, with **Show Files in Explorer**. In the VS Code Explorer, right-click an app folder or load script to inspect, compare, build, push, or test it.
- **Automations view** — list `qlik automation ls` (JSON, with table and `qlik workflows automation` fallback) and download one or all automations to `automations/<Automation name>.json`.
- **Data Products view** — shown only when the active tenant has Data Products enabled (`qlikForge.hasDataProducts`). Download one or all products.
- **Download App** (Clean Unbuild) — `qlik app unbuild --app <id> --dir "apps/<App name>/src" --no-data`, then layout cleanup.
- **Git guard** — skip or abort when the app folder or load script has uncommitted edits (`qlikForge.unbuild.requireCleanGit`, default `true`).
- **Compare with Cloud** — list the measures, dimensions, objects, and load script that differ from the cloud app, and open a diff for each. Shows whether you or someone in the cloud changed each item.
- **Safe Build** — list your changes, warn about cloud changes that would be overwritten, and ask before building. Only files with local changes are pushed. Then refuse leftover `script.qvs`, `script.txt`, `variables.json`, or `variable.json` under `apps/<App>/src/`, pre-flight `qlik app object properties` with data, `qlik app build --app <id> --no-reload`, then `qlik app ls --name "<id>"` to catch stray apps.
- **Push Load Script** — compare `qlik cloud/<App name>.app.qvs` with the script in the cloud, ask, then replace it with `qlik app script set`. The app does not reload until you run **Reload App**.
- **Test in Personal Sandbox (Build & Reload)** — create or reuse `[Sandbox] <App name>` in your personal space, push the load script plus measures, dimensions, and sheets, then reload. The sandbox app id stays in `.qlik-forge/manifest.json` and is never used by GitHub Actions deploy.
- **Reload App** — `qlik reload create --appId <id>` with `qlik reload get` polling. If the reload fails, **Show Log** opens the full script log.
- **Publish Sheet** — publish unpublished sheets after build.
- **Inspector** — a searchable overview of a downloaded app: load script tabs, connections, sources and stored files, sheets with the fields and expressions of each object, and master items. Click a name to open it in the file.
- **Onboarding** — empty state when `qlik` is missing, plus `qlikForge.cliPath`.
- **App checks** — broken references, duplicates, missing descriptions, and passwords in load scripts appear in the Problems panel for every downloaded app. VS Code shows files with errors, and their folders, in red. The app row shows the number of errors or warnings, and **Show Problems** opens them. See [App checks](#app-checks).
- **Set Up AI Agents** — adds instructions so that Claude Code, Cursor, Copilot, and Codex use Qlik Forge and write files in the download format. See [AI agents](#ai-agents).
- **Generate GitHub Deploy Workflow** — connects the repository to the active tenant and writes `.github/workflows/qlik-deploy.yml`, so pull requests are checked and merges to `main` Safe Build changed apps to Qlik Cloud. See [GitOps / GitHub Actions](#gitops--github-actions).

## Workspace layout

```
apps/<App name>/src/                 unbuild output (no script, no variables)
apps/<App name>/other-private/       another user's private sheets, only when there are any
apps/<App name>/cli-private/         OAuth client's private sheets, only when there are any
qlik cloud/<App name>.app.qvs        load script
automations/<Automation name>.json   downloaded automations
data-products/<Data Product Name>/   product.json, optional README.md and documentation.md
.qlik-forge/manifest.json            downloaded app ids, paths, and optional autoPublish settings
.qlik-forge/baseline/                content hashes from your last download or build; ignored by git
resource-map.json                    read if present; never rewritten
```

If two apps share a name, the second one downloaded is written to `apps/<App name> (<short id>)/src/` and `qlik cloud/<App name> (<short id>).app.qvs`. An app keeps its folder if it is renamed in Qlik Cloud.

Compare with Cloud uses the baseline to tell your changes from changes made in the cloud. It also treats the version in your latest git commit as known, so deploys from GitHub Actions are not reported as someone else's changes. An app downloaded before this feature existed has no baseline until you download or build it again, so some differences may be reported as cloud changes.

Download cleanup:

- Extract `script.qvs` to `qlik cloud/<App name>.app.qvs`, or run `qlik app script get` if unbuild did not write the script.
- `apps/<App name>/src/` never keeps `script.qvs`, `script.txt`, `variables.json`, or `variable.json`.
- Strip `createdDate`, `modifiedDate`, `publishTime`, `lastReloadTime`, `qLastReloadTime`, `qSavedInProductVersion`, `modifiedByUserId`, `createdByUserId`, and `qFileTime`.
- Delete stale files in `src/objects/` that the latest unbuild did not rewrite.
- Sort private sheets with `qlik user me --json`:
  - another user's private sheets → `other-private/`
  - OAuth bot (`qlikbot\...`) own private sheets → `cli-private/`
  - personal API key user's own private sheets stay in `src/objects/`

## Requirements

- VS Code or Cursor `1.85+`
- [`qlik-cli`](https://qlik.dev/toolkits/qlik-cli/) on `PATH`, or a path in `qlikForge.cliPath`
- A Qlik Cloud tenant URL and either a personal API key or an OAuth M2M client
- Git, if you keep `requireCleanGit` enabled

## Install

Run one command. It downloads the latest [release](https://github.com/KarlRikardLarsson/qlik-forge/releases/latest) and installs it in VS Code.

Windows (PowerShell):

```powershell
iwr -UseBasicParsing https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/qlik-forge.vsix -OutFile "$env:TEMP\qlik-forge.vsix"; if ($?) { code --install-extension "$env:TEMP\qlik-forge.vsix" --force; code --list-extensions --show-versions | where { $_ -match "qlik-forge" } }
```

macOS or Linux:

```bash
curl -fsSL -o /tmp/qlik-forge.vsix https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/qlik-forge.vsix && code --install-extension /tmp/qlik-forge.vsix --force && code --list-extensions --show-versions | grep qlik-forge
```

The last line shows the installed version, for example `qlik-forge.qlik-forge@0.11.0`. It should match the newest version on the [releases page](https://github.com/KarlRikardLarsson/qlik-forge/releases). VS Code also reports success when it installs the version you already had, so check that line and not the success message.

From 0.13.0, Qlik Forge checks for a new release once a day and shows an **Update** button. Run **Qlik Forge: Check for Updates** to check now, or run the install command again. To turn the daily check off, set `qlikForge.updates.enabled` to `false`.

For Cursor, replace `code` with `cursor`.

If `code` is not found on macOS, run **Shell Command: Install 'code' command in PATH** from the VS Code Command Palette first. To install without a terminal, download [qlik-forge.vsix](https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/qlik-forge.vsix), open Extensions, click `...`, then **Install from VSIX...**.

Reload the window if the **Qlik Forge** view does not appear.

## Quickstart

1. Install qlik-cli. You do not need to run `qlik context init` in a terminal.
2. Install this extension (see [Install](#install)).
3. Open the **Qlik Forge** activity bar view and run **Connect Tenant** from the button in the empty view, the Contexts `+` button, or the Command Palette (`Qlik Forge: Connect Tenant`).
4. Enter the tenant URL, confirm the context name, choose **Personal API Key** or **OAuth M2M Client**, and paste the secret into the masked input.
5. After the connection toast, expand a space and run **Download App** on an app, or **Download All Apps in Space**.
6. Edit the unbuilt files, then **Safe Build**. If you changed the load script, run **Push Load Script**. Use **Reload App** only when the data model or script must run.
7. Use **Update All Downloaded Apps** to refresh every app already in the workspace.

Connect Tenant runs:

```bash
qlik context create <name> --server https://my-tenant.eu.qlikcloud.com --server-type cloud --api-key <api-key>
qlik context use <name>
qlik user me --json
```

OAuth uses `--oauth-client-id` and `--oauth-client-secret` instead of `--api-key`. Secrets are masked in the UI and redacted from logs and error messages.

## qlik-forge CLI

Agents and CI should call the standalone CLI instead of raw `qlik-cli`. Every command supports `--json`.

The extension installs the CLI. In a new VS Code or Cursor terminal, run `qlik-forge`. Elsewhere, run `~/.qlik-forge/bin/qlik-forge` (`qlik-forge.cmd` in the same folder on Windows). The extension updates these files each time it starts. Node.js is not needed.

Without the extension, for example in CI or a cloud agent, download [qlik-forge.vsix](https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/qlik-forge.vsix), unzip it, and run `node extension/dist/cli.js`. That needs Node.js 20 or newer.

```bash
qlik-forge --help
qlik-forge unbuild <app-id> --json
qlik-forge inspect "apps/<App name>/src" --json
qlik-forge build <app-id> --files "apps/<App name>/src/measures.json" --json
qlik-forge push-script <app-id> --json              # shows the change
qlik-forge push-script <app-id> --approved --json   # replaces the script
qlik-forge format --json
qlik-forge check --json
qlik-forge reload <app-id> --wait --json
qlik-forge sandbox <app-id-or-name> --json
```

`build` and `push-script` compare with the cloud app first and exit with `10` if they would overwrite changes you have not downloaded. Run `qlik-forge compare <app-id> --json` to see them, and pass `--force` to push anyway. `push-script` also exits with `12` and shows the change until you pass `--approved`.

If a reload fails, `reload --wait` and `sandbox` print the last 20 lines of the script log. With `--json`, `error.log` holds the full log.

Exit codes: `3` dirty git, `4` Access Denied, `5` stray app, `6` forbidden file, `7` unlicensed Data Products, `8` qlik-cli not found, `9` sandbox app is not in the personal space, `10` build or push-script would overwrite cloud changes, `11` check found errors, `12` a person must approve the change first, `13` the folder was downloaded from another tenant than the active one.

## AI agents

Run **Qlik Forge: Set Up AI Agents** from the Command Palette or the Spaces & Apps menu, or `qlik-forge agents init` in a terminal. Commit the files it writes, so that colleagues get them too:

| File | Purpose |
| --- | --- |
| `AGENTS.md` | How to use `qlik-forge`, and when to ask a person. Claude Code, Cursor, Copilot, and Codex read it. |
| `.qlik-forge/FORMAT.md` | How measures, dimensions, sheets, and load scripts are written |
| `.claude/settings.json` | Makes Claude Code ask you before the commands below |
| `CLAUDE.md` | Changed only if you already have one: imports `AGENTS.md`, which Claude Code otherwise ignores |

Your own text and settings in these files are kept. Run the command again after an update to get the latest instructions.

Agents are told to ask you before they replace a load script (`--approved`), overwrite changes made in Qlik Cloud (`--force`), or switch tenant (`contexts use`). `push-script` and `build` stop by themselves without those flags, and every command that changes Qlik Cloud stops when another tenant is active. Claude Code also shows you a prompt for them, unless it runs with permission checks turned off. Other agents follow their own approval settings, so keep approval of terminal commands on.

## Data Products

On activation, Connect Tenant, Switch Context, and Refresh, Qlik Forge checks whether Data Products are available. It inspects `qlik license overview --json` when the current user can read it, then probes the Data Products list through `qlik item ls --resourceType dataproduct --json` and `qlik raw get data-governance/data-products --json` if needed. The extension sets `qlikForge.hasDataProducts` from that result. The Data Products view and its menu commands appear only when the context key is true.

Download writes:

- `data-products/<Data Product Name>/product.json` with id, name, description, spaceId, datasetIds, apiConsumableDatasetIds, glossaryIds, and activation status
- `README.md` when the product includes a readme
- `documentation.md` from `qlik data-governance data-product export-documentation` when the product is activated and export is available

Safe Build never passes `--config`, `--script`, `--variables`, `--connections`, `--app-properties`, or `--no-data`. It always passes `--no-reload`. The load script stays in `qlik cloud/`. Only **Push Load Script**, the personal sandbox, and an opted-in deploy workflow send it to an app.

## Personal Sandbox (Build & Reload)

Qlik Code can reload a working copy in your personal space. Qlik Forge goes further: **Test in Personal Sandbox (Build & Reload)** pushes the full local app — `qlik cloud/<App name>.app.qvs` plus `measures.json`, `dimensions.json`, and `objects/*.json` — into a personal-space app named `[Sandbox] <App name>`, then reloads it.

The first run creates the sandbox with `qlik app create --attributes-name "[Sandbox] <App name>"` and stores `sandboxAppId` / `sandboxAppName` on the app entry in `.qlik-forge/manifest.json` right away, so a retry after a failure reuses the same app. Later runs reuse that same sandbox app. If the sandbox was deleted, Qlik Forge recreates it. Reuse reads `qlik app get --json` and checks `attributes`, `resourceAttributes`, and space metadata. Qlik Cloud leaves out the space for apps in the personal space, so when it is missing, the app must also be in the list from `qlik app ls --spaceId personal`. A missing `spaceId` is not treated as personal by itself, except for an app that Qlik Forge has just created there. If the app is in a shared or managed space, or personal-space membership cannot be verified, the command aborts.

Right-click an app in **Spaces & Apps**, a `qlik cloud/*.app.qvs` file, or an `apps/<App>/src` folder, or run the Command Palette command. On success, use **Open in Qlik Cloud**. Agents can run `qlik-forge sandbox <appIdOrName> --json`.

GitHub Actions deploy continues to use `appId` only. It never builds or reloads `sandboxAppId`.

## GitOps / GitHub Actions

Run **Qlik Forge: Generate GitHub Deploy Workflow** from the Command Palette or the Spaces & Apps view menu. It shows the tenant, the repository, and everything it will change, and waits for your confirmation. It then:

1. Creates a trusted machine-to-machine OAuth client named `Qlik Forge deploy: <owner>/<repo>` in the active tenant.
2. Signs in as the client. Qlik Cloud creates the client's bot user at that point.
3. Adds the bot user to the spaces that the downloaded apps need, and checks that it can open the apps and has, or can automatically get, a Professional license.
4. Saves the three OAuth secrets below in the GitHub repository.
5. Opens a pull request that adds only `.github/workflows/qlik-deploy.yml`. Merge it to turn deployment on. Merging it deploys nothing by itself. Your branch, your files, and your other changes stay as they are.

You need:

- the Tenant Admin role in the tenant
- the [GitHub CLI](https://cli.github.com), signed in with `gh auth login` to an account that can manage secrets in the repository
- a repository on github.com as the `origin` remote, with its top folder open

If GitHub refuses the pull request, the command writes the workflow file to the open folder, so that you can commit and push it. The GitHub CLI needs the `workflow` permission to open it: `gh auth refresh -h github.com -s workflow`.

If something else is missing, the command says what, and offers **Set Up by Hand**. That writes the workflow for **OAuth M2M Secrets** or an **API Key Secret**, and names the GitHub secrets to add.

| Space | Role for the client |
| --- | --- |
| Shared space of each downloaded app | Can edit |
| The same space, when `deployScript` is `true` | Can edit data in applications |
| Managed space, when `autoPublish` is `true` | Can publish |

The client's user also takes one Professional license. Qlik Cloud assigns it automatically when one is free and dynamic assignment is on. Otherwise, the command says what to do. It only reads the licenses, and never assigns or removes one. If a deploy fails with `403 Forbidden`, check the space role and the license.

Apps in a personal space cannot be deployed, because the client cannot reach them.

Run the command again after you add apps from other spaces, or turn on `autoPublish` or `deployScript`. It reuses the client, creates a new secret, and deletes the old ones. **Update Workflow Only** just opens a pull request with the latest workflow. If a pull request from Qlik Forge is already open, it is updated. If a step fails, the message says what was created, and running the command again continues from there.

The client secret is never shown, logged, or written to disk, and is not passed as a command argument. Everyone who can push to the repository can use the client through a workflow. To remove the access, delete the client in Qlik Cloud under **Administration > OAuth**, and its bot user under **Users**.

Required secrets:

| Auth style | GitHub secrets |
| --- | --- |
| OAuth M2M (recommended) | `QLIK_TENANT_URL`, `QLIK_OAUTH_CLIENT_ID`, `QLIK_OAUTH_CLIENT_SECRET` |
| API key | `QLIK_TENANT_URL`, `QLIK_API_KEY` |

The generated workflow:

- On `pull_request` to `main`, fails if `script.qvs`, `script.txt`, `variables.json`, or `variable.json` exists under `apps/*/src/`, and checks that every JSON file under `apps/*/src/` parses. It then downloads the Qlik Forge release that generated the workflow and runs [app checks](#app-checks). Only problems that `main` does not already have are reported, as annotations on the changed files. New errors fail the check.
- On `push` to `main` (and `workflow_dispatch`), finds apps whose `measures.json`, `dimensions.json`, or `objects/*.json` changed, resolves `appId` from `.qlik-forge/manifest.json` or `resource-map.json`, installs qlik-cli, authenticates with the selected secrets, and Safe Builds only those changed files.

Deploy uses the same Safe Build rules as the extension: refuse leftover script or variable files under `apps/*/src/`, pre-flight `qlik app object properties` with data, abort on Access Denied, `qlik app build --no-reload` with only the changed `--measures` / `--dimensions` / `--objects` files, and a post-build `qlik app ls --name "<id>"` stray-app check that fails the job if the listing command exits non-zero. The workflow resolves `appId` only and never builds `sandboxAppId`. Secret values are read from GitHub Secrets and are never printed.

Publishing to a managed space is opt-in and runs only after a successful Safe Build on `push` to `main` or `workflow_dispatch`. Pull requests never publish.

`.qlik-forge/manifest.json` controls that behavior:

```json
{
  "version": 1,
  "defaults": { "autoPublish": false, "deployScript": false },
  "apps": [
    {
      "appId": "dev-app-id",
      "appName": "Sales",
      "srcPath": "apps/Sales/src",
      "scriptPath": "qlik cloud/Sales.app.qvs",
      "autoPublish": true,
      "deployScript": true,
      "publishedAppId": "published-app-id",
      "targetSpaceId": "managed-space-id"
    }
  ]
}
```

- `defaults.autoPublish` defaults to `false`, so merges update the development app only.
- Per-app `autoPublish` overrides the default when set. Effective value: `app.autoPublish ?? defaults.autoPublish ?? false`.
- When effective `autoPublish` is `true` and `publishedAppId` is set, the workflow runs `qlik app publish update <appId> --targetId <publishedAppId>`.
- When effective `autoPublish` is `true` and only `targetSpaceId` is set, the workflow runs `qlik app publish create <appId> --spaceId <targetSpaceId>` for a first publish. After that, set `publishedAppId` so later merges republish the same managed-space app.
- If `autoPublish` is `true` and neither `publishedAppId` nor `targetSpaceId` is set, the deploy step fails and names the missing manifest fields.
- Load scripts are deployed only when `deployScript` is `true` for the app, or in `defaults` when the app does not set it. The workflow then runs `qlik app script set` for changed files under `qlik cloud/`. It does not reload the app, and it does not check whether the script changed in the cloud.
- Clean Unbuild and Update All Apps preserve existing `defaults`, `autoPublish`, `deployScript`, `publishedAppId`, `targetSpaceId`, `sandboxAppId`, and `sandboxAppName` values.

## App checks

| Check | Severity |
| --- | --- |
| Invalid JSON | error |
| Two measures, dimensions, or objects share an id | error |
| An object refers to a master measure, dimension, or visualization that is not in the downloaded files | warning |
| A load script line seems to contain a password or key | warning |
| Two measures, or two dimensions, share a name or a definition | warning |
| A measure or dimension has no description | info |

The checks read local files only, and need no Git repository or connection to Qlik Cloud. Only errors fail a pull request. The editor updates them when you save or download. Turn them off with `qlikForge.checks.enabled`.

`qlik-forge check [app-id-or-name]` runs the same checks. Add `--since <commit>` to report only what that commit does not already have. It exits with `11` when it finds errors.

To accept a load script line that is not a secret, add `// qlik-forge-ignore` to it. The secret check looks for common patterns and cannot find every password. It never prints the value.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `qlikForge.cliPath` | `qlik` | Path to the qlik-cli executable |
| `qlikForge.unbuild.directory` | `""` | Layout root; empty uses the workspace root and writes `apps/<App name>/src` plus `qlik cloud/<App name>.app.qvs` |
| `qlikForge.unbuild.requireCleanGit` | `true` | Abort a single-app unbuild, or skip that app in a batch, when the target path has uncommitted git changes |
| `qlikForge.unbuild.stripTimestamps` | `true` | Remove the volatile fields listed below after unbuild |
| `qlikForge.unbuild.timestampFields` | exact volatile list | `createdDate`, `modifiedDate`, `publishTime`, `lastReloadTime`, `qLastReloadTime`, `qSavedInProductVersion`, `modifiedByUserId`, `createdByUserId`, `qFileTime` |
| `qlikForge.unbuild.redactSecrets` | `true` | Blank password/secret/token fields in JSON/YAML |
| `qlikForge.checks.enabled` | `true` | Show [app checks](#app-checks) in the Problems panel |
| `qlikForge.updates.enabled` | `true` | Check GitHub for a new version once a day |
| `qlikForge.build.publishSheets` | `false` | Publish unpublished sheets after a successful build |
| `qlikForge.reload.pollIntervalMs` | `2000` | Delay between reload status polls |
| `qlikForge.reload.timeoutMs` | `600000` | Reload wait timeout |

`--no-data` is used for Clean Unbuild (`qlik app unbuild --no-data`) and for read-only object listing (`qlik app object ls --no-data`) when publishing sheets. Pre-flight `qlik app object properties`, Safe Build, Personal Sandbox script set, publish, and reload open or write the app with data and never pass `--no-data`.

`src/` always drops script and variable files. The load script is stored in `qlik cloud/`.

## Architecture

```
src/core/         Standalone TypeScript: qlik-cli runner, parsers, layout, unbuild cleanup, inspector
src/cli/          Standalone qlik-forge CLI for agents and CI (`dist/cli.js`)
src/extension/    Thin VS Code / Cursor layer: tree views, commands, webview
skills/qlik-forge Instructions and file format that Set Up AI Agents adds to app repositories
test/             Unit tests and fixtures; no live tenant required
```

`src/core` and `src/cli` have zero VS Code imports. The VS Code UI, the `qlik-forge` CLI, and the generated GitHub Actions workflow all share the same core engine.

## Development

```bash
npm install
npm run compile
npm test
npm run lint
npm run typecheck
npm run package
```

Press F5 in VS Code / Cursor to launch an Extension Development Host.

## Publishing a Release

Merging a new version to `main` publishes it:

1. Run `npm version <version> --no-git-tag-version` and move the **Unreleased** entries in `CHANGELOG.md` under that version.
2. Open a pull request and merge it.
3. The **Release** workflow typechecks, lints, tests, packages the `.vsix`, and creates the GitHub Release `v<version>`. The file is attached twice: as `qlik-forge-<version>.vsix`, and as `qlik-forge.vsix` for the install command.

Building the release takes about a minute after the merge. Until it is on the releases page, the install command still gives the previous version.

To publish again after a failed run, open **Actions** → **Release** → **Run workflow** and leave **tag** empty. Pushing a `v*` tag that matches `package.json` also works.

Optional repository secrets enable marketplace publishing after the GitHub Release:

| Secret | Effect |
| --- | --- |
| `OVSX_PAT` | Publish the `.vsix` to [Open VSX](https://open-vsx.org/) |
| `VSCE_PAT` | Publish the `.vsix` to the [VS Code Marketplace](https://marketplace.visualstudio.com/) |

If a secret is unset, that publish step is skipped. The GitHub Release still publishes, so users can install from the `.vsix`.

### Tests

Vitest covers:

- CLI argument builders and output parsers
- Tenant URL normalization, context creation commands, secret redaction, and connection verification
- GitHub deploy setup: space roles, secret handling, repeat runs, and failures
- GitHub deploy workflow generation, overwrite protection, forbidden-file checks, and Safe Build flags
- Pre-flight open check with data (build must not run)
- Safe Build flag guard, forbidden-file scan under `apps/*/src/`, and stray-app check
- Unbuild layout, timestamp cleanup, stale objects, and private-sheet sorting
- Manifest / `resource-map.json` discovery
- Automation list parsing and download cleanup
- Data Products license/capability detection (`true` vs `false`), parsing, and download layout
- `qlik-forge` CLI argument parsing, `--json` output, and guardrail exit codes
- Personal sandbox create/reuse/recreate, shared-space guardrail, reload log reporting, and manifest preservation
- Batch skip/fail behavior
- Sidebar sort order, active tenant display, and folder and tenant mismatch
- Inspector parsing against a realistic unbuilt-app fixture

## Limitations

- Depends on the local `qlik-cli` binary. Connect Tenant creates contexts from an API key or OAuth M2M client; there is no interactive browser login UI.
- `qlik app unbuild` is still experimental in qlik-cli and omits bookmarks, media, and some personal content.
- Connection passwords are not exported by qlik-cli; Qlik Forge still redacts leftover secret-like fields.
- Sheet publish uses `qlik app object publish` and needs engine access to the app.
- Safe Build updates objects, measures, and dimensions from `src/`. It does not pass the load script; use Push Load Script for that.

## License

MIT
