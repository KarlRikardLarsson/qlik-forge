# First-run checklist

A script for a colleague on a clean VS Code or Cursor. Follow it once against Hypersmith 0.26.0, using a development app you are allowed to change. Do not write tenant URLs, API keys, or other secrets in the notes.

Labels below are the ones the extension shows. The **Get started with Hypersmith** walkthrough is the same first path: connect, download, Safe Build.

Start a timer at step 1. After each step, fill **Notes / what confused me** and **Time taken**.

## Before you start

- VS Code or Cursor with no Hypersmith extension installed.
- A folder open, preferably a git repository.
- Your Qlik Cloud tenant, and permission to create an API key. If your profile has no API keys, ask a tenant admin.
- For the optional GitHub steps: the [GitHub CLI](https://cli.github.com), and a repository you can open a pull request on.

## 1. Install the vsix

Download [hypersmith.vsix](https://github.com/KarlRikardLarsson/qlik-forge/releases/latest/download/hypersmith.vsix) from the [latest GitHub release](https://github.com/KarlRikardLarsson/qlik-forge/releases/latest). In the editor, open Extensions, click `...`, then **Install from VSIX...**. Reload the window if the **Hypersmith** view does not appear.

You should see: the **Hypersmith** icon in the activity bar. **Spaces & Apps** is the first view.

- Notes / what confused me:
- Time taken:

## 2. Get started

Open the folder. Click the **Hypersmith** icon, then **Get started**.

If qlik-cli is missing, the view says `qlik-cli was not found.` and offers **Install qlik-cli** and **Set CLI Path**. **Get started** then says `Install qlik-cli to connect a tenant.` Choose **Install qlik-cli**. After it finishes you should see `Installed qlik-cli at` followed by the path.

You should see: either the empty view `Connect a Qlik Cloud tenant, download an app, and Safe Build your changes.` with **Get started**, or the install prompt above. After qlik-cli is present and no tenant is connected, **Get started** continues to the tenant URL.

- Notes / what confused me:
- Time taken:

## 3. Enter the tenant URL

The box title is **Create Context**. The prompt is `Tenant URL, for example https://my-tenant.eu.qlikcloud.com`. Enter your tenant URL and confirm. Personal connect uses an API key. **Client ID and Secret** is the gear on that box.

You should see: the API key box next, titled **Create Context**.

- Notes / what confused me:
- Time taken:

## 4. Generate an API key, copy it, Use copied key

Hypersmith opens the tenant page for API keys. A notification says `Generate a key, choose the longest expiry (at least 90 days), and copy it.` The key box prompt is `Paste an API key, or copy one from the page that opened and choose Use copied key.`

On that page, generate a key, pick the longest expiry (at least 90 days), and copy the key. Back in the editor, when you see `A Qlik API key is on the clipboard.`, choose **Use copied key**. You can still paste the key into the box.

If the key lasts less than 90 days, Hypersmith warns once: `This Qlik key expires in … days. An admin can raise the maximum under Administration > Settings > Security > API keys.`

You should see: progress `Connecting` and the context name, then a **Connected as** message.

- Notes / what confused me:
- Time taken:

## 5. Confirm Connected as

You should see: `Connected as` and your name (or the user the key belongs to). Then `Connected as …. Expand a space and click Download on an app.` The first shared space with apps expands. The status bar shows the tenant. The view shows `Tenant:` and the context name.

- Notes / what confused me:
- Time taken:

## 6. Download one app

On a development app (not a managed-space published copy), click the row that shows **Download**, or the **Download App** button on that row.

You should see: `Downloaded` and the app name, then `Edit a measure, then Safe Build`. `measures.json` opens. The row says `local`. After the first download, you may also see `A tenant admin can let GitHub deploy this repository when you merge to main.` with **Create GitHub Integration**. That can wait.

If the files have changes that are not in git, the download stops and offers **Show git status**.

- Notes / what confused me:
- Time taken:

## 7. Edit one measure

In the opened `measures.json`, change one measure (for example its expression or label) and save.

You should see: the file is dirty until you save. The app row still says `local`.

- Notes / what confused me:
- Time taken:

## 8. Safe Build

Click **Safe Build** on the downloaded app (or right-click and choose **Safe Build**).

You should see: `Checking` the app `against the cloud`, then `Safe Build` the app name `to` the tenant, with **Review Changes** and **Build**. Choose **Build**. Then `Built` the app name `in` the tenant.

If you Safe Build with no edits, the message is `Nothing to build for` the app, `Edit a file, then Safe Build.`, with **Open Files**.

- Notes / what confused me:
- Time taken:

## Optional

Skip these on a first timing of connect, download, and Safe Build. Run them when you want the rest of the product.

### Switch Tenant

Click **Switch Tenant** in the **Spaces & Apps** title bar, or click the tenant in the status bar.

You should see: **Switch Tenant**, placeholder `Choose the tenant to work in`. Each context lists its host and expiry (`expires in … days`, or `expired`). **Add tenant...** connects another. Switching does not ask for a key again. If the key expires within 7 days, a warning offers **Renew**.

- Notes / what confused me:
- Time taken:

### Set Up Data Checks

Open the folder that holds the downloaded apps. Run **Hypersmith: Set Up Data Checks** from the Command Palette. The walkthrough step **Safe Build** also links **Set Up Data Checks**.

You should see: progress `Setting up data checks`, then `hypersmith.verify.json` opens, and `Wrote hypersmith.verify.json. Run hypersmith verify-data to check a temporary sandbox copy.`

- Notes / what confused me:
- Time taken:

### GitHub Actions setup, tenant admin

Needs the Tenant Admin role, the GitHub CLI signed in, and the app folder as the open workspace. Run **Create GitHub Integration** from the view `...` menu, the Command Palette (**Hypersmith: Create GitHub Integration**), or the offer after the first download.

You should see: `Checking your login`, then GitHub checks. If no apps were downloaded yet, `Choose the spaces that GitHub deploys to. It cannot see any other.` Then `Let` the repository `deploy to` the tenant host, with **Set Up**. After it finishes: the repository `is connected to` the tenant host, `Opened a pull request with the deploy workflow. Merge it to turn deployment on.`, and **View Pull Request** / **View GitHub Secrets**. Merge that workflow pull request before you expect `pr-check` on later app pull requests.

- Notes / what confused me:
- Time taken:

### GitHub Actions setup, not a tenant admin

Use a login that is not a tenant admin. Run **Create GitHub Integration**.

You should see: `Copied a request for your tenant admin. When they send the client ID and secret, paste them here.` The request text is on the clipboard. Choose **Paste client ID and secret**, then enter `OAuth client ID` and `OAuth client secret`. After that: the repository `is connected to` the tenant host, and `The client signed in.`

If the active login cannot create OAuth clients, the picker also offers **Paste client ID and secret** (`A tenant admin creates the OAuth client and sends you the credentials`).

- Notes / what confused me:
- Time taken:

### Open a pull request and watch pr-check

The generated workflow must already be on `main` (merge the setup pull request first). Commit the measure edit on a branch, push, and open a pull request to `main`.

You should see: a GitHub Actions check named **PR check** (job `pr-check`). It fails on leftover script or variable files under `apps/*/src/`, checks that JSON under `apps/*/src/` parses, and runs app checks. Only errors fail the check.

- Notes / what confused me:
- Time taken:

## Record

| Field | Value |
| --- | --- |
| Total time | |
| Steps completed | |
| Optional steps completed | |
| Blockers | |
| Editor (VS Code or Cursor) and OS | |
| Hypersmith version | 0.26.0 |
