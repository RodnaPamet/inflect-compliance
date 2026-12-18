# 2026-12-18 — Infleqt Audit 4Uf: template files on a request

**Commit:** see PR for #6449 (Infleqt Audit 4Uf)

## Design

The firm attaches files to an evidence request for the client to download and
fill in: a blank workbook, a stock-count sheet (owner decisions 120-123).

```
AuditEvidenceRequestTemplate (audit-workflow.prisma)
  id, tenantId, requestId → AuditEvidenceRequest (cascade),
  fileRecordId → FileRecord (restrict), addedByUserId, createdAt
  trigger audit_evidence_request_template_frozen: no UPDATE, ever
  app_user: SELECT, INSERT, DELETE. RLS tenant_isolation + superuser_bypass.

usecases/evidence-request-templates.ts   the only writer
  add      readRequest + assertCanEditEvidenceRequest, cap 10,
           storeScannedUploadAlone (own record), asked again in the write tx
  remove   same gate; FileRecord locked FOR UPDATE, row deleted, holders
           counted; the last holder marks the record DELETED and drops bytes
  download readRequest (a draft reads as missing); serveTemplateFile
  copyTemplatesInTx  copy-forward: FileRecord FOR SHARE, STORED only

client-evidence-requests.ts
  getClientEvidenceRequest  templates (file name, size, safety; no person)
  downloadClientRequestTemplate  loadVisibleRequest + assertClientMay READ

services/client-request-files.ts
  assertServable / openServable split out of serveClientItemFile;
  serveTemplateFile = the same gates, no audit row

routes  GET        …/evidence-requests/:id/templates               audits.view
        POST       …/evidence-requests/:id/templates               audits.fieldwork
        DELETE     …/evidence-requests/:id/templates/:tid          audits.fieldwork
        GET        …/evidence-requests/:id/templates/:tid/download audits.view
        GET        …/client/requests/:id/templates/:tid/download   getClientCtx

screens firm request page   Documents tab, first section (RequestTemplatesSection)
        client request page Documents tab, first section (RequestTemplateList)
        request form        "Templates for the client" section (RequestFormTemplates)
        copy-forward dialog "Copy template files" switch, on by default
```

## Files

| File | Role |
| --- | --- |
| `prisma/schema/audit-workflow.prisma`, `auth.prisma`, `evidence.prisma` | The model and its back-relations |
| `prisma/migrations/20261218170000_audit_evidence_request_templates/` | Table, FKs, freeze trigger, RLS, grants |
| `src/app-layer/usecases/evidence-request-templates.ts` | Add, remove, list, download, copy |
| `src/app-layer/usecases/audit-evidence-requests.ts` | Templates on the request view; copy-forward's `copyTemplates` |
| `src/app-layer/usecases/client-evidence-requests.ts` | Templates on the client's read and download; removal counts templates as holders |
| `src/app-layer/services/client-request-files.ts` | Serving split so a template is served without an audit row |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/[requestId]/templates/**` | The firm's routes |
| `src/app/api/t/[tenantSlug]/client/requests/[requestId]/templates/[templateId]/download/route.ts` | The client's download |
| `src/components/evidence-requests/RequestTemplateList.tsx` | The list both sides render |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestTemplatesSection.tsx` | Attach and remove on the request page |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormTemplates.tsx` | The form's section and the save-time apply |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormPage.tsx` | Save, attach, then open |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/CopyForwardModal.tsx` | The copy switch |

## Decisions

- **Who changes templates is the request's own edit rule** (decision 120):
  `assertCanEditEvidenceRequest`, so a requester doing fieldwork, while the
  request is Draft, Open or Returned. The page offers Attach and Remove on
  `actions.edit` and computes nothing. A refusal for the status is the edit
  rule's own 409 `WRONG_STATUS`.
- **A template is stored as a record of its own, and shared only by
  copy-forward.** `storeScannedUploadAlone` skips the SHA-256 dedup, so a
  record is never shared with somebody's Evidence. Copy-forward shares it
  (decision 122): next year's request points at the same bytes. Removing a
  template deletes the bytes only when no holder is left, counted after the
  record is locked `FOR UPDATE`; copy-forward takes the records `FOR SHARE` and
  keeps only those still STORED, so a removal and a copy at the same moment
  never leave a template pointing at deleted bytes.
- **The form attaches after the save** (decision 121). Nothing is sent while
  the form is open. A new request sent to the client with files chosen is
  created as a draft, its files attached, and only then opened through the
  open route with the person's email choice, so the client is never told of a
  request whose files are still on their way. A file that fails is named and
  the person lands on the request's page, whose section offers it again; a
  failed open leaves the request a draft and says so.
- **The copy-forward switch defaults on, also in the API** (`copyTemplates`
  absent reads as true), so the dialog and a direct call agree.
- **A download writes no audit row** (decision 123). `serveTemplateFile` runs
  the same gates as an item's file (STORED record, tenant key, virus verdict)
  without the `EVIDENCE_REQUEST_CLIENT_FILE_DOWNLOADED` row. The routes still
  write the file-egress ledger (`recordFileDistribution`): the owner chose to
  keep it, so a late virus verdict on a template can name who already has it.
- **The client sees the file and nothing of who attached it.** The client
  view carries name, size and safety only; the firm's view adds who attached
  it and when.
- **The client-item removal now counts templates as holders.** No template
  shares a client item's record today, but the holder count is the one place
  that decides whether bytes are deleted, so it names every holder.
- **The client-items and copy-forward integration tests clean up their users
  by lookup hash.** They matched on the email, which is encrypted at rest, so
  they never removed their users and failed on every second local run.
