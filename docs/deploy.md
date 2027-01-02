# Deploy with GitHub Actions

After the first download, a tenant admin can run **Hypersmith: Create GitHub Integration** from the Command Palette or the `...` menu of the Spaces & Apps view. **Create Both** connects the tenant first, then sets up GitHub. It shows the tenant, the repository, and everything it will change, and waits for your confirmation. It then:

1. Creates a trusted machine-to-machine OAuth client named `Hypersmith` in the active tenant. If another repository already created it, this repository gets a secret of its own for it. The client is only for GitHub: your own login on your computer stays as it is.
2. Signs in as the client. Qlik Cloud creates the client's bot user at that point.
3. Adds the bot user to the spaces that the downloaded apps need, or to the ones you choose when no apps are downloaded yet, and checks that it can open the apps and has, or can automatically get, a Professional license.
4. Saves `QLIK_TENANT_URL` and `QLIK_OAUTH_CLIENT_ID` as repository variables, and `QLIK_OAUTH_CLIENT_SECRET` as a secret. Then it signs in with the client credentials grant and checks that those names exist.
5. Writes `.github/workflows/qlik-deploy.yml`, commits it, and pushes it to `main`. If `main` is protected or the push is rejected, it pushes a branch and opens a pull request. A repository with no commits yet gets the workflow in that first push.

You need:

