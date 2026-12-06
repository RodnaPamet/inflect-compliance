# 2026-12-01 — Evidence requests: CSV import and export (#6038, Step 9c)

## Design

Owner decision 10.7 (2026-12-01): import and export, an import asks Draft or
Open, and an opening import sends each requestee one email listing what it
opened for them.

```
POST /audits/evidence-requests/import   audits.fieldwork
  └─ importEvidenceRequests(auditId, mode, notifyByEmail, rows ≤ 500)
       ├─ one read: the audit's titles      (duplicates skipped, case-insensitive)
       ├─ one read: everyone named, by email hash, through an ACTIVE membership
       ├─ one read: their eligibility       (the 9b rule for each side)
       ├─ one read: controls by code        (none or two → the row is refused)
       ├─ every row checked → created / skipped / errors[{row, reason}]
       ├─ the passing rows written in one transaction (createEvidenceRequestInTx)
       └─ after commit, if OPEN and asked: emailOpenedRequests(all created)
GET /audits/evidence-requests/export?auditId=   audits.view
  └─ listEvidenceRequests → fixed column keys → toCsv (formula-neutralised)
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/audit-evidence-requests.ts` | `importEvidenceRequests`, `exportEvidenceRequests` |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/import`, `/export` | The two routes |
| `src/lib/schemas/index.ts` | `ImportEvidenceRequestsSchema`, `EvidenceRequestExportQuerySchema` |

## Decisions

- **Rows arrive parsed.** The page parses the file with `parseCsvRecords` (Step
  10); the API takes JSON rows, so the server never parses a spreadsheet.
- **A refused row never stops the others**, and is reported by code (a page
  translates it). The schema bounds lengths loosely so a long title refuses
  its row rather than the file.
- **The export names people; it does not address them.** Member email
  addresses are an `admin.members` read, and the export is an `audits.view`
  read. So an exported file re-imports its titles, descriptions, dates and
  control codes, but its people must be given as emails again.
- **An export too long for one read refuses** (`EXPORT_TOO_LARGE`) rather
  than writing part of the list.
- **SIGNIFICANT by class, image-only to roll back.** The two new rules in
  `src/lib/security/route-permissions.ts` make this a security-middleware
  change under `docs/change-management-policy.md`. It adds no migration, so
  redeploying the previous image removes the two endpoints and nothing else.
  The rules sit above the `[requestId]` catch-all, so `import` and `export`
  match their own keys first.
