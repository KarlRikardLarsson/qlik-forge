# Browse spaces and switch tenant

The Hypersmith view lists the spaces and apps of the active tenant. Personal apps come first, then shared, data, and managed spaces, by name within each type.

## Sub-features

- Spaces with the number of apps in each
- Automations
- Switch Tenant, which also connects and removes tenants

## How to get to it (user POV)

Click the Hypersmith icon in the activity bar. Switch tenant with the arrows above the list, or with **Hypersmith: Switch Tenant** in the command palette.

## Driving it with verify.mjs

Preconditions: two contexts, `demo` (active) and `other`, each with 15 spaces and one personal app.

```sh
.claude/skills/verify-hypersmith/scripts/verify.mjs run browse
```

- **Open the view.** The Qlik and GitHub connection rows come first. Personal is listed by name below them. Development comes before Raw Data, and Raw Data before Production. Team 2 comes before Team 10. See `spaces.png`.
- **Expand Development.** Its apps show.
- **Open the Automations section.** Nightly shows. See `automations.png`.
- **Switch Tenant and pick other.** The line above the list says `Tenant: other`, and `.hypersmith/manifest.json` names `other` in `tenant.context`. The global qlik-cli context stays as it was.
- **Switch Tenant, then Remove Tenant on demo.** After the confirmation, `qlik-calls.log` has `context rm demo`.

## Gotchas

- The timing "open the view until the spaces show" starts when the view is clicked, so it includes starting the extension.
- Rows further down than the window is high are not in the page. Keep the number of seeded spaces low enough to fit.
