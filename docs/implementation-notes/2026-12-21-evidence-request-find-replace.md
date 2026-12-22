# 2026-12-21 — Find and replace across an audit's requests (Infleqt Audit 4Up)

**Commit:** see the pull request for #6459.

## Design

A button on an audit's pane, beside "Copy from a prior audit", opens a dialog
that finds a text in the audit's request titles and descriptions and replaces
it, in two steps:

```
POST …/evidence-requests/find-replace/preview  { auditId, find, replacement, matchCase, fields }
  → matches[]: each request the text is in, its title after, a description
    excerpt before/after, a fingerprint, and why it would be skipped
POST …/evidence-requests/find-replace          { …same, requests: [{ id, fingerprint }] }
  → { changed, changedIds, skipped[] }
```

Both routes take `audits.fieldwork`; both usecases ask `assertReplaceOffered`
(fieldwork, then the audit edition) and, in the transaction, that the audit is
live. The pure rules (`src/lib/audit-evidence-requests/find-replace.ts`) decide
what each request becomes, for the preview and the apply alike, so the dialog
shows exactly what will be saved.

## Files

| File | Role |
| --- | --- |
| `src/lib/audit-evidence-requests/find-replace.ts` | Literal matching, the plan per request, the description excerpt, the skip reasons. |
| `src/app-layer/usecases/audit-evidence-requests.ts` | `previewEvidenceRequestReplace`, `replaceInEvidenceRequests`. |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/find-replace/…` | The two routes. |
| `…/audits/requests/_components/FindReplaceModal.tsx` | The dialog, loaded only when opened. |
| `…/audits/requests/_components/AuditRequestsPanel.tsx` | The button on the audit's pane. |

## Decisions

- **The edit rule decides each request (decision 164).** No new permission:
  a request the caller may not edit (another requester's, submitted, accepted
  or cancelled) is listed with the reason and never changed, even if its id is
  sent.
- **Literal text, case optional (decision 165).** The text is escaped into a
  `u`-flag pattern and the replacement is applied through a function, so `$&`
  in a replacement is a dollar sign. Case-insensitive matching uses the
  pattern's `i` flag rather than lower-casing, so lengths never drift.
- **The preview binds the apply.** Each match carries a SHA-256 fingerprint of
  the title and description it was planned on; the apply skips a request
  whose fingerprint has moved (`CHANGED`), and its update is a compare-and-set
  on the status and `updatedAt`, so an edit at the same moment wins.
- **Results are judged as a save would be.** A title that would be empty or
  longer than 200 characters, or a description longer than 5000, is skipped
  rather than cut. The saved text passes the same `sanitizePlainText` as an
  edit.
- **Nobody is told (decision 166).** Each change writes the request's own
  `EVIDENCE_REQUEST_UPDATED` row (`via: 'find_replace'`), and one
  `EVIDENCE_REQUESTS_REPLACED` row records the act with counts only — never
  the text found, which may be confidential.
- **Caps.** An audit with more than 5000 requests is refused rather than
  searched in part; at most 500 are changed at once, as copy forward does.
- **Audit edition only (decision 167).** Registered as an
  `AUDIT_EDITION_ONLY_GATES` entry; the routes are owned by `AUDIT`.