- the Tenant Admin role in the tenant. If your login is not an admin's, the command copies a request for your admin and offers **Paste client ID and secret**. It still offers an admin login that is already on this computer
- the [GitHub CLI](https://cli.github.com), signed in to an account that can manage secrets in the repository. The command opens the sign-in if you need it
- a repository on github.com as the `origin` remote, with its top folder open. If the folder has no remote, the command can publish it to a new private repository, after you confirm the name and what is uploaded

Before the push, Hypersmith checks the GitHub CLI sign-in. If the `workflow` permission is missing, it says so and runs `gh auth refresh -h github.com -s workflow`, then `gh auth setup-git`, and pushes. If GitHub still refuses the workflow file, the message says that and offers **Fix GitHub Permission**. It does not open the repository secrets page. The result names the tenant, the deploy client, the saved variables and secret, and whether the workflow was pushed to `main` or a pull request was opened. **Open in GitHub** goes to the Actions run or the pull request.

The command stops before it creates anything when the folder or its repository seems to belong to another tenant: the apps were downloaded from another one, none of them are in this one, or the repository already has Qlik secrets that Hypersmith did not create for this tenant. Open the right folder. To move a repository to another tenant on purpose, or to replace secrets that you added by hand, first delete its secrets that start with `QLIK_` on GitHub.

If something else is missing, the command says what, and offers one next action: sign in to the GitHub CLI, refresh the `workflow` scope, ask a tenant admin, or assign a Professional license. **Set Up by Hand** writes the workflow for **OAuth M2M Secrets** or an **API Key Secret**, and names the GitHub credentials to add.

| Space | Role for the client |
| --- | --- |
| Shared space of each downloaded app | Can edit |
| The same space, unless `deployScript` is `false` | Can edit data in applications |
| Managed space, when `autoPublish` is `true` | Can publish |

The client's user also takes one Professional license. Qlik Cloud assigns it automatically when one is free and dynamic assignment is on. Otherwise, the command says what to do. It only reads the licenses, and never assigns or removes one. If a deploy fails with `403 Forbidden`, check the space role and the license.

Apps in a personal space cannot be deployed, because the client cannot reach them.

## Change it later

Run the command again after you add apps from other spaces, or turn on `autoPublish` or `deployScript`. It reuses the client, creates a new secret, and deletes the one GitHub had. The secrets of other repositories keep working. The repository variable `QLIK_OAUTH_SECRET_HINT` says which one is GitHub's. It does not hold the secret.

Earlier versions created a client for each repository, named `Hypersmith deploy: <owner>/<repo>`. Such a repository keeps its client until the tenant has the shared one. After that, the next setup moves it, and tells you which client to delete to free its license.

**Update Workflow Only** commits and pushes the latest workflow. It needs no tenant admin. If a step fails, the message says what was created, and running the command again continues from there.

The client secret is never shown, logged, or written to disk, and is not passed as a command argument. Everyone who can push to the repository can use the client through a workflow, in every space that the client is in. To remove only GitHub's access, delete its secret in Qlik Cloud under **Administration > OAuth**. To remove the access of all repositories, delete the client in Qlik Cloud under **Administration > OAuth**, and its bot user under **Users**.

## After a failed deploy

Fix the cause and push, or choose **Re-run failed jobs** on GitHub. The next successful run also sends what the failed one did not.

To send an app again in full, open **Actions > Qlik Deploy > Run workflow** on GitHub, and enter the names of its folders under `apps/`, separated by commas, or `all`. This replaces the measures, dimensions, sheets, and other objects of those apps with the ones on `main`, also if someone changed them in Qlik Cloud.

## Secrets

| Auth style | GitHub variables | GitHub secrets |
| --- | --- | --- |
| OAuth M2M (recommended) | `QLIK_TENANT_URL`, `QLIK_OAUTH_CLIENT_ID` | `QLIK_OAUTH_CLIENT_SECRET` |
| API key | | `QLIK_TENANT_URL`, `QLIK_API_KEY` |

The workflow still reads the tenant URL and client ID from secrets when an earlier setup saved them there.

## What the workflow does

- On `pull_request` to `main`, `pr-check` fails if `script.qvs`, `script.txt`, `variables.json`, or `variable.json` exists under `apps/*/src/`, and checks that every JSON file under `apps/*/src/` parses. It then downloads the Hypersmith release that generated the workflow and runs [app checks](../README.md#app-checks). Only problems that `main` does not already have are reported, as annotations on the changed files. New errors fail the check.
- On `pull_request` to `main` from the same repository, `verify-data` runs **opt-in sandbox data verification** when `hypersmith.verify.json` exists at the repository root and Qlik credentials are configured. It deploys the PR into a temporary sandbox app, reloads it, checks model health (`$Syn` synthetic keys, circular loops, empty or missing tables), compares configured KPI measures against an optional baseline app, writes the Markdown before/after diff table to `$GITHUB_STEP_SUMMARY`, and deletes the temporary sandbox app in a `finally` block. When `hypersmith.verify.json` or credentials are absent, the job skips cleanly.
- On `push` to `main` (and `workflow_dispatch`), finds apps whose `measures.json`, `dimensions.json`, or `objects/*.json` changed since the last successful run, resolves `appId` from `.hypersmith/manifest.json` or `resource-map.json`, installs qlik-cli, authenticates with the selected secrets, and Safe Builds only those changed files.

Deploy uses the same Safe Build rules as the extension: refuse leftover script or variable files under `apps/*/src/`, pre-flight `qlik app object properties` with data, abort on Access Denied, `qlik app build --no-reload` with only the changed `--measures` / `--dimensions` / `--objects` files, and a post-build `qlik app ls --name "<id>"` stray-app check that fails the job if the listing command exits non-zero. The workflow resolves `appId` only and never builds `sandboxAppId`. Secret values are read from GitHub Secrets and are never printed.

## Publish and deploy scripts

Publishing to a managed space is opt-in and runs only after a successful Safe Build on `push` to `main` or `workflow_dispatch`. Pull requests never publish.

`.hypersmith/manifest.json` controls that behavior:

```json
{
  "version": 1,
  "defaults": { "autoPublish": false, "deployScript": true },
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
- `defaults.deployScript` defaults to `true`. A missing `deployScript` key deploys the script. Set `"deployScript": false` on an app, or in `defaults`, to opt out.
- Load scripts deploy by default. The workflow runs `qlik app script set` for changed files under `qlik cloud/`. Git wins, and the deploy does not stop when the cloud script changed. If the script in Qlik differs from the last deployed version, the run adds a warning and a job-summary line that the cloud edit was overwritten. An app opted out with `deployScript: false` is skipped with a warning that names the app. It does not reload the app.
- Every download looks up where the app is published, and fills in `publishedAppId` and `targetSpaceId` when they are empty. It does not change `autoPublish`. If the app has several published copies, it lists them and saves none, so set `publishedAppId` to the one to update. If `targetSpaceId` is set, only copies in that space count. Your login must be able to see the managed space.
- Clean Unbuild and Update All Apps preserve existing `defaults`, `autoPublish`, `deployScript`, `publishedAppId`, `targetSpaceId`, `sandboxAppId`, and `sandboxAppName` values.

## Opt-in PR sandbox data verification

Generate `hypersmith.verify.json` automatically from your workspace or managed/shared space apps (or choose **Yes, generate hypersmith.verify.json** during **Create GitHub Integration**):

```bash
# Scan downloaded workspace apps (default; queries qlik-cli and falls back to local measures.json)
hypersmith verify-data init

# Scan specific space(s) or app(s) with a custom default % tolerance
hypersmith verify-data init --space <spaceId> --tolerance-pct 0.5

# Non-destructively merge newly added Master Measures without wiping custom tolerances
hypersmith verify-data init --merge
```

By default, generated Master Measure assertions use `tolerancePct: 0` (exact KPI parity). `verify-data init` also writes anchor checks: one row-count assertion per user table, and `Sum()` of numeric fact fields (`#Amount`, or fields tagged `$numeric`). Existing configs pick those anchors up with `verify-data init --merge`. You can adjust `tolerancePct`, `toleranceAbs`, `min`, `max`, `dimension`, `selections`, `failOnNotChecked`, or `expectedTables` per measure/app, and re-running with `--merge` preserves your customizations.

Example `hypersmith.verify.json` at the repository root:

```json
{
  "app": "Sales",
  "reloadTimeoutSec": 300,
  "modelHealth": {
    "forbidSyntheticKeys": true,
    "forbidCircularLoops": true,
    "requireNonEmptyTables": true,
    "expectedTables": ["Orders", "Customers"]
  },
  "failOnNotChecked": false,
  "anchors": [
    { "name": "Orders rows", "kind": "rowCount", "table": "Orders", "tolerancePct": 0 },
    { "name": "Sum(#Amount)", "kind": "sum", "field": "#Amount", "expression": "Sum([#Amount])", "tolerancePct": 0 }
  ],
  "measures": [
    { "name": "Total Revenue", "expression": "Sum(Revenue)", "tolerancePct": 1.0, "min": 0 },
    { "name": "Order Count", "expression": "Count(DISTINCT OrderID)", "toleranceAbs": 50, "min": 1 },
    { "name": "Revenue by Year", "expression": "Sum(Revenue)", "dimension": "Year", "selections": { "Region": ["North"] }, "tolerancePct": 0 }
  ]
}
```

Environment-specific IDs can be supplied via GitHub Secrets or Repository Variables (or CLI flags locally) so the config stays environment-agnostic:

| Variable / Secret | CLI flag | Purpose |
| --- | --- | --- |
| `QLIK_SANDBOX_SPACE_ID` | `--sandbox-space <id>` | Shared space for the temporary sandbox app (defaults to personal space) |
| `QLIK_BASELINE_APP_ID` | `--baseline-app <id>` | Baseline prod/test app ID for before/after KPI comparison (optional) |

Before reload, `verify-data` copies every `lib://DataFiles/` file named in the load script from the baseline app's space DataFiles connection into the sandbox space. It expands static `SET`/`LET` values and `$(variable)` / `$(variable(arg))` paths, and resolves `$1`..`$9` from `CALL` sites when the arguments are static. A path that stays dynamic is skipped with a warning, using a prefix glob when that is specific enough. A statically known file that is missing from the baseline space is also a warning; reload still fails if the file is required. The summary lists the files it copied and skipped.

App variables are copied into the sandbox from `apps/<App>/src/variables.json` when that file is present, otherwise from the baseline app. Copy happens before reload when the load script references those variables, and again before KPI evaluation. The summary lists the copied names.

Model health and row-count anchors read table metadata from `qlik app data metadata`. When that REST call returns 404, as published baseline apps can, verification falls back to `qlik app meta`, then `qlik app tables`, then Engine `GetTablesAndKeys`. When an Engine session is already open, `GetTablesAndKeys` is merged with those CLI sources so island tables missing from one reply still get row counts.

KPI values come from an Engine session hypercube. Evaluation reads the numeric or text cell, never a session object id. A completed empty Engine cell stays empty and is not retried through `qlik app eval`. A GUID or other non-value is `EVAL_ERROR`, not drift. Optional per-measure `dimension` evaluates one row per field value (capped, default 50) and compares row by row. Optional `selections` applies field values in the session before that measure runs.

Before comparing master measures, `verify-data` applies the same evaluation context to the baseline app and the sandbox. It uses the app default bookmark when one exists, otherwise `defaultBookmark` or `defaultSelections` from `hypersmith.verify.json`, otherwise one deterministic value per `Select*` island field. `verify-data init` records those island defaults. Variables such as `$(vD_CM)` then expand in the engine under that context. The check fails when a variable used by a checked measure expands empty or to a search with no date or number. The summary prints the context used. Set `HYPERSMITH_VERIFY_DIAGNOSTICS=1` to log every app variable and probe alternate selection contexts.

Anchor checks compare table row counts and `Sum()` of numeric fact fields. They do not depend on master measures.

When baseline and sandbox are both empty, the row is `NOT_CHECKED`. That is neither a pass nor a fail unless `failOnNotChecked` is true (default false). Each `NOT_CHECKED` row prints why, including the context that was applied. The summary reports `Checked N / M measures, K not checked (need context)`. The job passes only when every checked KPI and every anchor passes. A crash while evaluating one measure is `EVAL_ERROR`, not data drift.
