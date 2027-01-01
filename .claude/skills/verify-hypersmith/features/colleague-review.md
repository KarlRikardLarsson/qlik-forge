# Colleague review

A colleague opens a folder that already has the tenant and GitHub set up, edits a measure, tests it in dev, and sends it for review.

## Driving it with verify.mjs

```sh
.claude/skills/verify-hypersmith/scripts/verify.mjs run colleague
```

- **Open the view.** The list starts with `Qlik: demo` and `GitHub: acme/reports`.
- **Edit Revenue, Test in dev, then Send for review.** The notice says the change was sent, and `hypersmith status` says `In review`.
