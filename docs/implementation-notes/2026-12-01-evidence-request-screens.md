# 2026-12-01 — Evidence request screens (#6039, Step 10a)

## Design

The screens over the Step 9 API (`/api/t/:slug/audits/evidence-requests`).
Every button on a request comes from its `actions` (the server's answer to
what this viewer may do), so the pages compute no permission of their own.

```
/audits                     the audit's pane: "Evidence requests (N open)",
                            the first five, View all, Request (fieldwork, open audit)
/audits/requests            EntityListPage; filters audit / status / mine / overdue;
                            off the fieldwork floor, starts on "Asked of me";
                            Export CSV when one audit is chosen
/audits/requests/[id]       EntityDetailLayout: meta, buttons from actions,
                            what is asked, people, evidence (link / upload / unlink
                            behind Undo), history, discussion (EVIDENCE_REQUEST thread)
```

Opening a request asks "Email the people asked?" every time (owner decision
10.6): Send or Skip; any other way out opens nothing.

## Files

| File | Role |
| --- | --- |
| `audits/requests/page.tsx`, `RequestsClient.tsx`, `filter-defs.ts` | The list |
| `audits/requests/[requestId]/*` | The detail page, its loading skeleton |
| `audits/requests/_components/RequestFormModal.tsx` | Create (Save as draft / Request) and edit |
| `audits/requests/_components/RequestActions.tsx` | Buttons from `actions` and their dialogs |
| `audits/requests/_components/RequestDialog.tsx` | The one dialog for the email question and a reason or note |
| `audits/requests/_components/EvidenceLinker.tsx` | Link existing, upload new (linked at once), unlink behind Undo |
| `audits/requests/_components/AuditRequestsPanel.tsx` | The audit pane's section, loaded with `next/dynamic` |
| `src/components/ui/user-combobox.tsx` | `maxSelected` for the multi picker (five a side) |

## Decisions

- **The fieldwork floor is read on the server.** The list's server page passes
  a boolean; no client module imports `@/lib/audit-fieldwork`.
- **The pane loads lazily.** The form brings the date and people pickers, which
  the hub never needs, so they stay out of `/audits`' first load.
- **One dialog for the short questions.** The email choice and the reason or
  note share `RequestDialog`, so the screens add two primary buttons (that
  dialog's and the form's), each the last action `modal-action-order` requires.
  Paid for, by the owner's choice, with two inline submits made secondary: the
  control Mappings tab's "Map" and the loss-event register's "Record".
- **Not a ConfirmDialog for the email choice.** Its cancel also fires on Escape,
  so Skip could not be told from changing your mind.
- **People are filtered client-side only for the sides.** The pickers hide the
  other side's picks and cap at five; whether a person may stand on a side is
  the server's answer, shown if it refuses.
