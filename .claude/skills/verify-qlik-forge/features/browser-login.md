# Browser login (preview)

Qlik Forge registers itself in the tenant, and the person logs in and approves in the browser. The command only tests that this works.

## Sub-features

- Registering an app named `Qlik Forge (login test)`
- Naming the tenant setting that has to be on, when the tenant refuses that
- Logging in, renewing the login, listing spaces and apps, and downloading one app to a temporary folder

## How to get to it (user POV)

Run **Qlik Forge: Test Browser Login (Preview)** from the Command Palette.

## Driving it with verify.mjs

Preconditions: a simulated tenant that answers registrations and logins on `127.0.0.2`.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run login
```

- **Registration is off.** The dialog names the setting.
- **Log in.** The browser comes back to this computer, and the person picks an app. See `works.png`.
- **Afterwards.** No secret is in a qlik-cli command, the contexts are unchanged, and the open folder has no download.

## Gotchas

- code-server sends links to `127.0.0.1` through its own proxy, so the simulated tenant uses `127.0.0.2`. Linux answers there without setup. macOS does not.
