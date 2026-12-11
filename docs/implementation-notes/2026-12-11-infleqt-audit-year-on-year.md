# 2026-12-11 — Infleqt Audit 1d: year-on-year

**Commit:** see pull request for #6229

## Design

A client's workspace stays open across years and holds one audit per year
(owner decision 3). 1d adds the one thing that makes the second year cheap:
the auditor copies last year's evidence requests into this year's audit as
drafts.

```
audit pane → requests panel → "Copy from a prior audit"   (audit edition, fieldwork, audit open)
   CopyForwardModal: prior audit (newest other first) → tick requests → Copy
      POST /api/t/:slug/audits/evidence-requests/copy-forward   (audits.fieldwork)
         copyEvidenceRequestsForward (usecases/audit-evidence-requests.ts)
            fieldwork floor → edition AUDIT → ids, cap, not the same audit
            target writable → source audit in tenant → every id is the source's
            titles already in the target skipped → people re-judged → createEvidenceRequestInTx (DRAFT)
            one EVIDENCE_REQUESTS_COPIED_FORWARD row on the target audit
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/audit-evidence-requests.ts` | `copyEvidenceRequestsForward`; `copiedFrom` provenance on `createEvidenceRequestInTx`'s audit row |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/copy-forward/route.ts` | The route, `audits.fieldwork` |
| `src/lib/schemas/index.ts` | `CopyEvidenceRequestsForwardSchema` |
| `src/lib/security/route-permissions.ts` | The route's rule, before the `[^/]+` request rules |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/CopyForwardModal.tsx` | The modal, loaded lazily by the panel |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/AuditRequestsPanel.tsx` | The button, audit edition only |
| `messages/en.json`, `messages/bg.json` | `audits.evidenceRequests.copyForward.*`, `panel.copyForward` |

## Decisions

- **The usecase lives in the request module.** `audit-evidence-requests.ts`
  is the only writer of the request tables
  (`audit-evidence-request-single-write-seam`); every copy goes through
  `createEvidenceRequestInTx`, so the people rules, the per-audit numbering,
  the sanitising and the per-request audit row are the create path's, not a
  copy of them.
- **People are re-judged, never carried.** A prior requester or requestee is
  kept only if they still qualify today (ACTIVE; fieldwork for a requester,
  evidence upload for a requestee), read once for the whole copy. The copier is
  always a requester, then the prior requesters follow up to five. Anyone left
  out is returned by id and name, for the modal to say, and is not in the audit
  row (an audit row names people by id only and this one names nobody).
- **Nothing of the answer.** No due date, evidence link, response note,
  decision or return reason, and no checklist item, which belongs to the prior
  audit's own checklist. A control is kept unless it has been deleted since.
- **All or nothing on ids.** An id that is not one of the source audit's
  requests refuses the whole copy as not found, so a mixed list cannot copy
  part of another audit.
- **The edition is read from the database**, as every server gate is. The
  button is only the panel's offer; a Compliance workspace's API answer is
  `403 NOT_IN_EDITION`.
- **Drafts tell nobody**, so the copy sends no email and rings no bell; the
  auditor opens the drafts with the existing Open action when ready.
- **The modal is `next/dynamic`.** The audit pane is on every audit; only the
  audit edition can open the modal, so no Compliance page carries its code.
- **One primary, paid for.** `modal-action-order` wants the dialog's last
  action primary and the product-wide ceiling (173) has no room, so Copy and
  Done are one button, and it is paid for by the vendor Subprocessors tab's
  inline "Add", demoted to secondary as the #6039 and #6287 inline adds were.
  The panel's trigger only opens the dialog and is ghost.
