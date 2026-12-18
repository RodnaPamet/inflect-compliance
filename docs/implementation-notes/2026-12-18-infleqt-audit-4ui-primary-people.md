# 2026-12-18 — Infleqt Audit 4Ui: primary owner and primary requestee

**Commit:** `<pending> feat(audit): a primary owner and a primary requestee on each request (Infleqt Audit 4Ui)`

## Design

A request already had one to five requesters and one to five requestees, in
their own tables, in the order added. 4Ui (#6452) marks one person on each
side as primary (owner decisions 132-135):

```
AuditEvidenceRequestRequester.isPrimary   ┐ exactly one true while the side has anybody
AuditEvidenceRequestRequestee.isPrimary   ┘ (first added by default; next in order when it leaves)
```

The database holds the whole rule, so no writer has to know about it:

- a partial unique index on `(tenantId, requestId) WHERE "isPrimary"` refuses a
  second primary at once;
- a BEFORE INSERT trigger makes a row primary when its side has none. A
  row-level BEFORE trigger sees the rows earlier rows of the same statement
  inserted, so the first of a `createMany` is the one;
- an AFTER DELETE trigger promotes the earliest remaining row when the primary
  goes. Row-level AFTER triggers run once the statement has deleted all its
  rows, so a request's cascade, which empties the side, promotes nobody;
- a deferred constraint trigger on `UPDATE OF "isPrimary"` refuses, at commit, a
  side left with no primary or two.

The writer (`audit-evidence-requests.ts`) only ever moves the primary:
`movePrimaries` unsets the current one, then sets the chosen one. The deferred
check holds the pair together. Create and update take `primaryRequesterId` /
`primaryRequesteeId`, which must name somebody on that side
(`PRIMARY_NOT_ON_REQUEST`). The request page's "Make primary" uses the same
PATCH, so who may move it is exactly who may edit the request's people
(decision 134). Copy-forward carries the prior primaries while the copy keeps
them. A client manager adding colleagues inserts non-primary rows, and the
trigger leaves the primary as it was.

Reads order each side by `isPrimary desc, createdAt asc` and mark `primary`.
The client's read carries the flag on both sides (decision 135).

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261218200000_audit_evidence_request_primary_people/` | Column, backfill, index, three triggers |
| `src/app-layer/usecases/audit-evidence-requests.ts` | `movePrimaries`, `assertPrimariesOnRequest`, `keptPrimary`, view flag |
| `src/app-layer/usecases/client-evidence-requests.ts` | Client view flag; ordered colleague inserts |
| `src/components/evidence-requests/RequestPeople.tsx` | One side of a request on either page, primary first and marked |
| `.../requests/_components/RequestFormPage.tsx` | A primary picker per side once there is a choice |
| `.../requests/RequestsClient.tsx`, `filter-defs.ts` | Primary owner column and filters, requestees sorted by primary |

## Decisions

- **The rule lives in the database, not the writer.** Test fixtures, import,
  copy-forward and the client's add-colleagues path all insert people rows. A
  rule enforced only in the request writer would have needed every one of them
  to choose a primary. In the database, a writer that knows nothing of
  primaries still leaves exactly one.
- **"The order added" is now a real order.** `createdAt` defaults to the
  transaction's `now()`, so people added in one write shared a timestamp, and
  "the next in order" was arbitrary among them. Both writers that add people
  now stamp each row a millisecond apart in the order given.
- **No new route.** Moving a primary is an edit of the request's people, so it
  rides the existing PATCH and its permission and status rules, rather than a
  second door with rules of its own.
- **A label and an order only (decision 132).** No email, bell, My Day entry or
  "My requests" match reads `isPrimary`. A later step that wants the primary as
  a recipient rule is a new owner decision.
