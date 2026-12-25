#!/usr/bin/env bash
# Runs each argument as a shell command, all at the same time. Prints each
# command's output in one block and fails if any of them failed.
# Usage: scripts/parallel.sh "npm run lint" "npm test"
set -uo pipefail

logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT

commands=("$@")
pids=()
for i in "${!commands[@]}"; do
  (
    SECONDS=0
    bash -eo pipefail -c "${commands[$i]}"
    code=$?
    echo "Finished in ${SECONDS}s with exit code $code"
    exit "$code"
  ) >"$logs/$i" 2>&1 &
  pids+=("$!")
done

failed=()
for i in "${!commands[@]}"; do
  wait "${pids[$i]}" || failed+=("${commands[$i]}")
  echo "=== ${commands[$i]}"
  cat "$logs/$i"
  echo
done

if [ "${#failed[@]}" -gt 0 ]; then
  printf 'FAILED: %s\n' "${failed[@]}"
  exit 1
fi
