# Connect as yourself

Earlier versions let a team share the login of an OAuth client. A sandbox then landed in the personal space of a bot user, where nobody can open it. Someone who still has that login can switch to their own.

## Sub-features

- Test in Personal Sandbox offers the switch, and then continues
- A sandbox of the person's own, when the recorded one is someone else's
- Switch Tenant offers the switch while the shared login is active
- An explanation when a client is in no space

## How to get to it (user POV)

With a `-team` context active, run **Test in Personal Sandbox**, or click the tenant in the status bar.

## Driving it with verify.mjs

Preconditions: only the context `127-team`, which is a bot user's, and a sandbox of that bot user in the manifest.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run yourself
```

- **Test Stock in the sandbox, then Cancel.** The dialog offers Connect as Yourself (`connect-as-yourself.png`). Cancel creates nothing.
- **Connect as Yourself.** After the API key, the test continues in a new sandbox that the person owns, and `127` is active. See `own-sandbox.png`.
- **Switch Tenant.** It lists Connect as Yourself while `127-team` is active (`switch-tenant.png`), and uses the login that is on the computer.
- **Client ID and Secret, for a client in no space.** A dialog says to add its user to spaces (`no-spaces.png`).

## Gotchas

- The contexts are named after `127.0.0.1`, so they are `127` and `127-team`.
