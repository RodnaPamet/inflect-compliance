# 2026-12-11 — Infleqt Audit 1c: role names and roles in an audit firm

**Commits:** `feat(edition): an audit firm's workspace holds Partner, Manager and Auditor only`, `feat(edition): an audit firm's screens name its roles Partner, Manager and Auditor`

## Design

One pure, client-safe module, `src/lib/edition/roles.ts`, answers two
questions for every place that reads or writes a role:

```
editionAdmitsTenantRole(edition, role)   AUDIT → OWNER | ADMIN | AUDITOR | EXTERNAL_AUDITOR
tenantRoleLabel(t, edition, role)        AUDIT: OWNER → roles.audit.OWNER (Partner) …
orgRoleLabel(t, edition, role)           AUDIT: ORG_OWNER → orgRoles.audit.ORG_OWNER (Partner) …
```

The server side is in `src/lib/edition/tenant-edition.ts`, beside the other
edition reads: `assertEditionAdmitsTenantRole` (a 409, `ROLE_NOT_IN_EDITION`),
`tenantEditionAdmitsRole` (a boolean, for writers that skip instead), and
`readTenantEditions` (a batch, for the sign-in redemption).

| Writer | In an audit firm's workspace |
| --- | --- |
| Members page role change (`assertRoleChangeAllowedInTx`, both paths) | 409 for Editor, Reader, AI admin |
| `createInviteToken` (the invite form and the direct add) | 409 |
| `redeemInvite` (an invite written before the switch) | 409, the invite stays burnt as for any refused role |
| `redeemPendingInvitesByEmail` (sign-in) | left unclaimed, as the other pre-claim skips |
| `assertCustomRoleAssignableInTx` | 409 for a custom role built on Editor or Reader |
| SCIM Users (create, PATCH, PUT) | writes Auditor, logged |
| Entra / SCIM Groups sync | `role_not_in_edition`: decides nothing |
| SSO JIT (`linkExternalIdentity`) | `jit_not_in_edition`: no membership |

Every screen that shows a role reads the edition it belongs to: the tenant
context (`useEdition`), the organization context (`useOrgEdition`, which
reads as the whole product outside a provider rather than throwing), the
session claim's per-membership `edition` (the switchers), or a server read
(the workspace picker, the invitation previews, the permission matrix, the
invitation email).

## Files

| File | Role |
| --- | --- |
| `src/lib/edition/roles.ts` | The rule and the names (pure) |
| `src/lib/edition/tenant-edition.ts` | Server refusal, boolean and batch read |
| `src/app-layer/usecases/tenant-admin.ts`, `tenant-invites.ts`, `custom-roles.ts`, `scim-users.ts`, `sso.ts` | Writers |
| `src/lib/auth/entra-group-sync.ts`, `src/lib/observability/metrics.ts` | Group sync outcome |
| `src/lib/auth/sign-in-destinations.ts`, `src/app-layer/usecases/org-invites.ts` | Carry the edition for wording |
| `src/lib/email/invite-email.ts`, `src/app/api/org/[orgSlug]/invites/route.ts` | Email wording (`invite.roleAudit`) |
| Members, roles, rbac pages; switchers; sidebars; invite pages; org Members and audit log | Labels and narrowed pickers |
| `messages/en.json`, `messages/bg.json` | `roles.audit`, `orgRoles.audit`, `workspaceText.emails.invite.roleAudit` |

## Decisions

- **Labels are a second key set, not a rewrite of the existing ones.**
  `roles.audit.OWNER` sits beside `roles.OWNER`; a Compliance screen asks for
  exactly the key it asked for before, so nothing it shows changes.
- **Owner = Partner, Admin = Manager, even inside a client** (owner decision
  34). The fan-out gives a firm partner ADMIN in a client someone else opened,
  so they read "Manager" there. Showing the firm role instead would need a
  per-row lookup of every member's firm role; the owner chose the literal
  mapping.
- **SCIM writes Auditor rather than refusing.** Its default role is Reader, so
  refusing would fail every default push from a firm's identity provider; a
  firm that set up SCIM did so for its own staff, whose role is Auditor.
- **SSO JIT creates nothing rather than an Auditor.** A workspace's identity
  provider can be the client's own; making its people firm Auditors would hand
  them the audit. Existing members still sign in; new ones are invited.
- **Group mappings decide nothing rather than refuse.** A sign-in is never
  refused for a mapping the firm cannot fix in the product (the Entra admin
  API is outside the edition).
- **An unreadable edition narrows** at a writer (`tenantEditionAdmitsRole`
  reads it as AUDIT), as the side doors do; the wording reads fall back to the
  whole product, because a label is not a gate.
- **Mocked unit suites mock the edition module** to a Compliance workspace;
  the rule is proven against the database in
  `tests/integration/edition-roles.test.ts`, never in a mock.
