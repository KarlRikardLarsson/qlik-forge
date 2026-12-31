# Safe Build and Push Load Script

Safe Build compares the local files with the cloud, shows what will change, and builds only after a yes. Push Load Script does the same for the script.

## Sub-features

- Confirmation that names the app, the tenant, and the changes
- Warning about cloud edits made since the last download
- Push Load Script
- Warning when the folder belongs to another tenant

## How to get to it (user POV)

Click the Safe Build icon on a downloaded app, or right-click the app and choose **Push Load Script**.

## Driving it with verify.mjs

Preconditions: Sales is downloaded and committed.

```sh
.claude/skills/verify-hypersmith/scripts/verify.mjs run build
```

- **Safe Build with no edits.** The message says to edit a file, and **Open Files** opens `measures.json`.
- **Edit Revenue, click Safe Build, then Cancel.** The dialog names Sales, demo, and Revenue. `qlik-calls.log` has no `app build` at that point.
- **Click Safe Build, then Build.** A notification confirms it, and the simulated app has the new formula. See `built.png`.
- **Change the same sheet in the cloud and locally, then Safe Build.** The dialog warns about the cloud change. After Cancel, the cloud version is still there.
- **Edit the script, then Push Load Script.** After Push, the simulated app has the new script.
- **Compare with Cloud from the command palette.** It lists the downloaded apps, and picking Sales lists the differences. See `compare.png`.
- **Switch to other, then Safe Build.** The dialog says that the folder belongs to another tenant, and names it.

## Gotchas

- Dialog texts are saved in full in `steps.txt`. Read them there instead of from screenshots.
- The simulated tenant refuses a build without `--no-reload`, because Safe Build must never start a reload by itself.
