# Verify data

`qlik-forge verify-data` reloads a temporary sandbox copy of a downloaded app, checks model health, and diffs configured KPIs against a baseline app. The live app is not changed. The temporary sandbox is deleted afterwards.

## Sub-features

- KPI parity against a baseline app exits 0 with delta 0
- A `DRIFT_KPI` marker in the local load script exits 14 and shows the delta
- The temporary `[Verify]` sandbox app is deleted after both a pass and a failure

## How to get to it (user POV)

Download an app, write `qlik-forge.verify.json`, and run `qlik-forge verify-data`. The generated deploy workflow runs the same command on a pull request when the config and Qlik secrets exist.

## Driving it with verify.mjs

Preconditions: an empty git workspace. The journey runs `dist/cli.js` from the installed package.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run verify-data
```

- **Download Sales and write `qlik-forge.verify.json`.** The measure is `Sum(Amount)` with `tolerancePct` 0, and the baseline app is `app-sales-prod`.
- **`verify-data` with matching scripts.** Exit code 0. Baseline and sandbox `Sum(Amount)` are both 1, delta 0. The temporary sandbox app is gone.
- **Add `DRIFT_KPI` to the local load script, then `verify-data` again.** Exit code 14. Sandbox `Sum(Amount)` is 2, baseline stays 1, delta +100.00%. The temporary sandbox app is gone, and the live Sales script is unchanged.

## Gotchas

- The simulated tenant evaluates `Sum()` from `INLINE` numbers in the load script. It is not the Qlik Associative Engine.
- A simulated KPI doubles when the script contains `DRIFT_KPI`.
- `qlik app rm` deletes the app from the simulated tenant. An unknown command still fails.
