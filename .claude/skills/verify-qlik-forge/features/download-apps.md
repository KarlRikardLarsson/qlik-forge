# Download and check apps

Download App writes an app to `apps/<name>/src` and its load script to `qlik cloud/`, ready for git. The app's files are checked whenever they change.

## Sub-features

- Download App, marked as `local` in the list
- Open Inspector
- A stop when the folder has uncommitted changes
- App checks on the row

## How to get to it (user POV)

Expand a space in the Qlik Forge view. Click the download icon on an app, or right-click it for the other actions.

## Driving it with verify.mjs

Preconditions: an empty git workspace.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run download
```

- **Click Download App on Stock.** A notification says where it went, the row says `local`, and the object files exist. See `downloaded.png`.
- **Right-click Stock, Open Inspector.** The Inspector lists the measure Revenue. See `inspector.png`.
- **Edit a measure, then Download App again.** A notification says that there are uncommitted changes, and the edit is still in the file.
- **Break a JSON file.** The row says `1 error`. See `app-check.png`.

## Gotchas

- The editor ignores a click that comes right after a context menu opens, so the harness picks menu items with Enter.
- The Inspector is a webview, two frames deep. Its tab shows before its content does.
