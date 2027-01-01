# Create a context and the GitHub integration

Get started connects a tenant. After the first download, a tenant admin can create the GitHub integration. Create Both connects first, then sets up GitHub.

## Sub-features

- The three commands as buttons in the empty view, and at the top of its `...` menu
- Create Both, offered by Create GitHub Integration when there is no context
- Opens the tenant API keys page, and picks up a copied key from the clipboard
- Signing in to the GitHub CLI, and publishing the folder to a new private repository
- Choosing the spaces, because no apps are downloaded yet
- One confirmation, and one result for both parts, with **Open in GitHub**
- Trying only GitHub again after it failed
- Going on without GitHub, only when the person chooses it
- A cloned folder whose context is missing opens Connect Tenant with the tenant URL already known, and only asks for a key

## How to get to it (user POV)

Open the Hypersmith view without a context, and click a button or open the `...` menu.

## Driving it with verify.mjs

Preconditions: no context, no GitHub sign-in, and a folder that is not on GitHub.

```sh
.claude/skills/verify-hypersmith/scripts/verify.mjs run setup
```

- **Start.** The view has **Get started** (`empty-view.png`). The menu still has the setup commands (`menu.png`).
- **Connect, then download.** Get started asks for the tenant URL and an API key. After Stock is downloaded, GitHub setup can publish the folder. The GitHub CLI signs in, in a terminal. See `not-published.png` and `publish.png`.
- **Confirm.** The dialog lists the changes in Qlik Cloud and on GitHub, and nothing was created before it. See `confirm.png`.
- **GitHub fails.** The dialog says so, and that the person is connected (`github-failed.png`). Try GitHub Again finishes it with the same client.
- **Finish.** `qlik-calls.log` has one `oauth-client create` and one `context create`. `127`, the person's own login, is active. See `done.png`.
- **Create Both again without a GitHub sign-in.** It stops and says so (`signed-out.png`). After Continue Without GitHub, the result says that GitHub is not done. See `without-github.png`.
- **Connect Tenant.** The folder already names the tenant, so it asks only for an API key. See `sign-in-choices.png`.
- **Cloned folder.** With the binding and no context on this computer, Connect Tenant asks only for a key. See `cloned-folder.png`.

## Gotchas

- `scripts/gh` answers as signed out when `github.json` is not in the tenant's folder.
