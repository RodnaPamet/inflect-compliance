# 2026-12-02 — The External auditor's reads (server side)

Auditor programme step 14a (#6043, tracking #6029). It follows step 13
(`2026-12-02-external-auditor-grants.md`). The pages are step 14b.

## Design

```
GET /api/t/:slug/external-audit/[area]            ─┐
GET /api/t/:slug/external-audit/[area]/[id]        ├─ getExternalAuditCtx (person, EXTERNAL_AUDITOR, grant loaded)
GET /api/t/:slug/external-audit/files/[id]/download ─┘
        │
        ▼
usecases/external-audit-reads.ts   (the only reader)
  assertCanReadExternalAuditArea(ctx, area[, 'download'])   → AUTHZ_DENIED + 403
  runInTenantContext → where = AND(scope builder, cursor, q)
                       select = EXTERNAL_AUDIT_<AREA>_SELECT (no person)
                       take = limit + 1 (≤ 100)
  downloads → serveEvidenceFileInTx(…, holderRule: a live holder in scope)
  pack view → buildSharedPackView(…, { omitPeople: true })
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/external-audit-reads.ts` | the reads, the projections, the dispatch, the download, the pack view |
| `src/app/api/t/[tenantSlug]/external-audit/**/route.ts` | the three GET routes |
| `src/lib/external-audit/area-slugs.ts` | an area's URL segment (client-safe) |
| `src/app-layer/usecases/evidence.ts` | `serveEvidenceFileInTx` extracted from `downloadEvidenceFile`; the member rule passed as `holderRule` |
| `src/app-layer/usecases/audit-readiness/sharing.ts` | `buildSharedPackView` and `snapshotWithoutPeople` extracted from `getPackByShareToken` |
| `src/app-layer/policies/external-audit-scope.ts` | the assert's branches throw, reading `ctx.externalAudit` inline |
| `tests/helpers/route-authorization-graph.ts` | `externalAudit` is a permission bag |

## Decisions

- **Nobody is named** (owner decision 2026-12-02). Every projection leaves out
  owners, assignees, executors, creators and user ids, and the free-text
  columns that hold names (`Asset.owner`, `Evidence.owner`, `Finding.owner` /
  `verifiedBy`, `Audit.auditors` / `auditees`, `Risk.treatmentOwner`). The pack
  view drops person keys from the frozen snapshots; the share link's view is
  unchanged.
- **Text and link evidence show their content** (owner decision 2026-12-02).
  A FILE's `content` is its storage key and is replaced by `null`.
- **The existing list usecases are not reused.** They assert permission keys
  the role does not hold, select owners, are cached on keys that ignore the
  grant, and the controls list admits global rows.
- **Links are filtered to the scope.** A control's frameworks, an item's linked
  controls and a finding's control, audit and cycle are named only when they
  are themselves in scope, so a `CYCLES` grant does not learn what lies outside
  its cycles.
- **One dynamic `[area]` route, not ten.** The dispatch is a `switch` of direct
  calls, which the route-authorization analyser follows; teaching it
  `externalAudit` as a permission bag makes the assert a recognised decision
  rather than an exemption.
- **The download shares the member gates by extraction, not by copy.**
  `downloadEvidenceFile` passes its old rule unchanged; the External auditor's
  rule asks whether any live holder of the file is in scope. Out of scope reads
  as missing (404), as a detail read does.
- **No preview, and `files/` sits beside `[area]`.** DOWNLOAD means evidence
  files only; `files` is not an area, so the static segment never shadows one.
