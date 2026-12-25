# Connect and set up a tenant

A tenant admin connects with an API key, and then sets up the team login and the GitHub deploys with one confirmation.

## Sub-features

- A button that opens the tenant to create the key
- Two parts, preselected where they apply: the team login, and GitHub deploys for the open folder
- One confirmation, and one final message with **Copy Team Login** and **View Pull Request**
- Going on without GitHub

## How to get to it (user POV)

Run **Qlik Forge: Connect Tenant** as an admin and choose **Personal API Key**.

## Driving it with verify.mjs

Preconditions: no context, and a folder whose `origin` is the simulated repository `acme/reports`.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run setup
```

- **Choose the parts.** Both are preselected. See `choose-parts.png`.
- **Confirm.** The dialog lists the changes in Qlik Cloud and on GitHub, and nothing was created before it. See `confirm.png`.
- **Finish.** `qlik-calls.log` has one `oauth-client create` and one more secret. `127-team` is active. See `done.png`.
- **Connect again without a GitHub sign-in.** A notification says what is missing, nothing is preselected, and Escape leaves the tenant connected. See `without-github.png`.

## Gotchas

- `scripts/gh` answers as signed out when `github.json` is not in the tenant's folder.
