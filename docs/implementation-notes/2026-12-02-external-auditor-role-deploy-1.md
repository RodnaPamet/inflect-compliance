# 2026-12-02 — `EXTERNAL_AUDITOR`, deploy 1: the value, every reader, the gates

Auditor programme step 12 (#6041, tracking #6029). The precedent is
`2026-10-18-ai-admin-role-deploy-1.md`.

## Design

`Role` is a Postgres enum. A Prisma client generated before a value fails every
read that meets a row carrying it, so the value lands in two deploys:

1. **This deploy:** the value, every reader, the gates. Nothing writes it.
2. **Step 15 (#6044):** invitations and `/admin/external-auditors`, its first writers.

The role holds nothing. It sits on rung 0 of every coarse ladder with an
all-false `PermissionSet`. What an External auditor may read is its own grant on
the request context (`ctx.externalAudit`, Step 14). Were that grant a
`<domain>.view` key, every route reading the key would admit the role without
the grant's cycle scope.

It reaches one namespace, held three times:

```
request ─▶ edge (middleware 5a: externalAuditorRefusalSlug)
             allow: /t/:slug/external-audit/**, GET|HEAD /api/t/:slug/external-audit/**, MFA paths
             else : API 403 external_auditor_scope · page 303 → /t/:slug/external-audit
        ─▶ getTenantCtx / getLegacyCtx: EXTERNAL_AUDITOR_SCOPE (MFA APIs excepted in getTenantCtx)
        ─▶ (app) layout: redirect, except this tenant's two MFA pages
             (path read from the header the middleware stamps)
```

Owner decision, 2026-12-02: the namespace has a frame of its own, a sibling of
`(app)` (`src/app/t/[tenantSlug]/external-audit/`). So the `(app)` frame refuses
the role with no exception by path except MFA, and the product's sidebar, bell
and assistant never render for it. In this deploy the namespace is a single home
page with no data and a sign-out button. The shared areas are Step 14.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261202120000_role_external_auditor` | `ADD VALUE`, appended last, alone in its transaction |
| `prisma/migrations/20261202120100_built_in_scope_roles_external_auditor` | both built-in-scope CHECKs dropped and re-added under the same names, widened; NOT VALID then a conditional VALIDATE |
| `src/lib/permissions.ts` | `noPermissions()` (built from `PERMISSION_SCHEMA`); the role's case |
| `src/lib/tenant-context.ts`, `src/lib/auth.ts`, `src/lib/agentic/agent-authority.ts`, `src/lib/auth/entra-role-mapping.ts` | rung 0 on every ladder; never group-mapped |
| `src/lib/roles.ts` | `TENANT_ROLES`, `BUILT_IN_SCOPE_ROLES`, the "cannot be assigned, anywhere yet" wording |
| `src/lib/auth/guard.ts`, `src/middleware.ts` | the edge allowlist, `PATHNAME_HEADER` |
| `src/app-layer/context.ts` | the two server refusals |
| `src/lib/server/external-auditor-frame.server.ts`, `(app)/layout.tsx` | the frame refusal |
| `src/app/t/[tenantSlug]/external-audit/` | the namespace home |
| `src/lib/auth/sign-in-destinations.ts`, `src/app/tenants/page.tsx` | `workspaceHome`: the role's front door |
| `usecases/tenant-admin.ts`, `usecases/access-review.ts`, `lib/access-review/member-decision-rules.ts` | a membership holding it is never moved into a product role |
| `jobs/agent-kill-switch-drill.ts`, `jobs/agentic-evidence-emission.ts` | the two accountable-person pickers exclude it |
| `policies/issue.policies.ts` | `assertCanComment` is an allow-list |

## Decisions

- **The MFA paths are the one exception, everywhere.** The edge sends a session
  with MFA pending to `/t/<slug>/auth/mfa`, and both MFA pages live under
  `(app)`. Refusing them would bounce two redirects off each other forever. So
  the edge, `getTenantCtx` (by the request's own path) and the `(app)` layout (by
  the stamped path) all admit them, as the workspace-MFA check already does.
- **The layout reads a header the middleware stamps.** A layout is not given its
  path. The middleware `set`s `x-inflect-pathname` on every pass-through
  request, which overwrites any client value. A missing header fails closed.
  This is a backstop: the edge also gates client navigations, which a layout
  does not see.
- **The scope refusals are helpers that take the role as a value.**
  `route-authorization-graph` counts `if (ctx.….role …) throw` as an
  authorization decision. Written inline in `getLegacyCtx`, the refusal made
  `api/notifications/stream`'s exemption look outgrown. Worse, it would have
  credited every route that builds a context with an authorization it does not
  make.
- **Writes are refused in the namespace at the edge.** It is read-only, and a
  POST to a page path is a server action. So the refusal redirect is a 303
  rather than a 307, and the home page signs out through `next-auth/react`
  rather than a server action.
- **REVOKE stays allowed; MODIFY does not.** An access review may end an outside
  auditor's access. It may never turn that access into a product role (409
  `EXTERNAL_AUDITOR_MEMBERSHIP_HAS_ITS_OWN_PANE`), at submission by the
  snapshot role and at close by the live one. The members page refuses a role
  change out of the role in the same way, and offers no role editor on its row.
- **SCIM never deactivates it.** `isScimStatusProtectedRole` is the complement
  of SCIM's list, so an outside party's membership is outside the client's
  directory. Deploy 2 decides who removes one, in its pane.
- **API keys are unchanged.** A key's role comes from its scopes. An agent-bound
  key's principal is an agent owner (OWNER or AI_ADMIN). An External auditor
  holds no `admin.manage`, so it can mint no key.
