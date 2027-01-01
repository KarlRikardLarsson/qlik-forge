---
name: verify-hypersmith
description: Verify Hypersmith end to end by driving the packaged VS Code extension and the hypersmith command line against a simulated Qlik Cloud tenant. Use after changing anything under src/, package.json, or the build, before saying that a change works, and to compare speed between two builds.
---

# Verify Hypersmith

Installs the `.vsix` that users get into a real editor, clicks through it with a browser, and runs the installed command line. Only `qlik` (qlik-cli), `gh` (the GitHub CLI), and the sign-in of an OAuth client are simulated, because that is where Hypersmith ends and Qlik Cloud begins. Never point this at a real tenant.

Run every command from the repository root.

## Launch

You need Node 20 or newer and `npm ci`, plus two tools that are not dependencies of this repository:

- [code-server](https://github.com/coder/code-server/releases), which is VS Code in a browser. Put it on `PATH`, or set `CODE_SERVER` to its executable.
- Playwright with Chromium, installed in the repository or globally.

There is nothing to start by hand. Each journey starts its own editor on a free port, with an empty home folder, an empty git workspace, and its own tenant, and waits until the editor answers. Journeys and whole runs can go side by side, as long as each run has its own `--evidence` folder.

## Doctor

```sh
.claude/skills/verify-hypersmith/scripts/verify.mjs doctor
```

Every line must say `ok`. A run does this check first and stops if a line says `FAIL`.

## Drive

```sh
# Package this checkout and run every journey. Takes about a minute.
.claude/skills/verify-hypersmith/scripts/verify.mjs run

# Run some journeys, on a package that you already have.
.claude/skills/verify-hypersmith/scripts/verify.mjs run download build --vsix hypersmith-0.14.0.vsix
```

The journeys are `cli`, `browse`, `setup`, `connected`, `yourself`, `download`, `build`, `sandbox`, `verify-data`, `first-run`, and `colleague`. Each one maps to a file in [features](features/README.md). The exit code is 0 only when every journey passes.

`first-run` starts with an empty home and no `qlik` on `PATH`. It records `stepsAfterCli`, `promptsAfterCli`, `msToFirstBuild`, and `deadEnds` in `results.json` and `first-run/first-run.json`, and fails when a count is worse than [first-run-baseline.json](first-run-baseline.json).

If a journey fails, look at its `failure.png` and the end of `steps.txt` before you change anything. Fix the product when the product is wrong. Change the journey only when what the user sees was meant to change. Never remove a check to make a journey pass.

## Evidence

Everything goes to `--evidence`, by default `verify-hypersmith-evidence` in the temporary folder. A new run replaces the folder.

- `results.json`: each journey's result, and timings in milliseconds.
- `<journey>/steps.txt`: each user action, the full text of each dialog, and each command's output and exit code.
- `<journey>/*.png`: what the user saw.
- `<journey>/qlik-calls.log`: every qlik-cli call, with start and end times and the exit code.

To compare the speed of two builds, run the same journeys on both packages with the same `--latency`, which is how long a simulated call to Qlik Cloud takes (150 ms by default).

## Cleanup

Each journey stops the editor and browser that it started and deletes its temporary folder, also when it fails. The evidence stays. Use `--keep` to keep the temporary folders, which are named `verify-hypersmith-<journey>-*`, and delete them yourself afterwards.

## Helpers

- `scripts/verify.mjs`: the commands above. The functions at the end of the file named after the journeys hold the steps.
- `scripts/qlik`: the simulated qlik-cli. It keeps its tenants as JSON files, so a build really changes the app that the next download returns. It refuses commands that it does not know.
- `scripts/gh`: the simulated GitHub CLI, with one repository.
- `scripts/seed.mjs`: the spaces and apps that each journey starts with.

## What this cannot check

- Qlik Cloud itself: sign-in, permissions, reload engines, and how the real qlik-cli behaves or formats its output.
- The desktop apps. code-server runs the same extension host as VS Code, but Cursor, Windows, and macOS need a manual check.
- Installing a new release with the Update button, and publishing.
- The generated deploy workflow on GitHub. `test/deploy-workflow-run.test.ts` runs its steps locally.
- Live `hypersmith verify-data` against Qlik Cloud. The `verify-data` journey uses simulated `qlik app eval`, `qlik app rm`, `qlik app variable ls/properties/set/layout`, `qlik app meta`, `qlik app tables`, and `qlik data-file` copy.
