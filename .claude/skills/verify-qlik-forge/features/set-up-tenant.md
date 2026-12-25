# Create a context and the GitHub integration

Three commands: Create Context, Create GitHub Integration, and Create Both. With Create Both, a tenant admin connects with an API key, and then creates the team login and the GitHub integration with one confirmation.

## Sub-features

- The three commands as buttons in the empty view, and at the top of its `...` menu
- Create Both, offered by Create GitHub Integration when there is no context
- A button that opens the tenant to create the key
- Two parts, preselected where they apply: the team login, and the GitHub integration for the open folder
- One confirmation, and one final message with **Copy Team Login** and **View Pull Request**
- Going on without GitHub

## How to get to it (user POV)

Open the Qlik Forge view without a context, and click a button or open the `...` menu.

## Driving it with verify.mjs

Preconditions: no context, and a folder whose `origin` is the simulated repository `acme/reports`.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run setup
```

- **Start.** The view has the three buttons (`empty-view.png`), and so has the menu (`menu.png`). Create GitHub Integration offers Create Both (`needs-context.png`).
- **Choose the parts.** Both are preselected. See `choose-parts.png`.
- **Confirm.** The dialog lists the changes in Qlik Cloud and on GitHub, and nothing was created before it. See `confirm.png`.
- **Finish.** `qlik-calls.log` has one `oauth-client create` and one more secret. `127-team` is active. See `done.png`.
- **Create Both again without a GitHub sign-in.** A notification says what is missing, nothing is preselected, and Escape leaves the tenant connected. See `without-github.png`.
- **Create Context as an admin.** It offers the team login and says nothing about GitHub. See `context-only.png`.

## Gotchas

- `scripts/gh` answers as signed out when `github.json` is not in the tenant's folder.
