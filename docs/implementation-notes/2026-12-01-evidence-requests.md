# 2026-12-01 — Evidence requests: model, status machine, API and opening email (#6038, Step 9b)

## Design

Owner decisions 2026-12-01 (decision 10 in `docs/auditor-workspace-design.md`).
An auditor asks the client for evidence for one audit; the client answers by
linking evidence and submitting; the auditor accepts it or returns it.

```
DRAFT ──open──▶ OPEN ──submit──▶ SUBMITTED ──accept──▶ ACCEPTED
  │               │  ▲               │                     │
  │               │  └──submit── RETURNED ◀──return────────┘ (reason)
  │               │                  ▲                     │
  └──cancel───────┴──cancel──────────┴───────reopen────────┘ (reason)
                         ▼
                     CANCELLED
```

- **Two sides.** Requesters (one to five, the creator always one) stand on the
  audit fieldwork floor; requestees (one to five once open) hold
  `evidence.upload`; nobody on both. The use case checks every named person's
  own permissions through an ACTIVE membership; the trigger
  `audit_evidence_request_people` holds the counts and the sides for any
  writer, under a per-request advisory lock.
- **Every step is a compare-and-set** on the status read. An acceptance also
  re-asserts in its `WHERE` that the caller is not the submitter, and the CHECK
  `AuditEvidenceRequest_acceptor_not_submitter` holds it in the database.
- **Numbering per audit** through `AuditEvidenceRequestSequence`, the
  `TaskKeySequence` upsert-increment, keyed `(tenantId, auditId)`; the trigger
  `audit_evidence_request_frozen` keeps the number, audit and creator.
- **Drafts** are listed and read only for fieldwork holders; to anybody else a
  draft is a 404, and so is its comment thread.
- **Opening** is one act over drafts of one audit, all or none: one read of the
  rows, one read of everyone's eligibility, every check, then the writes. With
  `notifyByEmail`, each requestee gets ONE `EVIDENCE_REQUESTS_OPENED` email
  listing every request the act opened for them; the outbox dedupe key carries
  a digest of the act's request ids, so a retry sends nothing twice.
- **Comments** gain a fifth target, `EVIDENCE_REQUEST` (read under
  `audits.view`); a comment notifies the requesters and, once it is open, the
  requestees.
- **Evidence download.** Evidence linked to a request is downloadable by the
  read tier on the same terms as control-linked evidence, server
  (`downloadEvidenceFile`) and client (`mayDownloadEvidenceFile`) alike. A
  missing count reads as zero, so it refuses.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/audit-workflow.prisma`, migration `20261201100000_audit_evidence_requests` | Five tables, CHECKs, triggers, RLS; `Comment.evidenceRequestId` |
| `src/lib/audit-evidence-requests/rules.ts` | The status machine, who acts, edit and link windows, offered actions (pure) |
| `src/app-layer/policies/audit-evidence-request.policies.ts` | Throws on the rules; `AUTHZ_DENIED` for who-acts refusals |
| `src/app-layer/usecases/audit-evidence-requests.ts` | The only writer: list, get, create, update, open, transition, link, unlink, the opening email |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/**` | The API |
| `src/app-layer/notifications/templates.ts`, `enqueue.ts` | `buildEvidenceRequestsOpenedEmail` |
| `src/app-layer/usecases/comments.ts`, `src/lib/comments/comment-rules.ts` | The fifth comment target |
| `src/app-layer/usecases/evidence.ts`, `src/lib/evidence-download-access.ts` | The download rule |

## Decisions

- **Opening is one audit at a time** (`MIXED_AUDITS`), which is what makes
  "one email per person per act" exactly one email.
- **A draft may name no requestee** (an import saved as drafts); opening
  requires one.
- **Submitting needs linked evidence or a note**, so a request is never
  submitted empty.
- **Titles stay plaintext**; descriptions, response notes and return reasons
  are encrypted and never reach an email, a notification or an audit row.
- **Names are read in one batched `User` read** keyed by the ids on this
  tenant's own participant rows; the participant tables carry no `User`
  foreign key, so an erasure is not blocked by them.
- **EDITOR stands on the fieldwork floor** (`canWrite`), so an Editor sees
  drafts and may be a requester. That follows the floor as decided in #6035;
  a narrower draft audience would be a new decision.
- **The calendar excludes `dueDate`** until Step 11 (#6040), which adds the
  projection with the reminders and digest.
