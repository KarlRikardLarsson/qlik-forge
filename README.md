# Hypersmith

Work with Qlik Cloud apps as files in git, from VS Code or Cursor. Download an app, edit its measures, dimensions, sheets, and load script, see what changed, and build it back safely.

- **People** use the Hypersmith view in the editor.
- **AI agents** use the `hypersmith` command. See [AI agents](#ai-agents).
- **Teams** check pull requests and deploy merges with GitHub Actions. See [Deploy with GitHub Actions](docs/deploy.md).

Hypersmith runs [`qlik-cli`](https://qlik.dev/toolkits/qlik-cli/) for you. If you mainly edit load scripts, [Qlik for VS Code](https://marketplace.visualstudio.com/items?itemName=QlikTechInc.qlik-code) may be enough. The two work side by side.

Hypersmith was called Qlik Forge before 0.23.0. See [Coming from Qlik Forge](#coming-from-qlik-forge).

How this repository measures success: [docs/project-goals.md](docs/project-goals.md).

## Install

Run one command. It downloads the latest [release](https://github.com/KarlRikardLarsson/qlik-forge/releases/latest) and installs it in VS Code.

Windows (PowerShell):

```powershell
iwr -UseBasicParsing https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/hypersmith.vsix -OutFile "$env:TEMP\hypersmith.vsix"; if ($?) { code --install-extension "$env:TEMP\hypersmith.vsix" --force; code --list-extensions --show-versions | where { $_ -match "hypersmith" } }
```

macOS or Linux:

```bash
curl -fsSL -o /tmp/hypersmith.vsix https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/hypersmith.vsix && code --install-extension /tmp/hypersmith.vsix --force && code --list-extensions --show-versions | grep hypersmith
```

The last line shows the installed version, for example `hypersmith.hypersmith@0.32.0`. It should match the newest version on the [releases page](https://github.com/KarlRikardLarsson/qlik-forge/releases). VS Code also reports success when it installs the version you already had, so check that line and not the success message.

Hypersmith checks for a new release once a day and shows an **Update** button. Run **Hypersmith: Check for Updates** to check now, or run the install command again. To turn the daily check off, set `hypersmith.updates.enabled` to `false`.

For Cursor, replace `code` with `cursor`.

If `code` is not found on macOS, run **Shell Command: Install 'code' command in PATH** from the VS Code Command Palette first. To install without a terminal, download [hypersmith.vsix](https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/hypersmith.vsix), open Extensions, click `...`, then **Install from VSIX...**.

Reload the window if the **Hypersmith** view does not appear.

### Coming from Qlik Forge

Update as usual, or run the install command above. Hypersmith removes the old extension and asks you to reload the window. The old version may first say that the update was not installed. You can ignore that.

Everything you have keeps working:

- Settings that start with `qlikForge.` count until you set the same one under `hypersmith.`.
- Repositories keep `.qlik-forge/` and `qlik-forge.verify.json`. New ones get `.hypersmith/` and `hypersmith.verify.json`.
- Deploy workflows on GitHub keep running, and a tenant keeps its `Qlik Forge` OAuth client.
- The `qlik-forge` command stays on computers that have it.

## Get started

You need an API key of your own for your Qlik Cloud tenant. Hypersmith can install [qlik-cli](https://qlik.dev/toolkits/qlik-cli/) for you.

1. Open a folder, preferably a git repository, and click the **Hypersmith** icon in the activity bar.
2. Click **Get started**. If qlik-cli is missing, install it. Then enter the tenant URL. Hypersmith opens the tenant's API keys page. Generate a key, choose the longest expiry (at least 90 days), copy it, and choose **Use copied key**. See [Create a context](#create-a-context).
3. Click **Download** on an app, edit the opened `measures.json`, then click **Test in dev**. You see your changes and confirm them before anything is sent. When GitHub is connected, **Send for review** asks someone to publish the change.

A tenant admin can set up GitHub deploy after the first download. GitHub deploys changed load scripts by default. Set `"deployScript": false` in `.hypersmith/manifest.json` to leave an app's script alone. See [Deploy with GitHub Actions](docs/deploy.md). To check data on pull requests, run **Set Up Data Checks**. If you changed the load script, right-click the app and choose **Update Load Script**, then **Reload App**. The **Get started with Hypersmith** walkthrough lists the same three steps.

### Create a context

A context is a connected Qlik Cloud tenant. qlik-cli stores it on your computer. Until you have one, the Hypersmith view shows these three buttons. They are also in its `...` menu and in the Command Palette:

| Command | What it does |
| --- | --- |
| **Connect Tenant** | Connects a tenant as yourself, with your API key. Client ID and Secret is the Advanced button on the URL box. |
| **Connect GitHub** | Lets the open folder's GitHub repository deploy its apps when a review is published. See [Deploy with GitHub Actions](docs/deploy.md). |
| **Create Both** | Both in one go, with one API key, for a tenant admin |

You work as **yourself**, so your sandboxes land in your own personal space, and Qlik Cloud shows your changes as yours. Everyone on the team connects with a key of their own.

The first **Connect Tenant**, download, or **Switch Tenant** in a folder writes `"tenant": { "url", "context" }` in `.hypersmith/manifest.json`. The URL is the tenant. The context name is the local login for that tenant. That folder then uses its own tenant, so another window can stay on a different customer. The file never stores a key. A colleague who clones the folder gets **Connect Tenant** with the tenant URL already filled in, and only pastes a key.

After the tenant URL, Hypersmith opens `https://<tenant>/settings/api-keys`. Generate a key with the longest expiry, copy it, and choose **Use copied key**. You can still paste the key. If the key lasts less than 90 days, Hypersmith warns once; an admin can raise the maximum under **Administration > Settings > Security > API keys**. If the key expires within 7 days, **Renew** repeats the same flow. **Switch Tenant** lists each context with its host and expiry, and **Add tenant...** connects another. Switching never asks for a key again. If your profile has no API keys, ask a tenant admin to let you create them. See [create the key](https://help.qlik.com/en-US/cloud-services/Subsystems/Hub/Content/Sense_Hub/Admin/mc-generate-api-keys.htm).

**GitHub** uses an OAuth client of its own, named `Hypersmith`. The tenant URL and client ID are repository variables; the client secret is a GitHub secret. A tenant admin sets it up once for each repository. If you are not an admin, Hypersmith copies a request for your admin, and you can paste the client ID and secret they send:

1. Open the folder for this tenant's apps.
2. Run **Create Both**, or **Connect GitHub** if you are connected already. It needs the [GitHub CLI](https://cli.github.com). It helps you sign in, and publishes the folder to a private repository if it is not on GitHub yet.
3. Choose the spaces that GitHub deploys to, if no apps are downloaded yet. Otherwise the apps decide.
4. Confirm the list of changes, and merge the pull request at the end.

- **From an earlier version:** if the status bar shows a tenant that ends with `-team`, you use the login that the team shared. Click it and choose **Connect as Yourself**. **Test in Personal Sandbox** offers the same. The shared login keeps working until an admin deletes its secret in Qlik Cloud under **Administration > OAuth**. Keep the secret that GitHub uses. The repository variable `QLIK_OAUTH_SECRET_HINT` names it.
- For a computer that nobody works on, run **Connect Tenant** and choose **Advanced**. The client must allow machine-to-machine (M2M). If it sees no spaces, add its user to them in Qlik Cloud, and check that it has a license.

## What you can do

Right-click an app in the list, or run a command from the Command Palette and pick the app.

| Command | What it does |
| --- | --- |
| **Download App** | Writes the app to files. Stops if the files have changes that are not in git. |
| **Download All Apps in Space**, **Update All Downloaded Apps** | The same for several apps. Skips an app with changes, and continues if one fails. |
| **Compare with Cloud** | Lists what differs from the cloud app, and who changed it: you, or someone in the cloud |
| **Test in dev** | Sends only the files you changed, after you confirm. Warns before it overwrites changes made in the cloud. |
| **Send for review** | Saves the changed files and asks for a review, with a plain description of the measure and script changes |
| **Approve & publish** | Publishes the open review |
| **Update Load Script** | Replaces the app's load script, after you confirm |
| **Test in Personal Sandbox** | Builds and reloads a personal copy named `[Sandbox] <App name>`. The real app is not touched. |
| **Reload App** | Reloads the app. If it fails, **Show Log** opens the full script log. |
| **Open Inspector** | A searchable overview of the script, sheets, fields, and master items |
| **Publish Sheet** | Lists the app's private sheets, and makes the ones you choose public |
| **Switch Tenant** | Switches to, adds, or removes a context. You can also click the tenant in the status bar. |
| **Connect Tenant**, **Create Both** | See [Create a context](#create-a-context) |
| **Set Up AI Agents** | See [AI agents](#ai-agents) |
| **Connect GitHub** | See [Deploy with GitHub Actions](docs/deploy.md) |

The view also lists **Automations**, and **Data Products** when the tenant has them. Download them with the button on each row.

A downloaded app shows **Draft**, **In review**, **Published**, or **Failed**. Apps in managed spaces are published copies, so change the development app and publish it again.

### Safety

- Each download records its tenant. If another tenant is active, Hypersmith asks before it changes anything.
- Before it builds, Hypersmith checks that you can open the app, because qlik-cli otherwise creates an empty app.
- Test in dev never sends the load script, variables, or connections, and never reloads the app.
- Your private sheets stay out of the files. See [Private sheets](#private-sheets).
- Passwords and tokens in downloaded JSON and YAML are blanked. Variables are not downloaded.
- API keys and secrets are never shown or logged.

## Files

```
apps/<App name>/src/                 unbuild output (no script, no variables)
qlik cloud/<App name>.app.qvs        load script
automations/<Automation name>.json   downloaded automations
data-products/<Data Product Name>/   product.json, optional README.md and documentation.md
.hypersmith/manifest.json            downloaded app ids, paths, and optional autoPublish settings
.hypersmith/baseline/                content hashes from your last download or build; ignored by git
resource-map.json                    read if present; never rewritten
```

If two apps share a name, the second one downloaded is written to `apps/<App name> (<short id>)/src/` and `qlik cloud/<App name> (<short id>).app.qvs`. An app keeps its folder if it is renamed in Qlik Cloud.

### Private sheets

A download leaves out sheets that are not public, and names them. They are then not in git, not in Test in dev, and not in a deploy. To include one, publish it with **Publish Sheet** and download the app again.

- A private sheet that is already in the files stays there, such as a new sheet that you built from a file. To take one out that an earlier version downloaded, delete its file and commit. The next downloads leave it out.
- An app in your personal space keeps all its sheets.

Compare with Cloud uses the baseline to tell your changes from changes made in the cloud. It also treats the version in your latest git commit as known, so deploys from GitHub Actions are not reported as someone else's changes. An app downloaded before this feature existed has no baseline until you download or build it again, so some differences may be reported as cloud changes.

Fields that change on every download, such as `modifiedDate`, are removed so that git shows only real changes. Data products and automations are never changed in the cloud.

## App checks

| Check | Severity |
| --- | --- |
| Invalid JSON | error |
| Two measures, dimensions, or objects share an id | error |
| An object refers to a master measure, dimension, or visualization that is not in the downloaded files | warning |
| A load script line seems to contain a password or key | warning |
| Two measures, or two dimensions, share a name or a definition | warning |
| A measure or dimension has no description | info |

The checks read local files only, and need no Git repository or connection to Qlik Cloud. Only errors fail a pull request. The editor updates them when you save or download. Turn them off with `hypersmith.checks.enabled`.

`hypersmith check [app-id-or-name]` runs the same checks. Add `--since <commit>` to report only what that commit does not already have. It exits with `11` when it finds errors.

To accept a load script line that is not a secret, add `// hypersmith-ignore` to it. The secret check looks for common patterns and cannot find every password. It never prints the value.

## AI agents

Run **Hypersmith: Set Up AI Agents** from the Command Palette or the Spaces & Apps menu, or `hypersmith agents init` in a terminal. Commit the files it writes, so that colleagues get them too:

| File | Purpose |
| --- | --- |
| `AGENTS.md` | How to use `hypersmith`, and when to ask a person. Claude Code, Cursor, Copilot, and Codex read it. |
| `.hypersmith/FORMAT.md` | How measures, dimensions, sheets, and load scripts are written |
| `.claude/skills/hypersmith-qlik-tenant/SKILL.md` | Which tenant this folder uses. Also written to `.agents/skills/` |
| `.claude/settings.json` | Lets Claude Code run `hypersmith` and `qlik --context`, and asks before the commands below |
| `CLAUDE.md` | Changed only if you already have one: imports `AGENTS.md`, which Claude Code otherwise ignores |

Your own text and settings in these files are kept. Run the command again after an update to get the latest instructions.

Agents are told to ask you before they replace a load script (`--approved`), overwrite changes made in Qlik Cloud (`--force`), or switch tenant (`contexts use`). `push-script` and `build` stop by themselves without those flags, and every command that changes Qlik Cloud stops when another tenant is active. Claude Code also shows you a prompt for them, unless it runs with permission checks turned off. Other agents follow their own approval settings, so keep approval of terminal commands on.

## Command line

The extension installs `hypersmith` in new terminals in the editor. Elsewhere, run `~/.hypersmith/bin/hypersmith` (`hypersmith.cmd` on Windows). Without the extension, for example in CI, unzip [hypersmith.vsix](https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/hypersmith.vsix) and run `node extension/dist/cli.js` with Node.js 20 or newer.

```bash
hypersmith --help
hypersmith unbuild <app-id> --json
hypersmith inspect "apps/<App name>/src" --json
hypersmith build <app-id> --files "apps/<App name>/src/measures.json" --json
hypersmith push-script <app-id> --json              # shows the change
hypersmith push-script <app-id> --approved --json   # replaces the script
hypersmith format --json
hypersmith check --json
hypersmith reload <app-id> --wait --json
hypersmith sandbox <app-id-or-name> --json
hypersmith verify-data init [--space <id>] [--app <id>] [--merge] --json
hypersmith verify-data [app-id-or-name] --json
```

`verify-data` copies app variables into the temporary sandbox, checks anchor row counts and numeric field sums, and diffs configured KPIs under the same bookmark or island-selection context in both apps. Empty-in-both measures are `NOT_CHECKED` with a reason unless `failOnNotChecked` is true. See [Opt-in PR sandbox data verification](docs/deploy.md#opt-in-pr-sandbox-data-verification).

`build` and `push-script` compare with the cloud app first and exit with `10` if they would overwrite changes you have not downloaded. Run `hypersmith compare <app-id> --json` to see them, and pass `--force` to push anyway. `push-script` also exits with `12` and shows the change until you pass `--approved`.

If a reload fails, `reload --wait` and `sandbox` print the last 20 lines of the script log. With `--json`, `error.log` holds the full log.

Exit codes: `3` dirty git, `4` Access Denied, `5` stray app, `6` forbidden file, `7` unlicensed Data Products, `8` qlik-cli not found, `9` sandbox app is not in the personal space, `10` build or push-script would overwrite cloud changes, `11` check found errors, `12` a person must approve the change first, `13` the folder was downloaded from another tenant than the active one, `14` `verify-data` failed (reload, model health, or KPI assertions).

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `hypersmith.cliPath` | `qlik` | Path to qlik-cli, if it is not on `PATH` |
| `hypersmith.unbuild.directory` | empty | Folder for downloads. Empty uses the open folder. |
| `hypersmith.unbuild.requireCleanGit` | `true` | Stop a download that would replace changes that are not in git |
| `hypersmith.build.publishSheets` | `false` | Make the sheets in Test in dev public. Your other private sheets stay private. |
| `hypersmith.checks.enabled` | `true` | Show [app checks](#app-checks) in the Problems panel |
| `hypersmith.updates.enabled` | `true` | Check for a new version once a day |

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md). Design principles: [docs/design-principles.md](docs/design-principles.md).

## Limitations

- `qlik app unbuild` is experimental in qlik-cli, and leaves out bookmarks, media, and some personal content.
- Test in dev updates objects, measures, and dimensions. Use Update Load Script for the script.
- Connect Tenant needs an API key or an OAuth client. There is no sign-in through the browser.

## License

MIT

Hypersmith is an independent project. It is not affiliated with or endorsed by Qlik. Qlik, Qlik Sense, and Qlik Cloud are trademarks of QlikTech International AB.
