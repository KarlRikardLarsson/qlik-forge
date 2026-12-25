# Browser login (preview)

Qlik Cloud knows Qlik Forge by the address of `docs/oauth-client.json`, and the person logs in and approves in the browser. The command only tests that this works.

## Sub-features

- Stopping when the tenant does not accept apps that are described by an address
- Logging in, renewing the login, listing spaces and apps, and downloading one app to a temporary folder

## How to get to it (user POV)

Run **Qlik Forge: Test Browser Login (Preview)** from the Command Palette.

## Driving it with verify.mjs

Preconditions: a simulated tenant that answers logins on `127.0.0.2`.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run login
```

- **A tenant that does not accept such apps.** The dialog says so, and no browser opens.
- **Log in.** The browser comes back to this computer, and the person picks an app. See `works.png`.
- **Afterwards.** No secret is in a qlik-cli command, the contexts are unchanged, and the open folder has no download.

## Gotchas

- code-server sends links to `127.0.0.1` through its own proxy, so the simulated tenant uses `127.0.0.2`. Linux answers there without setup. macOS does not.
