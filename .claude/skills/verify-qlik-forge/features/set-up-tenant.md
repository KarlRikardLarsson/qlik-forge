# Create a context and the GitHub integration

Three commands: Create Context, Create GitHub Integration, and Create Both. With Create Both, Qlik Forge checks GitHub first, and a tenant admin connects with an API key, and then creates the team login and the GitHub integration with one confirmation.

## Sub-features

- The three commands as buttons in the empty view, and at the top of its `...` menu
- Create Both, offered by Create GitHub Integration when there is no context
- A button that opens the tenant to create the key
- Signing in to the GitHub CLI, and publishing the folder to a new private repository
- One confirmation, and one result for both parts, with **Copy Team Login**, **View Pull Request**, and **View GitHub Secrets**
- Trying only GitHub again after it failed
- Going on without GitHub, only when the person chooses it

## How to get to it (user POV)

Open the Qlik Forge view without a context, and click a button or open the `...` menu.

## Driving it with verify.mjs

Preconditions: no context, no GitHub sign-in, and a folder that is not on GitHub.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run setup
```

- **Start.** The view has the three buttons (`empty-view.png`), and so has the menu (`menu.png`). Create GitHub Integration offers Create Both (`needs-context.png`).
- **Publish the folder.** The GitHub CLI signs in, in a terminal. The dialog lists what is uploaded, and an ignored file is not. See `not-published.png` and `publish.png`.
- **Confirm.** The dialog lists the changes in Qlik Cloud and on GitHub, and nothing was created before it. See `confirm.png`.
- **GitHub fails.** The result says which part is not done (`github-failed.png`). Try GitHub Again finishes it with the same client.
- **Finish.** `qlik-calls.log` has one `oauth-client create`. `127-team` is active. See `done.png`.
- **Create Both again without a GitHub sign-in.** It stops and says so (`signed-out.png`). After Continue Without GitHub, the result says that GitHub is not done. See `without-github.png`.
- **Create Context as an admin.** It offers the team login and says nothing about GitHub. See `context-only.png`.

## Gotchas

- `scripts/gh` answers as signed out when `github.json` is not in the tenant's folder.
