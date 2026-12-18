# 2026-12-18 — Infleqt Audit 4Ue: notes on a request

**Commit:** see PR for #6448 (Infleqt Audit 4Ue)

## Design

The firm keeps notes on an evidence request: a dated list beside the
description, read and written by the firm side only (owner decisions
116-119).

```
AuditEvidenceRequestNote (audit-workflow.prisma)
  id, tenantId, requestId → AuditEvidenceRequest (cascade),
  authorUserId, noteText (encrypted), createdAt, editedAt
  trigger audit_evidence_request_note_frozen: author, request, createdAt fixed;
  editedAt never goes back. RLS tenant_isolation + superuser_bypass.

usecases/evidence-request-notes.ts      the only writer
  list / add / edit / delete            assertCanUseRequestNotes (audits.view + fieldwork)
                                        assertNoteAuthor for edit and delete
  countRequestNotes                     the list's count, for fieldwork only

routes  GET, POST   …/evidence-requests/:id/notes          audits.fieldwork
        PATCH, DELETE …/evidence-requests/:id/notes/:noteId

auditor request page  RequestPageBody besideDescription = RequestNotesPanel
                      (only when the read says notesVisible)
auditor list          "N notes" under the title while Show details is on
```

## Files

| File | Role |
| --- | --- |
| `prisma/schema/audit-workflow.prisma`, migration `20261218150000_audit_evidence_request_notes` | The table, its CHECKs, the freeze trigger and its row policies |
| `src/lib/security/encrypted-fields.ts` | `noteText` in the Epic B manifest |
| `src/app-layer/policies/audit-evidence-request.policies.ts` | `assertCanUseRequestNotes`, `assertNoteAuthor`; each refusal of a member who may see audits writes `AUTHZ_DENIED` |
| `src/app-layer/usecases/evidence-request-notes.ts` | List, add, edit, delete, count |
| `src/app-layer/usecases/audit-evidence-requests.ts` | `notesVisible` on every request read; `noteCount` on the list for fieldwork |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/[requestId]/notes/…` | The two routes; rule in `route-permissions.ts` |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestNotesPanel.tsx` | The panel: list, add, edit and delete one's own, delete with undo |
| `src/components/evidence-requests/RequestPageBody.tsx` | `besideDescription`: two columns at `xl`, stacked below |

## Decisions

- **"Firm only" means "doing audit fieldwork".** In Infleqt Audit the other
  side is a Client, who never holds `audits.view`; in Inflect Compliance the
  people asked are members, and a member without fieldwork (a READER asked for
  evidence) is on the asked side. The fieldwork floor (`mayDoAuditFieldwork`)
  is the line between the sides in both products, so it decides who reads and
  writes notes (decision 118: any of them, not only the requesters).
- **A dated list, not one field** (decision 117). Each note is its author's;
  an edit stamps `editedAt` and the panel says "(edited)". The trigger freezes
  the author, the request and the time written; it cannot also require the
  stamp on a text change, because the key-rotation sweeps re-wrap the
  ciphertext with every other column unchanged and an edit also writes fresh
  `v2:` ciphertext, so the database cannot tell the two apart. The usecase
  stamps it.
- **A note is deleted, not hidden.** Notes are working notes, not evidence;
  the audit trail records that a note was added, edited or deleted (by id,
  never the text), and the undo window (Epic 67) covers a slip.
- **A completed or cancelled audit's notes no longer change**, as its
  requests do not.
- **No client read selects a note.** The client usecases select their own
  columns; the integration test also asserts a client request read carries no
  note text.
- **At most 200 notes a request, 4,000 characters each**, so the list read is
  bounded and the panel stays a panel.
