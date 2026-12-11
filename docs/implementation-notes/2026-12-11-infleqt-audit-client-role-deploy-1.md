# 2026-12-11 — Infleqt Audit 2a: the Client role, deploy 1 of 2

**Commit:** see PR for #6231 (Infleqt Audit 2a)

## Design

Phase 2 lets a person at the audited company into their own workspace. They
see the requests the audit firm has sent them and nothing of the firm's own
work. The role that carries them is `CLIENT`. `Role` is a database enum, so the
value lands in two deploys, as `AI_ADMIN` (#3699) and `EXTERNAL_AUDITOR`
(#6041) did. A container whose Prisma client predates a value fails every read
that meets it. So this deploy ships the value, teaches every reader and gate,
and writes it nowhere. 2c adds the one writer, the firm's invitation.

The role copies the External auditor's shape throughout, because the two
problems are the same: a person inside a workspace who must reach one namespace
and nothing else.

```
            edge (middleware 5a-client)      context builders          (app) layout
CLIENT ───▶ /t/:slug/client/**      ok       getTenantCtx  → 403       → /t/:slug/client
            /api/t/:slug/client/**  GET only getLegacyCtx  → 403
            MFA challenge/enrol     ok       getClientCtx  → ctx (audit edition only)
            anything else           303 / 403
```

- **Rung 0, no keys.** `getPermissionsForRole('CLIENT')` is `noPermissions()`.
  It sits on rung 0 of `ROLE_ORDER`, `ROLE_HIERARCHY` and `ROLE_RANK`, so no
  route reading a `<domain>.view` key or a coarse tier admits it. What a Client
  reads (2b, 2d) is decided by the namespace's own reads, never a permission.
- **Three holds.** The edge refuses everything outside the namespace, and every
  method but GET/HEAD inside it. `getTenantCtx` and `getLegacyCtx` refuse the
  role as a value (`CLIENT_SCOPE`), so a route that slipped the edge still
  builds no context. The `(app)` layout sends it home, through
  `appFrameRefusalHome`, which now names each confined role's home.
- **Its own builder.** `getClientCtx` is the namespace's context: the same
  session, SSO-scope, Entra-gate, SSO-enforcement and workspace-MFA checks as
  `getTenantCtx`, then the role (`NOT_CLIENT`), then the edition
  (`NOT_IN_EDITION`). An API key is refused before the session is read.
- **Its own frame.** `/t/:slug/client` has a layout beside `(app)`, showing the
  workspace's name and a sign-out, and a home page saying nothing has been
  shared yet. Sign-in lands a Client there (`workspaceHome`).
- **Never written, never moved.** It is not in any writers' list (invitations,
  role change, campaign MODIFY, SCIM Users or Groups, Entra mappings, SSO JIT,
  transfer recipients). Redemption refuses an invitation carrying it. A
  membership holding it is never moved into a firm role on the members page or
  by a campaign, and both built-in-scope CHECKs name it, so it never carries a
  custom role and no custom role is built on it.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261211160000_role_client/` | `ADD VALUE 'CLIENT'`, alone in its migration |
| `prisma/migrations/20261211160100_built_in_scope_roles_client/` | both built-in-scope CHECKs widened, NOT VALID then a conditional VALIDATE |
| `prisma/schema/enums.prisma` | the value, last |
| `src/lib/permissions.ts`, `tenant-context.ts`, `auth.ts`, `agentic/agent-authority.ts` | no keys, rung 0 |
| `src/lib/roles.ts`, `auth/entra-role-mapping.ts`, `edition/roles.ts` | readers' lists; refusing lists |
| `src/lib/auth/client-paths.ts`, `auth/guard.ts`, `middleware.ts` | the edge gate |
| `src/app-layer/context.ts` | `CLIENT_SCOPE` refusals; `getClientCtx` |
| `src/lib/server/external-auditor-frame.server.ts`, `(app)/layout.tsx` | the frame refusal, home per confined role |
| `src/lib/auth/sign-in-destinations.ts` | a Client's front door |
| `src/app/t/[tenantSlug]/client/` | the namespace's frame and home |
| `src/app-layer/usecases/tenant-admin.ts`, `access-review.ts`, `lib/access-review/member-decision-rules.ts` | never moved out of the role |
| `src/app-layer/jobs/agent-kill-switch-drill.ts`, `agentic-evidence-emission.ts` | actor pickers skip it |
| `src/app/t/[tenantSlug]/(app)/admin/members/page.tsx`, `admin/rbac/page.tsx` | a badge with no role editor; an all-false matrix column in the audit edition |
| `messages/en.json`, `messages/bg.json` | Client / Клиент, the namespace's text, the refusals |

## Decisions

- **Namespace `/t/<slug>/client`, API `/api/t/<slug>/client`** (owner
  decision 42). It sits under the workspace's slug like every other tenant
  path, so the membership claim and the tenant gate apply unchanged.
- **Label Client / Клиент** (owner decision 43).
- **A Client exists only in the audit edition, and the builder says so.**
  `getClientCtx` refuses a Compliance workspace even though no Compliance
  writer can make the role. The audit edition's page allowlist adds `client`,
  so the namespace is not part of Inflect Compliance at the edge. Its API
  allowlist does not yet: the allowlist names only routes that exist, and 2a
  has no Client API route. The step that adds the first one lists it.
- **The rbac page's Client column is audit edition only**, so Inflect
  Compliance's page is unchanged (rule 3).
- **`appFrameRefusesViewer` stays.** The layout now asks
  `appFrameRefusalHome`, and the boolean is kept with its body so its existing
  callers and tests read the role once, as before.
- **Two places still show no Client label, on purpose.** The policy
  acknowledgement audience is an Inflect Compliance surface. The invitation
  email's role wording has nothing to word until 2c writes a Client
  invitation.
