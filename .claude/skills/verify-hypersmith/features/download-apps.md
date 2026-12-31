# Download and check apps

Download App writes an app to `apps/<name>/src` and its load script to `qlik cloud/`, ready for git. The app's files are checked whenever they change.

## Sub-features

- Download App, marked as `local` in the list
- Open Inspector
- A stop when the folder has uncommitted changes
- App checks on the row
- Private sheets stay out of the files

## How to get to it (user POV)

Expand a space in the Hypersmith view. Click the download icon on an app, or right-click it for the other actions.

## Driving it with verify.mjs

Preconditions: Sales is downloaded and committed. Stock is not downloaded.

```sh
.claude/skills/verify-hypersmith/scripts/verify.mjs run download
```

- **Click Download on Stock.** A notification says to edit a measure and then Safe Build, names the private sheet that was left out, the row says `local`, `measures.json` opens, and the object files exist. See `downloaded.png`.
- **Right-click Stock, Open Inspector.** The Inspector lists the measure Revenue. See `inspector.png`.
- **Edit a measure, then Download App again.** A notification says that there are uncommitted changes, and the edit is still in the file.
- **Break a JSON file in Sales.** Its row says `1 error`. See `app-check.png`.

## Gotchas

- The editor ignores a click that comes right after a context menu opens, so the harness picks menu items with Enter.
- The Inspector is a webview, two frames deep. Its tab shows before its content does.
- On Linux, the editor sometimes misses changes to files in a folder that was created moments ago. Until the window reloads, edits to a just downloaded app are then not checked. The journey therefore breaks a file in Sales, which was there before the editor started.
- The list refreshes about half a second after a download. If a context menu is open at that moment, the editor runs the command without the app that was clicked, and Open Inspector then shows the first local app instead. The journey waits before it opens the menu.
