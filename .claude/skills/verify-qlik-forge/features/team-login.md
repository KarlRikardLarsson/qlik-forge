# Team login

A tenant admin creates one OAuth client that the team and the GitHub deploys share. Colleagues connect with one pasted line.

## Sub-features

- Create the client, add it to spaces, and connect this computer
- Add the client to more spaces, or create a new secret
- Connect Tenant with a team login
- The warning before a sandbox that belongs to a bot user

## How to get to it (user POV)

Run **Qlik Forge: Create Team Login** as an admin. As a colleague, run **Qlik Forge: Connect Tenant** and choose **Team Login**.

## Driving it with verify.mjs

Preconditions: one admin context, `demo`, on a simulated tenant that answers OAuth sign-ins on this computer.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run team
```

- **Create it for Development.** The last dialog does not show the secret, and `Tenant: 127-team` is active. `qlik-calls.log` has one `space assignment create`. See `ready.png`.
- **Run it again as the bot.** The message says to switch to your own login.
- **Add It to More Spaces.** No new secret is created.
- **Connect as a colleague.** Text that is not a team login is refused. The right line connects. See `colleague-connected.png`.
- **Test in Personal Sandbox.** The warning comes first, and Cancel creates nothing.

## Gotchas

- The context is named after `127.0.0.1`, so it is `127-team`.
- The GitHub side of the shared client has no journey, because it needs `gh`. `test/deploy-setup.test.ts` covers it.
