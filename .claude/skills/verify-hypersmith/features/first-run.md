# First run

A new colleague installs the packaged extension on an empty computer, with no qlik-cli, and reaches the first Safe Build.

## Sub-features

- Empty `HOME`, no `qlik` on `PATH`, packaged `.vsix`
- Records `steps`, `prompts`, `stepsAfterCli`, `promptsAfterCli`, `msToFirstBuild`, and `deadEnds`
- Fails when any of those counts is worse than [first-run-baseline.json](../first-run-baseline.json)

## How to get to it (user POV)

Install Hypersmith, open a folder, open the Hypersmith view, connect a tenant with clipboard pickup of the API key, download an app, edit a measure, and Safe Build.

## Driving it with verify.mjs

Preconditions: no qlik-cli on `PATH`, no context, empty git workspace.

```sh
.claude/skills/verify-hypersmith/scripts/verify.mjs run first-run
```

- **Start with no qlik-cli.** The view says qlik-cli was not found and offers Install qlik-cli. Create Context is tried, and a prompt for a key is recorded as a dead end.
- **Put simulated qlik-cli on PATH and restart the editor.** Get started, download Stock, edit Revenue, Safe Build.
- **Gate.** `first-run.json` in the evidence folder holds the metrics and the baseline they were checked against.

## Gotchas

- The editor reads `PATH` at start, so adding qlik-cli restarts the editor.
- `msToFirstBuild` starts when the editor comes back with qlik-cli on `PATH`.
