export const HELP_TEXT = `hypersmith — git-safe Qlik Cloud operations for agents and CI

Usage:
  hypersmith [--json] [--cwd <dir>] [--qlik <path>] <command> [args]

Commands:
  contexts ls                         List qlik-cli contexts
  contexts use <name>                 Switch the active qlik-cli context
  unbuild <appId>                     Clean Unbuild into apps/<App>/src and qlik cloud/<App>.app.qvs
  unbuild-space <spaceId>             Clean Unbuild every app in a space
  update-all                          Re-unbuild locally downloaded apps; skip dirty git apps
  compare <appId>                     List differences between local files and the cloud app
  build <appId> --files <path...>     Safe Build selected measures, dimensions, or objects
  push-script <appId> [--approved]    Show how the cloud load script would change; replace it with --approved
  reload <appId> [--wait]             Start a reload; poll until finished when --wait is set
  inspect <appDir>                    List master measures, master dimensions, and sheets
  format [appIdOrName]                Write local files the way a download writes them
  check [appIdOrName]                 Find broken references, duplicates, and passwords in local files
  automations pull [automationId]     Download one automation or every automation
  data-products pull [productId]      Download one data product or every data product
  sandbox <appIdOrName> [--no-reload] Build and reload a personal sandbox copy of the full app
  verify-data [appIdOrName]           Reload a temporary sandbox app, check model health, anchors, and diff KPIs
  verify-data init [flags]            Scan apps for Master Measures and anchors; scaffold hypersmith.verify.json
  agents init                         Add instructions for AI agents to this repository
  review                              Send the changed files for review
  status                              Show whether changes are draft, in review, published, or failed
  qlik <args>                         Run qlik-cli with this folder's bound --context

Global flags:
  --json                 Write structured JSON to stdout
  --cwd <dir>            Workspace root (defaults to the current directory)
  --qlik <path>          Path to the qlik-cli executable (defaults to qlik)
  --require-clean-git    Abort or skip unbuild when git is dirty (default)
  --no-require-clean-git Allow unbuild over uncommitted changes
  --no-reload            Skip the personal sandbox reload after build
  --force                Build or push even if it overwrites cloud changes you have not downloaded
  --approved             push-script: a person has seen the change and approved it
  --since <commit>       check: report only what the commit does not already have
  --github               check: write GitHub Actions annotations
  --config <path>        verify-data: verification config JSON (default: hypersmith.verify.json)
                         A pull request can declare expected KPI changes in hypersmith.verify-changes.json
  --sandbox-space <id>   verify-data: space ID for temporary sandbox app (or QLIK_SANDBOX_SPACE_ID)
  --baseline-app <id>    verify-data: baseline app ID for KPI diff (or QLIK_BASELINE_APP_ID)
  --summary-file <path>  verify-data: write Markdown summary to file (also appends to GITHUB_STEP_SUMMARY)
  --keep-sandbox         verify-data: keep temporary sandbox app after run for debugging
  --reload-timeout <sec> verify-data: override reload timeout in seconds
  --partial              verify-data: run a partial reload
  --debug-limit <rows>   verify-data: limit rows loaded via interactive qlik app reload
  --space <id>           verify-data init: scan apps in a Qlik space (repeatable or comma-separated)
  --app <id>             verify-data init: scan a specific app ID or local app name (repeatable)
  --from-workspace       verify-data init: scan workspace apps (default when no --space/--app is passed)
  --tolerance-pct <n>    verify-data init: default % tolerance for generated measures (default: 0)
  --output <path>        verify-data init: output config file path (default: hypersmith.verify.json)
  --merge                verify-data init: merge new measures into an existing config without wiping rules
  --help, -h             Show this help
  --version, -v          Show the hypersmith version

Exit codes:
  0  success
  1  command failed
  2  usage error
  3  dirty git
  4  Access Denied
  5  stray app after Safe Build
  6  forbidden file in apps/*/src
  7  Data Products unlicensed
  8  qlik-cli not found
  9  sandboxAppId is not in the personal space
  10 build or push-script would overwrite cloud changes
  11 check found errors
  12 a person must approve the change first
  13 the folder was downloaded from another tenant than the active one
  14 verify-data failed (reload, model health, or KPI assertions)
`;
