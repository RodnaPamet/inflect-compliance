# 2026-12-02 — External auditor grants, the context resolver and the scope core

Auditor programme step 13 (#6042, tracking #6029). It follows step 12
(`2026-12-02-external-auditor-role-deploy-1.md`), which added the role with no
authority.

## Design

The role holds no permission key. What an External auditor may read is its
grant, loaded onto the request context and applied in one module:

```
request ─▶ getExternalAuditCtx            (src/app-layer/context.ts)
             API key → 403 · session · tenant · SSO scope · Entra gate
             · SSO enforcement · workspace MFA
             · membership role ≠ EXTERNAL_AUDITOR → 403 NOT_EXTERNAL_AUDITOR
             · ctx.externalAudit = resolveExternalAuditAuthority(…)   (fresh, no cache)
        ─▶ assertCanReadExternalAuditArea(ctx, area, 'view' | 'download')
             refusal → AUTHZ_DENIED row + 403
        ─▶ externalAudit<Area>Where(ctx)  → the Prisma where for that area
```

Tables (`prisma/schema/audit-workflow.prisma`, migration
`20261202140000_external_auditor_grants`):

| Table | Holds |
| --- | --- |
| `ExternalAuditorGrant` | membership **or** invite (CHECK: exactly one), scope mode, required expiry, revocation |
| `ExternalAuditorGrantArea` | per area: view; download (CHECKs: implies view, EVIDENCE only) |
| `ExternalAuditorGrantCycle` | the cycles a `CYCLES` grant names; cascades with the cycle |
| `ExternalAuditorGrantTemplate` | the tenant's default; configuration only |

Every FK carries `tenantId` (composite), so a grant can never name another
tenant's membership, invite or cycle. `TenantInvite` gained
`@@unique([id, tenantId])` for that. All four tables have the standard RLS
block.

## Files

| File | Role |
| --- | --- |
| `src/lib/external-audit/areas.ts` | the client-safe area list; `DOWNLOADABLE_AREAS` |
| `src/lib/external-audit/authority.ts` | the authority type, the empty authority, the resolver |
| `src/lib/external-audit/grant-template.ts` | the template's area-list parser |
| `src/app-layer/context.ts` | `getExternalAuditCtx`, `NOT_EXTERNAL_AUDITOR` |
| `src/app-layer/types.ts` | `RequestContext.externalAudit?` |
| `src/app-layer/policies/external-audit-scope.ts` | the assert and the where-builders |

## Decisions

- **Owner decisions, 2026-12-02.** A cycle's scope includes "Not applicable"
  controls mapped to its framework: the auditor tests the Statement of
  Applicability, and an exclusion is a claim to check. In-scope findings are
  those linked to an in-scope control (as the control or the compensating
  control) **plus** those attached to the cycle or one of its audits.
- **Nothing is ever "everything".** With no live grant, or `CYCLES` with no
  live cycle, every builder returns `{ id: { in: [] } }`, never `undefined`,
  which Prisma would read as no filter. `CYCLES` with cycles but no framework
  (an unknown framework key) still reads the cycle's audits, packs and
  attached findings, and nothing linked through controls.
- **Deleting a cycle only narrows.** A hard delete cascades the grant's cycle
  row; a soft-deleted cycle is skipped by the resolver. Over 50 cycles on one
  grant reads as none, not as the first 50.
- **Expiry is checked twice.** The resolver refuses a grant at
  `expiresAt <= now`; the assert re-checks the authority against `now` at use,
  so a context held across the instant does not outlive the grant.
- **Download is EVIDENCE only, three times.** The CHECK, the resolver (which
  drops a download on any other area even if a row claims one) and the assert.
- **Draft packs are never read**, in either mode: a draft is working material.
- **Vendors are the one read the builders cannot express in one `where`.**
  `VendorLink` names a control by plain id with no FK, so the vendor builder
  reads the in-scope control ids (bounded at 5,000) and returns nothing past
  the bound rather than part of the set.
- **The template is never authority.** A unit test reads the resolver and the
  scope module and fails if either names it.
- **The refusals are value-taking helpers**, as in step 12, so the layer-2
  route-authorization analyser does not credit `getExternalAuditCtx`'s callers
  with an authorization they do not make.
- **No writer.** Step 15 (#6044) adds invitations and
  `/admin/external-auditors`; Step 14 (#6043) adds the read namespace that
  calls this core.
