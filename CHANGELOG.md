# Changelog

## Unreleased

## 0.32.0

- **Download App**, downloading a whole space, and **Update All Downloaded Apps** find where each app is published, and save it as `publishedAppId` and `targetSpaceId` in `.hypersmith/manifest.json`. They keep values that are already there, and do not turn on `autoPublish`. An app with several published copies gets a message that lists them, and none is chosen. ([#35](https://github.com/KarlRikardLarsson/qlik-forge/pull/35))

## 0.31.0

- Default actions say **Test in dev** and **Update Load Script**. The Spaces & Apps list starts with the Qlik and GitHub connection rows, and a downloaded app shows Draft, In review, Published, or Failed. After the first successful test, **Connect GitHub** is offered once. ([#32](https://github.com/KarlRikardLarsson/qlik-forge/pull/32))
- **Send for review** saves the changed files and opens a review with a plain description. **Approve & publish** publishes that review. Sign-in uses the VS Code GitHub session, with an existing GitHub login as the fallback. `hypersmith review` and `hypersmith status` do the same from the command line. ([#33](https://github.com/KarlRikardLarsson/qlik-forge/pull/33))

## 0.30.0

- A folder stores its tenant in `.hypersmith/manifest.json` as `"tenant": { "url", "context" }`. The URL is the tenant and the context name is a local hint. A leftover `.hypersmith/tenant.json` is copied into the manifest once and deleted. The file never stores a key. The deploy workflow reads `tenant.url` and falls back to `QLIK_TENANT_URL`. ([#27](https://github.com/KarlRikardLarsson/qlik-forge/pull/27))
- The `hypersmith` CLI walks up to the bound manifest and always passes that tenant's `--context` to qlik-cli. If the context is missing locally, it stops and says to open the folder in VS Code and run **Connect Tenant**. `hypersmith qlik` runs any other qlik-cli command with the same context. ([#28](https://github.com/KarlRikardLarsson/qlik-forge/pull/28))
- **Set Up AI Agents** installs the tenant skill from one template and fills the bound URL from the manifest. Claude Code may run `hypersmith` and `qlik --context`. `qlik context use` is no longer pre-approved. ([#29](https://github.com/KarlRikardLarsson/qlik-forge/pull/29))

## 0.29.0

- After a successful **Push Load Script**, offer **Create GitHub Integration**. Once a tenant is connected, that command stays in the Spaces & Apps menu even before the first build. ([#22](https://github.com/KarlRikardLarsson/qlik-forge/pull/22))
- **Create GitHub Integration** commits and pushes the deploy workflow. If `main` cannot be updated, it opens a pull request. A missing `workflow` scope is refreshed before the push, and a refused push offers **Fix GitHub Permission**. The result is one summary with **Open in GitHub**, and the secrets page is not opened. ([#23](https://github.com/KarlRikardLarsson/qlik-forge/pull/23))
- Changed load scripts deploy unless `deployScript` is `false`. A missing key deploys the script. If the script in Qlik differs from the last deployed version, the run warns that the cloud edit was overwritten and still deploys. An opted-out app is skipped with a warning that names the app. ([#24](https://github.com/KarlRikardLarsson/qlik-forge/pull/24))
- A folder stores its tenant URL and context name in `.hypersmith/tenant.json`. Calls from that folder pass `--context`, so another window can stay on a different customer. A clone whose context is missing opens **Connect Tenant** with the tenant already known and asks only for a key. ([#25](https://github.com/KarlRikardLarsson/qlik-forge/pull/25))

## 0.28.1

- Connect Tenant and clipboard pickup accept a real Qlik API key. Real keys carry audience `qlik.api`, not the tenant host, and a missing expiry is left to the expiry reminder. ([#20](https://github.com/KarlRikardLarsson/qlik-forge/pull/20))

## 0.28.0

- Keep the first run to one hint at a time: **Install qlik-cli** is the missing-CLI action, the Spaces menu stays short until the first Safe Build, a copied API key is used from the key prompt, and GitHub setup waits until after that first build. ([#15](https://github.com/KarlRikardLarsson/qlik-forge/pull/15))
- Name the connect command **Connect Tenant**, put Client ID and Secret behind **Advanced**, make **Build** the Safe Build primary action, open the Get started walkthrough from **Open Get Started**, and show a short id when two apps share a name. ([#16](https://github.com/KarlRikardLarsson/qlik-forge/pull/16))
- After **Set Up Data Checks**, offer **Run data checks** so the first check does not need a terminal command. ([#17](https://github.com/KarlRikardLarsson/qlik-forge/pull/17))
- GitHub setup shows one sentence before it starts, with **Details** for the full list. Progress can be cancelled. A failure says what was already created and offers **Try GitHub Again**, without HTTP codes or internal client type names. ([#18](https://github.com/KarlRikardLarsson/qlik-forge/pull/18))

## 0.27.0

- Renew checks a replacement API key on a temporary context before it updates the existing one. A rejected key leaves the previous context and key in place. ([#10](https://github.com/KarlRikardLarsson/qlik-forge/pull/10))
- Create and update a Qlik context from a short-lived config file, so the API key and OAuth client secret stay off process arguments and logs. ([#11](https://github.com/KarlRikardLarsson/qlik-forge/pull/11))
- Clipboard pickup and paste accept only a JWT with an expiry whose audience, when present, is the tenant being connected. ([#12](https://github.com/KarlRikardLarsson/qlik-forge/pull/12))
- Create Context, Create Both, and Get started share one missing-CLI prompt with **Install qlik-cli** and **Set CLI Path**. ([#13](https://github.com/KarlRikardLarsson/qlik-forge/pull/13))

## 0.26.0

- Open the tenant API keys page after the tenant URL, pick up a copied Qlik API key from the clipboard, validate it, and warn when it expires in less than 90 days. Remind when the current key expires within 7 days, and renew into the same context. **Switch Tenant** lists host and expiry. ([#7](https://github.com/KarlRikardLarsson/qlik-forge/pull/7))
- Set up GitHub Actions with an M2M client: tenant admins create the client; others copy a request and paste the client ID and secret. Save `QLIK_TENANT_URL` and `QLIK_OAUTH_CLIENT_ID` as repository variables and `QLIK_OAUTH_CLIENT_SECRET` as a secret, then verify the client credentials grant. ([#7](https://github.com/KarlRikardLarsson/qlik-forge/pull/7))

## 0.25.0

- Add a first-run E2E journey that starts with an empty home and no `qlik` on `PATH`. CI fails if first-run steps, prompts, time to first Safe Build, or dead ends get worse than the recorded baseline. ([#1](https://github.com/KarlRikardLarsson/qlik-forge/pull/1))
- Make connect, download, and Safe Build the first-run path. Create Context stops when qlik-cli is missing. After connect, Hypersmith expands the first shared space and shows **Download** on apps that are not downloaded yet. Download opens `measures.json`. Safe Build with no edits offers **Open Files**. ([#2](https://github.com/KarlRikardLarsson/qlik-forge/pull/2))
- Add **Get started** as the empty-view action, install qlik-cli into `~/.hypersmith/bin` when it is missing, and offer **Create GitHub Integration** after the first download. ([#4](https://github.com/KarlRikardLarsson/qlik-forge/pull/4))
- Add **Set Up Data Checks**, which writes `hypersmith.verify.json` from the downloaded apps, and the **Get started with Hypersmith** walkthrough: connect, download, Safe Build. A missing verify config names **Set Up Data Checks**. ([#5](https://github.com/KarlRikardLarsson/qlik-forge/pull/5))

## 0.24.0

- Let a pull request declare expected verify-data measure or anchor changes in `hypersmith.verify-changes.json` (or `qlik-forge.verify-changes.json`). Set `id` to the pull request number so the declaration applies only to that pull request. A leftover file on `main` does not apply, and a later pull request can declare the same KPI again with its own `id`. Without `id`, only names added since the pull request base apply. A declaration waives only the difference from the baseline. min/max violations, the dimension cap, evaluation errors, and model-health failures still fail. ([#68](https://github.com/KarlRikardLarsson/qlik-forge/pull/68))
- Skip the generated sandbox data verification job when a pull request only changes documentation. Renames are compared on both the old and new path, so moving a relevant file into `docs/` still runs the check. Any other changed file still runs the check, and the job log says why it ran or skipped.
- Apply numeric KPI context selections as numbers, confirm that requested selections are actually in force, and fail when a `$(variable)` used by a checked measure expands empty or to a search with no date or number, such as `>=<=`. Unused variables and unused branches of a variable definition do not fail the check. The job log prints the current selections, `Only()` of those fields, and the values of the variables those measures use. Set `HYPERSMITH_VERIFY_DIAGNOSTICS=1` to also dump every app variable and probe alternate KPI contexts.
- Allow `rowContextDimension` in the verify config so a blank grand-total measure can be compared per value of a configured field. The previous `Structure Line` fallback remains when the field is not configured.

## 0.23.0

- Qlik Forge is now called **Hypersmith**, because Qlik's trademark policy does not allow "Qlik" in the name of someone else's product. The extension, the `hypersmith` command, the settings, and the download have the new name.
- Hypersmith removes the old extension when it starts, and asks you to reload the window. When you update from 0.22.0 or earlier with the **Update** button, the old version may say that the update was not installed. You can ignore that.
- What you have keeps working: settings under `qlikForge.`, the `.qlik-forge/` folder and `qlik-forge.verify.json` in repositories, deploy workflows on GitHub, the `Qlik Forge` OAuth client in a tenant, `// qlik-forge-ignore` comments, and the `qlik-forge` command on computers that have it. New repositories and tenants get the new names. **Set Up AI Agents** replaces the old block in `AGENTS.md`.

## 0.22.0

- Make `qlik-forge verify-data` compare master measures under the same evaluation context in the baseline app and the sandbox: apply a default bookmark when one exists, otherwise configured or discovered `Select*` island selections, then let variables expand in the engine. `verify-data init` records those island defaults. Empty measures stay `NOT_CHECKED` only with a printed reason. Measures that are blank at grand total but defined per `Structure Line` are compared row by row. `qlik app eval --selections` is skipped when qlik-cli 4.1.0 does not support that flag. ([#65](https://github.com/KarlRikardLarsson/qlik-forge/pull/65))
- Stop `qlik-forge verify-data` from hanging with no output: print each qlik-cli call and Engine wait while it runs, fail Engine websocket waits with a timed-out message, kill a hung qlik-cli after its command timeout, and fail the command after 40 minutes. The generated GitHub sandbox verification job now has `timeout-minutes: 45` and a concurrency group so live verify runs do not overlap.
- Fix live Engine reads that timed out on large replies: assemble fragmented Engine websocket messages, and keep the session open after one timed-out call so later KPI checks do not each wait 30 seconds. The 40-minute command timeout now exits instead of leaving the process running until the GitHub job is cancelled.
- Keep completed Engine KPI cells, including null, `NaN`, and blank `qNum`/`qText` cells, instead of falling back to `qlik app eval` after a selection context is applied. An Engine error stays `EVAL_ERROR`. Published-app metadata merges `qlik app tables` with `GetTablesAndKeys` so island tables omitted by `GetTablesAndKeys` still get row-count anchors.
- Retry sandbox `qlik app build` when Qlik Cloud closes the Engine websocket with a transient protocol error.
- Delete leftover verify sandbox apps by `resourceId`, including after a failed run, and run that cleanup again with `if: always()`.

## 0.21.1

- Fix `qlik-forge verify-data` DataFiles copy for load scripts that build `lib://DataFiles/` paths from `$1`..`$9` parameters or `$(variable)` expansion, as in `SET vXLSXfile = 'lib://DataFiles/$1.xlsx'` and `FROM '$(vXLSXfile(KPI_Structure))'`. Unresolved dynamic paths and statically named files missing from the baseline space are warnings, and the summary lists copied and skipped files. ([#61](https://github.com/KarlRikardLarsson/qlik-forge/pull/61))
- Make `qlik-forge verify-data` KPI checks meaningful: copy app variables from `src/` or the baseline app into the sandbox, read hypercube cell values instead of session object ids, add table-row and numeric-field anchors, support per-measure `dimension` and `selections`, and report empty-in-both measures as `NOT_CHECKED` instead of a pass. ([#62](https://github.com/KarlRikardLarsson/qlik-forge/pull/62))
- Fix live `qlik-forge verify-data` against a published baseline app: fall back when `qlik app data metadata` returns 404, open the app with data, expand or evaluate `$(variable)` expressions, and keep Engine sessions available for KPI checks. ([#63](https://github.com/KarlRikardLarsson/qlik-forge/pull/63))

## 0.21.0

- Fix `qlik-forge verify-data` against a live tenant: close qlik-cli stdin in the generated GitHub workflow so empty Actions stdin is not read as a JSON body; copy `lib://DataFiles/` files from the baseline app space into the sandbox space before reload; evaluate KPIs through an Engine session hypercube with no dimensions (falling back to variable expansion plus `qlik app eval`); treat identical non-numeric baseline and sandbox values as `n/a = n/a`; and report a measure evaluation crash as `EVAL_ERROR` instead of data drift.
- The simulated `verify-data` journey now diffs KPIs against a baseline: matching values exit 0, drifted values exit 14, and the temporary sandbox app is deleted afterwards. The simulated qlik-cli covers `qlik app eval` and `qlik app rm`.
- Add `docs/design-principles.md` and `docs/project-goals.md`, with README pointers.

## 0.20.0

- Add `qlik-forge verify-data`: opt-in sandbox data verification configured by `qlik-forge.verify.json`. It creates a temporary sandbox app, builds and reloads the local load script and objects, checks data model health (synthetic keys, circular loops, empty tables, and expected tables), evaluates KPI measures against bounds, tolerances, and an optional baseline app, and deletes the temporary app afterwards. Exits with code `14` when verification fails, and writes Markdown or `--json` summaries.
- Add `qlik-forge verify-data init`: scan workspace apps (or `--space` / `--app` targets) for Master Measures and user tables to scaffold `qlik-forge.verify.json`, with `--merge` for non-destructive updates and `--force` to overwrite.
- The generated GitHub deploy workflow includes an opt-in `verify-data` pull-request job that writes a KPI diff table to `$GITHUB_STEP_SUMMARY` when `qlik-forge.verify.json` and Qlik secrets are present. **Create GitHub Integration** and **Create Both** now offer an optional Master Measure scan to include `qlik-forge.verify.json` in the setup pull request.

## 0.19.0

- You now work as yourself, and the shared OAuth client is only for GitHub. **Create Both** connects you with your own API key, and uses the same key once to create the client that goes to GitHub Secrets. **Create Context** only connects you. **Create GitHub Integration** leaves your own login as it is.
- **Test in Personal Sandbox** works in your own personal space. If you still use the login that the team shared, it offers **Connect as Yourself** instead of a sandbox that nobody can open. **Switch Tenant** offers it too. A sandbox that belongs to the shared login or to a colleague is left alone, and you get your own.
- **Create Team Login** is gone, and so is Team Login in Create Context. A team login that is already on a computer keeps working.
- Fix: private sheets stay out of downloads, and so out of git, Safe Build, and deploys. The download names the ones it left out. Before, they were downloaded like any other sheet, because qlik-cli does not mark them in the files. A private sheet that is already in your files stays: delete its file to take it out. The folders `other-private` and `cli-private` are gone.
- Fix: **Publish Sheet** lists the private sheets and publishes the ones you choose. Before, leaving the box empty published every sheet of yours. The setting `qlikForge.build.publishSheets` now only publishes sheets that are in the build.
- When no apps are downloaded yet, Create GitHub Integration asks which spaces GitHub deploys to. If the GitHub part fails, **Try GitHub Again** continues with the same client.

## 0.18.0

- Fix deploys from GitHub that failed with "Could not open app ... with data" for apps without an app properties object. When an app really does not open, the log now shows what qlik-cli says. Get the fix with **Create GitHub Integration** and **Update Workflow Only**, and merge the pull request.
- A deploy also sends what earlier failed runs did not. Before, a run only sent the changes of its own push. Runs no longer overlap, and running an old one again does not send old content over newer content.
- To send whole apps, run the workflow by hand on GitHub under **Actions**, and enter their folder names or `all`.
- **Update Workflow Only** no longer needs a tenant admin's login.
- **Create Both** checks GitHub before it creates anything. If the folder has no GitHub repository, or the GitHub CLI is missing or not signed in, it says so and helps: it opens the sign-in, or publishes the folder to a new private repository after you confirm. It goes on without GitHub only when you choose **Continue Without GitHub**. Before, it left GitHub out and only a small notification said so.
- Create Both ends with a result for both parts, and buttons for the pull request and the repository's secrets. If only GitHub failed, **Try GitHub Again** repeats that part with the same client.
- **Create GitHub Integration** offers the same help.
- Test Browser Login (Preview) is gone. A login in the browser cannot create the client that the team and GitHub share, so the setup keeps using an API key once per tenant.

## 0.17.2

- **Test Browser Login (Preview)**, in the Command Palette, tries a login without an API key: you log in to Qlik Cloud in the browser and approve. It registers an app named "Qlik Forge (login test)" in the tenant, which a tenant admin has to approve and can delete afterwards. Otherwise it only reads: it lists spaces, and downloads one app to a temporary folder that it deletes. It does not keep the login or change your contexts.

## 0.17.1

- **Create Both** and **Create GitHub Integration** stop before they create anything when the open folder or its repository belongs to another tenant, and ask for the right folder. That is the case when the apps were downloaded from another tenant, none of them are in this one, or the repository already has Qlik secrets that Qlik Forge did not create for this tenant. Before, Create GitHub Integration could continue, and replace the secrets.
- **Create Context** and **Create Both** first offer the connected tenant, and then need no new API key.
- When the active login is the team login or not a tenant admin's, the setup commands say so, and offer an admin's login for the same tenant that is already on this computer before they ask for a key. Your active login stays the same.

## 0.17.0

- **Create Context**, **Create GitHub Integration**, and **Create Both** are at the top of the `...` menu, and are buttons in the empty view when no tenant is connected. Create Context replaces Connect Tenant, and offers a tenant admin the team login only. Create GitHub Integration replaces Generate GitHub Deploy Workflow. Create Both is for a tenant admin, and does both in one go. Existing keyboard shortcuts keep working.
- Without a context, Create GitHub Integration offers Create Both instead of an error.
- Create Context lists **Client ID and Secret** by that name, and explains how to get one. After you connect with a client that cannot see any spaces, it says what to do.
- **Create Team Login** is now only in the Command Palette.

## 0.16.0

- **Connect Tenant** sets up a new tenant in one go. After a tenant admin connects with an API key, it offers to create the team login and to set up GitHub deploys for the open folder, with one confirmation. Either part can be left out.

## 0.15.0

- **Create Team Login** lets a tenant admin create one OAuth client that the whole team uses, add it to spaces, and copy it as one line. Colleagues paste the line in **Connect Tenant**. Your own private sheets stay out of downloads, and the team takes one license.
- The GitHub setup uses the same client. Running it again deletes only GitHub's old secret, never the team's. A repository that already has its own client keeps it until you create a team login and set up GitHub again.
- **Test in Personal Sandbox** warns when you are connected with an OAuth client, because nobody can open the sandbox of a bot user.
- Faster: Qlik Forge no longer runs `qlik version` before every command, and lists spaces, downloads apps, and prepares builds with several calls at the same time.
- Commands run from the Command Palette show a list of apps to pick from. Before, they asked you to type an app id.
- **Switch Tenant** can also remove a tenant. The Contexts section and the Open Settings command are gone.
- Timestamps and secrets are now always removed from downloads. The settings `unbuild.stripTimestamps`, `unbuild.timestampFields`, `unbuild.redactSecrets`, `reload.pollIntervalMs`, and `reload.timeoutMs` are gone, and the former defaults apply.
- Fix Open Inspector showing another app when the list refreshed while its menu was open.
- Fix app checks not updating when you save a file in an app that was just downloaded, on Linux.
- A download without an open folder now says to open one.
- Shorter README. The details of deployment moved to `docs/deploy.md`.

## 0.14.0

- **Generate GitHub Deploy Workflow** adds the workflow to the repository in a pull request that contains only that file. Before, you had to commit and push it yourself. Your branch and your other changes stay as they are. If GitHub refuses the pull request, the file is written to the open folder as before.
- The GitHub setup checks whether the deploy user has, or can automatically get, a Professional license, and says what to do if not. It does not assign or remove licenses.
- When Qlik Cloud refuses an app with `403 Forbidden`, the deploy workflow names the two likely causes: the space role and a missing license. Choose **Update Workflow Only** to add this to an existing repository.

## 0.13.1

- Fix app checks showing errors on normal apps. The list of charts that every sheet stores is no longer taken for a missing master visualization.
- App checks report a missing master item or a possible password as a warning, not an error, so they no longer turn files red or fail a pull request.
- The password check no longer flags comparisons such as `Token = 'A1'`, addresses joined from variables, or comments that mention a password.

## 0.13.0

- **Generate GitHub Deploy Workflow** now does the whole setup after one confirmation: it creates an OAuth client in the active tenant, gives it access to the spaces of the downloaded apps, checks that it can sign in, saves the GitHub secrets, and writes the workflow. It needs the Tenant Admin role and the GitHub CLI. Without them, it offers the earlier manual steps.
- Check for a new release once a day, and show an **Update** button that installs it. **Check for Updates** does the same at any time. Turn the daily check off with `qlikForge.updates.enabled`.

## 0.12.0

- Fix **Test in Personal Sandbox** stopping with "could not be verified as a personal-space app". Qlik Cloud leaves out the space for apps in the personal space, so Qlik Forge now looks for the app in the list of personal apps. Apps in shared and managed spaces are still refused.
- A failed sandbox attempt no longer leaves an extra `[Sandbox]` app behind each time. The next attempt reuses the app that was created.
- App rows show only daily actions: **Download App**, or **Show Files in Explorer** and **Safe Build**. The rest is in the right-click menu.
- Published apps in managed spaces have no buttons on the row. Right-click to download a copy, or to reload after a confirmation.
- App rows show the number of errors or warnings from the app checks, and **Show Problems** opens them.
- Fix a download that could write into the folder of another app with the same name when only `resource-map.json` recorded that app.

## 0.11.0

- Add **Set Up AI Agents** and `qlik-forge agents init`: add instructions, a description of the file format, and approval rules to an app repository, so that Claude Code, Cursor, Copilot, and Codex can work in it.
- The extension installs the `qlik-forge` command. It works in new VS Code terminals, and as `~/.qlik-forge/bin/qlik-forge` elsewhere. Node.js and a clone of this repository are no longer needed.
- **Changed:** `qlik-forge push-script` shows the change and exits with `12` until you pass `--approved`.
- Add `qlik-forge format [appIdOrName]`: write local files with the formatting of a download.
- Fix long `--json` output that could be cut off when another program reads it.
- Add app checks for broken references to master items, duplicate ids, names, and definitions, missing descriptions, invalid JSON, and passwords in load scripts. They appear in the Problems panel, and `qlik-forge check` runs them from the command line. Turn them off in the editor with `qlikForge.checks.enabled`.
- The generated deploy workflow runs the checks on pull requests and reports only new problems. New errors fail the check. Run Generate GitHub Deploy Workflow again to add this to an existing workflow.
- Simpler sidebar: **Spaces & Apps** comes first and the other sections start collapsed. The **Local Files** view is removed. Apps downloaded to the open folder are marked **local** instead. **Clean Unbuild** is now called **Download App**.
- Show the active tenant and the open folder, and ask before working in a tenant that the folder was not downloaded from. `qlik-forge build`, `push-script`, `reload`, and `sandbox` exit with code `13` instead.
- **Update All Downloaded Apps** has a download icon, so it no longer looks like **Refresh**.

## 0.10.0

- When a reload fails, show the script log. **Reload App** and the personal sandbox write the full log to the Qlik Forge output and offer **Show Log**. `qlik-forge reload --wait` and `sandbox` print the last 20 lines, and return the full log in `error.log` with `--json`.
- Fix garbled characters such as `å` in long qlik-cli output.
- Add **Push Load Script** and `qlik-forge push-script <appId>`: replace the load script of the development app after a diff and a confirmation. It does not reload the app. Exits with code `10` if the cloud script changed since the last download, unless `--force` is set.
- The generated deploy workflow can push changed load scripts. Set `deployScript` to `true` in `.qlik-forge/manifest.json`, then run Generate GitHub Deploy Workflow again.
- Add **Compare with Cloud** and `qlik-forge compare <appId>`: list what differs between the local files and the cloud app, and which side changed since the last download or build. The extension opens a diff for each item.
- Add an extension icon, and replace the activity bar icon with the same mark: a Q with a hammer.
- Safe Build in the extension now lists the changes and asks before it builds. It warns when the cloud app changed since the last download, and pushes only files with local changes.
- `qlik-forge build` exits with code `10` when it would overwrite cloud changes that were not downloaded. Pass `--force` to build anyway.
- Add a **Local Files** view with the downloaded apps, load scripts, automations, and data products. It works without a tenant connection.
- The Inspector shows the load script (tabs, connections, sources, stored files), the fields and expressions of each object, objects inside containers, and master visualizations. Clicking a name opens it in the file. `qlik-forge inspect --json` returns the same details.
- Sort spaces, apps, automations, and data products by name, with å, ä, and ö after z. Spaces are grouped by type: personal, shared, data, then managed.
- Each space type has its own colored icon: personal, shared, data, and managed.
- Downloads create `other-private/` and `cli-private/` only when there are private sheets to put in them, and remove empty ones left by earlier downloads.

## 0.9.0

- Install or update with one command that downloads the latest GitHub Release. Merging a new version to `main` publishes the release.
- Safe Build never falls back to another app's folder. An app without local source must be downloaded first.
- Give two apps with the same name separate folders, and match manifest entries by app id. The second app is written to `apps/<App name> (<short id>)/src`.
- Refuse Safe Build when a measures, dimensions, bookmarks, or object file is not valid JSON.
- Push only the object files passed to `qlik-forge build --files`, and only the changed ones in the generated deploy workflow.
- Abort a download when git cannot report the state of the working tree, instead of treating it as clean.
- List more than 100 spaces, apps, automations, and data products.
- Generated deploy workflow: include app names with non-ASCII characters, publish correctly when only `targetSpaceId` is set, and find apps by their manifest `srcPath`. Run Generate GitHub Deploy Workflow again to update an existing workflow file.
- Remove the semantic layer generator: the **Create Semantic Layer from Data Product** command, `qlik-forge semantic-layer init`, and `--overwrite`. Existing `semantic-layers/` files are left alone.
- Remove the `qlikForge.build.noReload` setting, which had no effect. Safe Build always passes `--no-reload`.
- Ship one copy of the compiled code in the `.vsix` instead of two.

## 0.8.0

- Add Test in Personal Sandbox (Build & Reload): create or reuse `[Sandbox] <App name>` in the personal space, push script plus measures/dimensions/objects, and reload.
- Track `sandboxAppId` and `sandboxAppName` in `.qlik-forge/manifest.json` without changing the development `appId` used by GitHub Actions.
- Add `qlik-forge sandbox <appIdOrName> [--no-reload] [--json]` and the Command Palette / Explorer / sidebar entry points.
- Point package metadata at the public GitHub repository.
- Make Safe Build scan `apps/<App>/src/` for leftover script and variable files in the extension, CLI, and core.
- Verify personal sandbox apps from `qlik app get` space metadata, including `resourceAttributes`, instead of treating a missing `spaceId` as personal.
- Fail the generated deploy workflow when `qlik app ls --name "<id>"` exits non-zero during the stray-app check.

## 0.7.0

- Add a standalone `qlik-forge` CLI (`dist/cli.js`) with `--json` output and guardrail exit codes for agents and CI.
- Bundle `skills/qlik-forge/SKILL.md` so coding agents call `qlik-forge` instead of raw `qlik-cli`.

## 0.6.0

- Add a license-aware Data Products view that stays hidden unless `qlikForge.hasDataProducts` is true.
- Detect tenant capability with `qlik license overview --json` and Data Products API probes on activation and context changes.
- Download data products to `data-products/<Data Product Name>/` and scaffold semantic layers under `semantic-layers/` and `qlik cloud/`.

## 0.5.0

- Add optional `autoPublish` support in `.qlik-forge/manifest.json`, defaulting to development-app deploys only.
- Preserve `defaults`, `autoPublish`, `publishedAppId`, and `targetSpaceId` when Clean Unbuild or Update All Apps refreshes a manifest entry.
- Generated GitHub deploys republish with `qlik app publish update` or publish with `qlik app publish create` after a successful Safe Build on `main`.

## 0.4.0

- Add Generate GitHub Deploy Workflow for PR checks and Safe Build deploys on merge to `main`.
- Support OAuth M2M or API key GitHub Secrets, and ask before overwriting an existing workflow.

## 0.3.0

- Add Connect Tenant: create, activate, and verify a qlik-cli context from the Contexts view or Command Palette.
- Add Remove Context with a confirmation dialog.
- Redact API keys and OAuth client secrets from logged commands and error messages.

## 0.2.0

- Download apps into `apps/<App name>/src/` and write the load script to `qlik cloud/<App name>.app.qvs`.
- Drop script and variable files from `src/`, strip the exact volatile field list, remove stale objects, and sort private sheets.
- Track downloads in `.qlik-forge/manifest.json` and read `resource-map.json` without rewriting Qlik Code fields.
- Add an Automations view with single and bulk download.
- Add Download All Apps in Space and Update All Downloaded Apps.
- Align Safe Build: no `--config` / `--script` / `--variables` / `--connections` / `--app-properties`, always `--no-reload`, pre-flight with data, and a post-build stray-app check.

## 0.1.0

- Initial v1: contexts and spaces/apps views, clean unbuild, safe build, reload polling, sheet publish, and master-item inspector.
