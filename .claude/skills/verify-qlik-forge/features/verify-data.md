# Verify data

`qlik-forge verify-data` reloads a temporary sandbox copy of a downloaded app, checks model health, and diffs configured KPIs against a baseline app. The live app is not changed. The temporary sandbox is deleted afterwards.

## Sub-features

- KPI parity against a baseline app exits 0 with delta 0
- `lib://DataFiles/` files are copied from the baseline app space into the sandbox space before reload, including paths built from static `SET`/`LET` values, `$(variable)` expansion, and `$1`..`$9` parameters
- A parameterized path that stays dynamic is skipped with a warning; a statically known file missing from the baseline space is also a warning, and the summary lists copied and skipped files
- App variables are copied from the baseline app into the sandbox; `$(variable)` measures use those values
- A hypercube layout that only exposes a session object id is `EVAL_ERROR`, not a KPI value
- Anchor checks compare table row counts and `Sum()` of numeric fields
- When `qlik app data metadata` returns 404, verification falls back to `qlik app meta`, `qlik app tables`, then Engine `GetTablesAndKeys`
- A measure may set `dimension` and `selections`; rows are compared per dimension value
- Identical empty baseline and sandbox values are `NOT_CHECKED` (need context), not a pass
- KPI evaluation applies the app default bookmark, otherwise configured or discovered Select* island defaults, in both apps
- The summary prints the KPI context and a reason for every `NOT_CHECKED` measure
- A `DRIFT_KPI` marker in the local load script exits 14 and shows the delta
- The temporary `[Verify]` sandbox app is deleted after both a pass and a failure

## How to get to it (user POV)

Download an app, write `qlik-forge.verify.json`, and run `qlik-forge verify-data`. The generated deploy workflow runs the same command on a pull request when the config and Qlik secrets exist.

## Driving it with verify.mjs

Preconditions: an empty git workspace. The journey runs `dist/cli.js` from the installed package.

```sh
.claude/skills/verify-qlik-forge/scripts/verify.mjs run verify-data
```

- **Download Sales and write `qlik-forge.verify.json`.** The measures are `Sum(Amount)`, `Sum(Amount)*$(vScale)`, `NA_KPI`, `CONTEXT_KPI`, and `Sum(Amount)` by `Region` with selection North. Anchors check `Data` row counts and `Sum(Amount)`. The baseline app is `app-sales-prod`. The load script sets `vXLSXfile` to `lib://DataFiles/$1.xlsx` and reads `$(vXLSXfile(KPI_Structure))`. A `Select Range` island table is present so `CONTEXT_KPI` can be evaluated under `Select Range=CM`.
- **`verify-data` with matching scripts.** Exit code 0. Baseline and sandbox `Sum(Amount)` are both 1, delta 0. `vScale` is copied from the baseline app. `KPI_Structure.xlsx` is copied from the Production space. `$1.xlsx` is not treated as a file name. `NA_KPI` is `NOT_CHECKED` with a reason. `CONTEXT_KPI` is `PASS` after the island default is applied. Anchors pass. The temporary sandbox app is gone.
- **Add `DRIFT_KPI` to the local load script, then `verify-data` again.** Exit code 14. Sandbox `Sum(Amount)` is 2, baseline stays 1, delta +100.00%. The temporary sandbox app is gone, and the live Sales script is unchanged.
- **Evaluate `GUID_KPI`.** Exit code 14. The measure is `EVAL_ERROR` because the simulator returns a session object id instead of a cell value.

## Gotchas

- The simulated tenant evaluates `Sum()` from `INLINE` numbers in the load script. It is not the Qlik Associative Engine.
- A simulated KPI doubles when the script contains `DRIFT_KPI`.
- Reload fails when the script reads `lib://DataFiles/` and that file is missing from the app's space.
- `qlik app eval` panics on unexpanded `$(variable)` the same way live qlik-cli 4.1.0 does.
- `qlik app rm` deletes the app from the simulated tenant. An unknown command still fails.
- The journey also calls `qlik data-file ls`, `qlik data-file connection ls`, `qlik data-file create`, `qlik app variable layout`, `qlik app meta`, `qlik app tables`, `qlik app bookmark ls`, and `qlik app values`.
- Published baseline apps answer `qlik app data metadata` and `qlik app meta` with 404, so row-count anchors use `qlik app tables`.
