# Qlik Forge

Work with Qlik Cloud apps as files in git, from VS Code or Cursor. Download an app, edit its measures, dimensions, sheets, and load script, see what changed, and build it back safely.

- **People** use the Qlik Forge view in the editor.
- **AI agents** use the `qlik-forge` command. See [AI agents](#ai-agents).
- **Teams** check pull requests and deploy merges with GitHub Actions. See [Deploy with GitHub Actions](docs/deploy.md).

Qlik Forge runs [`qlik-cli`](https://qlik.dev/toolkits/qlik-cli/) for you. If you mainly edit load scripts, [Qlik for VS Code](https://marketplace.visualstudio.com/items?itemName=QlikTechInc.qlik-code) may be enough. The two work side by side.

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

The last line shows the installed version, for example `qlik-forge.qlik-forge@0.14.0`. It should match the newest version on the [releases page](https://github.com/KarlRikardLarsson/qlik-forge/releases). VS Code also reports success when it installs the version you already had, so check that line and not the success message.

From 0.13.0, Qlik Forge checks for a new release once a day and shows an **Update** button. Run **Qlik Forge: Check for Updates** to check now, or run the install command again. To turn the daily check off, set `qlikForge.updates.enabled` to `false`.

For Cursor, replace `code` with `cursor`.

If `code` is not found on macOS, run **Shell Command: Install 'code' command in PATH** from the VS Code Command Palette first. To install without a terminal, download [qlik-forge.vsix](https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/qlik-forge.vsix), open Extensions, click `...`, then **Install from VSIX...**.

Reload the window if the **Qlik Forge** view does not appear.

## Get started

You need [qlik-cli](https://qlik.dev/toolkits/qlik-cli/) and a team login or a personal API key for your Qlik Cloud tenant.

1. Open a folder, preferably a git repository, and click the **Qlik Forge** icon in the activity bar.
2. Click **Create Context**. Paste a team login, or use a client ID and secret or an API key. See [Create a context](#create-a-context).
3. Expand a space and click **Download App** on an app.
4. Edit the files, then click **Safe Build** on the app. You see your changes and confirm them before anything is sent.
5. If you changed the load script, right-click the app and choose **Push Load Script**, then **Reload App**.

### Create a context

A context is a connected Qlik Cloud tenant. qlik-cli stores it on your computer. Until you have one, the Qlik Forge view shows these three buttons. They are also in its `...` menu and in the Command Palette:

| Command | What it does |
| --- | --- |
| **Create Context** | Connects a tenant with a team login, a client ID and secret, or an API key. A tenant admin can create the team login at the same time. |
| **Create GitHub Integration** | Lets the open folder's GitHub repository deploy its apps when you merge to `main`. See [Deploy with GitHub Actions](docs/deploy.md). |
| **Create Both** | Both in one go, for a tenant admin |

A **team login** is an OAuth client that everyone who works on the apps shares, and that the [GitHub deploy](docs/deploy.md) uses too. It connects as a bot user and not as you, so your own private sheets do not end up in the download.

A tenant admin sets it up once:

1. Open the folder for this tenant's apps. If a tenant is connected, the next step offers it first, and needs no new key.
2. Run **Create Both**, or **Create Context** and choose **Personal API Key** if you do not use GitHub. Enter the tenant's URL. The button above the key's box opens the tenant, where you [create the key](https://help.qlik.com/en-US/cloud-services/Subsystems/Hub/Content/Sense_Hub/Admin/mc-generate-api-keys.htm).
3. Choose to create the team login. **Create Both** also lists the GitHub integration, which needs a github.com remote and the [GitHub CLI](https://cli.github.com). Then choose the spaces the team works in.
4. Confirm the list of changes. At the end, choose **Copy Team Login**, and save the line in the team's password manager. It holds a secret, so keep it out of chats and git.

This computer then uses the team login. Your API key is only needed to change the setup, so you can delete it in Qlik Cloud when you are done. To do one part later, run **Create Team Login** from the Command Palette, or **Create GitHub Integration**. They use an admin's login that is still on this computer, or ask for a key.

Everyone else runs **Create Context**, chooses **Team Login**, and pastes the line.

- The team login only sees the spaces it was added to. To add more, an admin runs **Create Team Login** again.
- It takes one Professional license, however many people use it.
- Qlik Cloud shows changes as made by the bot user, not by the person.
- **Test in Personal Sandbox** builds and reloads, but nobody can open the sandbox of a bot user. Use your own API key to look at it.
- To use a client you already have, run **Create Context** and choose **Client ID and Secret**. It must allow machine-to-machine (M2M). If it sees no spaces, add its user to them in Qlik Cloud, and check that it has a license.
- When someone leaves the team, create a new secret, share it, and delete the old one in Qlik Cloud under **Administration > OAuth**. Qlik Cloud allows five secrets for each client.

## What you can do

Right-click an app in the list, or run a command from the Command Palette and pick the app.

| Command | What it does |
| --- | --- |
| **Download App** | Writes the app to files. Stops if the files have changes that are not in git. |
| **Download All Apps in Space**, **Update All Downloaded Apps** | The same for several apps. Skips an app with changes, and continues if one fails. |
| **Compare with Cloud** | Lists what differs from the cloud app, and who changed it: you, or someone in the cloud |
| **Safe Build** | Sends only the files you changed, after you confirm. Warns before it overwrites changes made in the cloud. |
| **Push Load Script** | Replaces the app's load script, after you confirm |
| **Test in Personal Sandbox** | Builds and reloads a personal copy named `[Sandbox] <App name>`. The real app is not touched. |
| **Reload App** | Reloads the app. If it fails, **Show Log** opens the full script log. |
| **Open Inspector** | A searchable overview of the script, sheets, fields, and master items |
| **Publish Sheet** | Publishes one sheet, or every unpublished sheet |
| **Switch Tenant** | Switches to, adds, or removes a context. You can also click the tenant in the status bar. |
| **Create Context**, **Create Both**, **Create Team Login** | See [Create a context](#create-a-context) |
| **Test Browser Login (Preview)** | Tries a login in the browser instead of an API key, as a tenant admin. An admin approves a test app in the tenant, and the test otherwise only reads. |
| **Set Up AI Agents** | See [AI agents](#ai-agents) |
| **Create GitHub Integration** | See [Deploy with GitHub Actions](docs/deploy.md) |

The view also lists **Automations**, and **Data Products** when the tenant has them. Download them with the button on each row.

Apps marked **local** are downloaded to the open folder. Apps in managed spaces are published copies, so change the development app and publish it again.

### Safety

- Each download records its tenant. If another tenant is active, Qlik Forge asks before it changes anything.
- Before it builds, Qlik Forge checks that you can open the app, because qlik-cli otherwise creates an empty app.
- Safe Build never sends the load script, variables, or connections, and never reloads the app.
- Passwords and tokens in downloaded JSON and YAML are blanked. Variables are not downloaded.
- API keys and secrets are never shown or logged.

## Files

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

The checks read local files only, and need no Git repository or connection to Qlik Cloud. Only errors fail a pull request. The editor updates them when you save or download. Turn them off with `qlikForge.checks.enabled`.

`qlik-forge check [app-id-or-name]` runs the same checks. Add `--since <commit>` to report only what that commit does not already have. It exits with `11` when it finds errors.

To accept a load script line that is not a secret, add `// qlik-forge-ignore` to it. The secret check looks for common patterns and cannot find every password. It never prints the value.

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

## Command line

The extension installs `qlik-forge` in new terminals in the editor. Elsewhere, run `~/.qlik-forge/bin/qlik-forge` (`qlik-forge.cmd` on Windows). Without the extension, for example in CI, unzip [qlik-forge.vsix](https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/qlik-forge.vsix) and run `node extension/dist/cli.js` with Node.js 20 or newer.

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

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `qlikForge.cliPath` | `qlik` | Path to qlik-cli, if it is not on `PATH` |
| `qlikForge.unbuild.directory` | empty | Folder for downloads. Empty uses the open folder. |
| `qlikForge.unbuild.requireCleanGit` | `true` | Stop a download that would replace changes that are not in git |
| `qlikForge.build.publishSheets` | `false` | Publish unpublished sheets after a Safe Build |
| `qlikForge.checks.enabled` | `true` | Show [app checks](#app-checks) in the Problems panel |
| `qlikForge.updates.enabled` | `true` | Check for a new version once a day |

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Limitations

- `qlik app unbuild` is experimental in qlik-cli, and leaves out bookmarks, media, and some personal content.
- Safe Build updates objects, measures, and dimensions. Use Push Load Script for the script.
- Create Context needs a team login, an API key, or an OAuth client. There is no sign-in through the browser.

## License

MIT
