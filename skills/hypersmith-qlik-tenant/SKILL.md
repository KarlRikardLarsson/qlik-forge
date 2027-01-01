---
name: hypersmith-qlik-tenant
description: Use for any Qlik Cloud or qlik-cli work (unbuild, build, reload, publish, reading apps, spaces or automations) in a folder that contains .hypersmith/manifest.json. Tells the agent which tenant and qlik-cli context to use, so it never has to ask the user.
---

# Qlik tenant binding (Hypersmith)

This folder is bound to one Qlik Cloud tenant: {{tenantUrl}}

## Find the tenant
1. Read `.hypersmith/manifest.json` and get `tenant.url` and `tenant.context`.
2. `tenant.url` is the truth. `tenant.context` is the name of the local qlik-cli login for that tenant.
3. Never ask the user which tenant or context to use.

## Run commands
- Use `hypersmith <command>` when there is one. It targets the bound tenant on its own.
- For any other qlik-cli command, run `hypersmith qlik <args>`.
- If you call `qlik` directly, always pass `--context <tenant.context>`.

## Never
- Run `qlik context use`. It switches the global tenant for every window and for other customers the user works on in parallel.
- Create, remove or edit qlik-cli contexts.
- Guess a tenant, or fall back to a different one.
- Put API keys, tokens or other secrets in the repo.

## If the binding is missing or broken
Stop and do not use any other tenant if:
- the manifest has no `tenant` block,
- `qlik context ls` (read-only) doesn't list `tenant.context`, or
- that context's server doesn't match `tenant.url`.

Then tell the user: "Open this folder in VS Code and run **Hypersmith: Connect Tenant**."

## Changes go through git
- GitHub is the source of truth. Edit files in the repo, commit on a branch, and open a PR.
- `hypersmith review` sends the changed files for review. `hypersmith status` shows Draft, In review, Published, or Failed.
- When a PR merges to `main`, the deploy workflow publishes measures and load scripts.
- Reading from the tenant is fine. Don't edit apps directly in the cloud when the change belongs in git.
