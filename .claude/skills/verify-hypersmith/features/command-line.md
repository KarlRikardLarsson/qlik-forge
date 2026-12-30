# Command line

`hypersmith` gives agents and CI the same actions as the extension, with JSON output and fixed exit codes.

## Sub-features

- Download a space, update every app, format, check, inspect, and compare
- Build and push scripts, with the same guards as the extension
- Reload, sandbox, automations, data products, agent instructions, and `verify-data init`
- KPI parity and drift for `verify-data` are the [`verify-data` journey](verify-data.md)

## How to get to it (user POV)

Run `hypersmith --help` in a terminal. The extension installs the command.

## Driving it with verify.mjs

Preconditions: an empty git workspace. The journey runs `dist/cli.js` from the installed package.

```sh
.claude/skills/verify-hypersmith/scripts/verify.mjs run cli
```

- **`unbuild-space`, then `update-all`.** Two apps named Sales get separate folders, no secrets or timestamps are left, and the second download leaves git clean.
- **`unbuild` with local edits.** Exit code 3.
- **`build` after a cloud edit.** Exit code 10, and the cloud version is kept until `--force`.
- **`push-script` without `--approved`.** Exit code 12 with the diff, and nothing is pushed.
- **`build` on another tenant.** Exit code 13.
- **An unknown command.** Exit code 2.

## Gotchas

- The generated deploy workflow calls `extension/dist/cli.js` inside the package, so that path and these exit codes cannot change.
- This journey does not check that the extension puts `hypersmith` on `PATH`.
