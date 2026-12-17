# 2026-12-17 — Infleqt Audit 3d: asking the client

**Commit:** see the pull request for #6239.

## Design

Two auditor-side changes, from owner decisions 71 and 72 of
`docs/infleqt-audit-roadmap.md`.

**Who a request is asked of.** In an audit firm's client workspace the
people who answer a request are the client's people. One predicate decides
it for every reader:

```
mayAnswerEvidenceRequest(membership, edition)
  CLIENT            → yes (2b)
  edition AUDIT     → no   (a firm member is never asked)
  otherwise         → evidence.upload, as before
```

`readEligibility` in `audit-evidence-requests.ts` reads the workspace's
edition once and asks the predicate for each requestee, so create, edit and
copy-forward refuse a firm member with the existing `REQUESTEE_NOT_ELIGIBLE`.
The roster route takes a second audience, `evidence-requestee`, which
`listAssignableUsers` filters through the same predicate, and the request
form's "Asked of" picker asks for it. The picker and the write therefore
cannot disagree.

**A Request button on the all-requests list.** A request belongs to one
audit, so `NewRequestFromList` first asks which, from the workspace's open
audits (`isAuditReadOnly` excludes completed and cancelled ones), newest
first, then opens the same `RequestFormModal` the audit's panel opens. It is
shown only to somebody doing fieldwork, the flag the list already reads for
its import action.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/evidence-requestee-eligibility.ts` | The one predicate and the membership select it needs |
| `src/app-layer/usecases/audit-evidence-requests.ts` | `readEligibility` asks it, with the workspace's edition |
| `src/app-layer/usecases/tenant-admin.ts` | `listAssignableUsers` gains `evidenceRequesteesOnly` |
| `src/app/api/t/[tenantSlug]/users/assignable/route.ts` | `audience=evidence-requestee` |
| `src/components/ui/user-combobox.tsx` | The audience type widened |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormModal.tsx` | The "Asked of" picker asks for the new audience |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/NewRequestFromList.tsx` | The list's Request button and audit chooser |
| `src/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient.tsx` | Mounts it for fieldwork |
| `messages/en.json`, `messages/bg.json` | The chooser's words |

## Decisions

- **The rule refuses, not only the picker.** A firm member asked through the
  API, an edit, or a copy-forward from a year when staff were asked, is
  refused by the server. Copy-forward already drops people who no longer
  qualify, so last year's staff requestees fall out of the copy.
- **No new refusal reason.** `REQUESTEE_NOT_ELIGIBLE` already names this
  case, and its message already says "or a client".
- **Requests stored before 3d keep their requestees.** A firm member asked
  earlier is not removed; the rule applies to the next write that names
  people. Rewriting stored requests would change who answers a request in
  flight.
- **The chooser lists the audits the client sees nothing of yet.** A planned
  audit is open and can take a draft request, as on the audit's own panel.
