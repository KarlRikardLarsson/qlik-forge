# Set up the connected tenant, and protect the folder

The setup commands use a login that is already on this computer, and never connect a repository that belongs to another tenant.

## Sub-features

- Create Both offers the connected tenant first, and moves the person from a shared login to their own
- An admin's login for the same tenant, when the active one cannot create OAuth clients
- Paste client ID and secret, when there is no admin login
- Stopping before anything is created, when the folder or its repository belongs to another tenant

## How to get to it (user POV)

Run **Hypersmith: Create Both** or **Create GitHub Integration** with a tenant connected.

## Driving it with verify.mjs

Preconditions: one admin context, `demo`, and a folder whose `origin` is the simulated repository `acme/reports`.

```sh
.claude/skills/verify-hypersmith/scripts/verify.mjs run connected
```

- **Use the Connected Tenant.** GitHub is connected without a key, and `demo` stays active. See `choose-tenant.png`.
- **Create GitHub Integration as a client's bot user.** It offers `demo`, and `127-team` stays active. See `not-an-admin.png`.
- **Paste client ID and secret.** Without another admin login, Hypersmith copies a request for the admin, then writes the pasted credentials. See `paste-credentials.png`.
- **A repository with another tenant's secrets.** Both commands stop, and Create Both can go on without GitHub, as the person's own login. See `wrong-repository.png`.
- **A folder with another tenant's apps.** Create Both stops right after the URL, before it asks for a key. See `wrong-folder.png`. No client or secret was created in either tenant, and GitHub is unchanged.

## Gotchas

- The journey changes `github.json` and `contexts.json` to act as another tenant.
