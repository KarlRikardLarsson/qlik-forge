# Test in a sandbox and reload

Test in Personal Sandbox builds the local files into a personal copy and reloads it, so the real app is not touched. Reload App reloads the app itself.

## Sub-features

- Build and reload a personal copy
- Show the log of a failed reload
- Publish a private sheet

## How to get to it (user POV)

Right-click a downloaded app and choose **Test in Personal Sandbox (Build & Reload)** or **Reload App**.

## Driving it with verify.mjs

Preconditions: Stock is downloaded and committed.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run sandbox
```

- **Test Stock in the sandbox.** A notification says that `[Sandbox] Stock` reloaded. The copy has the script and both sheets. See `sandbox.png`.
- **Publish Sheet on Stock.** The list has only the private sheet, and publishes it. See `publish-sheet.png`.
- **Break the script in the cloud, then Reload App.** The error has a Show Log button.
- **Click Show Log.** The full log names the failing statement. See `failed-reload-log.png`.

## Gotchas

- A simulated reload fails when the script contains `FAIL_RELOAD`.
- The time a reload takes is mostly the wait between status checks, two seconds each.
