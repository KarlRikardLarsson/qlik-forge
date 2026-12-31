# Create a context and the GitHub integration

Three commands: Create Context, Create GitHub Integration, and Create Both. With Create Both, Hypersmith checks GitHub first, and a tenant admin connects as themselves with an API key, and then creates the client that only GitHub uses.

## Sub-features

- The three commands as buttons in the empty view, and at the top of its `...` menu
- Create Both, offered by Create GitHub Integration when there is no context
- A button that opens the tenant to create the key
- Signing in to the GitHub CLI, and publishing the folder to a new private repository
- Choosing the spaces, because no apps are downloaded yet
- One confirmation, and one result for both parts, with **View Pull Request** and **View GitHub Secrets**
- Trying only GitHub again after it failed
- Going on without GitHub, only when the person chooses it

## How to get to it (user POV)

Open the Hypersmith view without a context, and click a button or open the `...` menu.

## Driving it with verify.mjs

Preconditions: no context, no GitHub sign-in, and a folder that is not on GitHub.

```sh
.claude/skills/verify-hypersmith/scripts/verify.mjs run setup
```

- **Start.** The view has the three buttons (`empty-view.png`), and so has the menu (`menu.png`). Create GitHub Integration offers Create Both (`needs-context.png`).
- **Publish the folder.** The GitHub CLI signs in, in a terminal. The dialog lists what is uploaded, and an ignored file is not. See `not-published.png` and `publish.png`.
- **Confirm.** The dialog lists the changes in Qlik Cloud and on GitHub, and nothing was created before it. See `confirm.png`.
- **GitHub fails.** The dialog says so, and that the person is connected (`github-failed.png`). Try GitHub Again finishes it with the same client.
- **Finish.** `qlik-calls.log` has one `oauth-client create` and one `context create`. `127`, the person's own login, is active. See `done.png`.
- **Create Both again without a GitHub sign-in.** It stops and says so (`signed-out.png`). After Continue Without GitHub, the result says that GitHub is not done. See `without-github.png`.
- **Create Context.** It asks for the tenant URL, then an API key. Client ID and Secret is the Advanced button on the URL box. See `sign-in-choices.png`.

## Gotchas

- `scripts/gh` answers as signed out when `github.json` is not in the tenant's folder.
