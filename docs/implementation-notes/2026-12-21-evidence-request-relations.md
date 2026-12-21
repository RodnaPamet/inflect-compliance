# 2026-12-21 — Related evidence requests (Infleqt Audit 4Uo)

**Issue:** #6458, part of #6220. Owner decisions 160-163 in `docs/infleqt-audit-roadmap.md`.

## Design

A link between two requests is one row of `AuditEvidenceRequestRelation`,
stored in id order (`firstRequestId < secondRequestId`, a CHECK), so a pair
has exactly one row and reads the same from either side. Both foreign keys are
composite with `tenantId`, so the database itself refuses a link across
workspaces; the usecase reads both requests in the caller's tenant first and
answers a foreign one as not found.

`usecases/evidence-request-relations.ts` is the only writer. Listing reads the
rows on either side (the unique leads with `firstRequestId`, the second index
with `secondRequestId`), then the other requests in one read, leaving out a
draft the caller may not see. Linking locks both requests in id order before
it counts, so two links at once cannot pass the cap of 20 together.

The Related tab is the fourth tab of the auditor's request page, shown only in
an audit firm's client workspace. Unlinking goes through the undo toast.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261221180000_audit_evidence_request_relations/` | Table, ordered-pair CHECK, frozen trigger, RLS |
| `src/app-layer/usecases/evidence-request-relations.ts` | List, link, unlink |
| `src/app-layer/policies/audit-evidence-request.policies.ts` | `assertCanRelateEvidenceRequests`, `mayRelateEvidenceRequests` |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/[requestId]/related/` | GET, POST, DELETE |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestRelatedPanel.tsx` | The Related tab |

## Decisions

- **No label, two-way** (decision 162): one row per pair, no direction to
  get wrong. A label can be a column later without moving a row.
- **Firm only** (161): the routes sit under `/audits/`, which the edge never
  opens to a Client, and no client read selects the table. That is the same
  boundary tags have.
- **Audit edition only** (roadmap rule 3): Inflect Compliance's request page
  is unchanged; its routes answer `NOT_IN_EDITION`.
- **Not copied forward** (163): copy-forward is untouched, and a test proves it
  carries no link.
- **The fieldwork floor is asked through the policy module**, not imported
  into the usecase: the floor-reach guard reads any `usecases/evidence…` file
  as an evidence-domain write path.

## Rollback

The table is new and nothing else reads it. Rolling the application back
leaves it unread; dropping it (`DROP TABLE "AuditEvidenceRequestRelation"` and
its trigger function) loses only the links.
