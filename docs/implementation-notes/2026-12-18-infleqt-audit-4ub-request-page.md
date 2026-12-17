# 2026-12-18 — Infleqt Audit 4Ub: the request page

Issue #6445, owner decisions 105 to 108 in `docs/infleqt-audit-roadmap.md`.

## Design

Both request pages, the auditor's `/audits/requests/:id` (shared with Inflect
Compliance, decision 104) and a client user's `/client/requests/:id`, keep
`EntityDetailLayout` for the header and render one shared body,
`src/components/evidence-requests/RequestPageBody.tsx`:

```
header: R-3 · Bank confirmations   [Open] [Due 14 Dec]      [Return] [⋯] [Accept]
┌ Request details ┐ ┌ notice: returned with its reason / submitted, with the auditor ┐
│ Audit           │ │ ▾ Description                                                 │
│ Request  R-3    │ │ [Documents 2] [Discussion] [History]                          │
│ Due             │ │ the chosen tab                                                │
│ Asked by        │ └───────────────────────────────────────────────────────────────┘
│ Asked of        │
│ (Add colleagues)│
└─────────────────┘
```

- **Facts column** (`facts`), stacking above on a phone. The ids the browser
  tests use stay as they were (`…-requesters`, `…-requestees`,
  `…-description`).
- **Tabs** are the shared `TabSelect` inside the right-hand column, so the
  facts sit beside the tabs rather than under a full-width tab bar.
  `?tab=discussion` opens a tab from a link.
- **The header** is `ActionCluster` (one primary, one secondary, a "More"
  menu). The auditor's arrangement is the pure `requestActionLayout`: the
  first offered of Open, Submit, Accept, Reopen, Return leads, Return sits
  beside Accept, and Edit, Cancel and anything else go in the menu. It drops
  nothing the server offers and adds nothing it does not. The client's
  primary is Submit, which now opens a dialog for the note; Recall is in the
  menu.
- **History** is `requestHistory` (`src/lib/audit-evidence-requests/history.ts`),
  pure and shared: the auditor's page builds it from the API row, and the
  client's usecase builds it on the server from the same stamps, leaving out
  the drafting (creation) and cancellation a client never sees, and names who
  took each step.

## Files

| File | Role |
| --- | --- |
| `src/components/evidence-requests/RequestPageBody.tsx` | Facts column, folding description, tabs, the history list |
| `src/lib/audit-evidence-requests/history.ts` | The steps from the stamps, one rule for both sides |
| `src/components/ui/ActionCluster.tsx` | An optional `id` on each action, for pages that select by id |
| `src/app/t/[tenantSlug]/(app)/audits/requests/[requestId]/RequestDetailClient.tsx` | The auditor's page on the body |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestActions.tsx` | `requestActionLayout` and the cluster |
| `src/components/client/ClientRequestDetail.tsx` | The client's page on the body; the Submit dialog |
| `src/app-layer/usecases/client-evidence-requests.ts` | A client's read carries `requesters` and `history` |

## Decisions

- **The client now reads the requesters' names.** Decision 22 already said a
  client sees the names of the auditors who ask; the 3H hardening test had
  listed `requesters` among the firm-only keys of the client's read as a
  precaution. It now asserts the opposite: present, and each entry an id and a
  name only. The drafting time (`createdAt`) is asserted absent instead.
- **History is the stamps, as on the auditor's side.** The row keeps the
  latest submit and the latest decision, so a request returned and then
  accepted shows the acceptance only. A decision is an acceptance while the
  request is ACCEPTED and a return otherwise. A fuller history would read the
  audit trail, which no client reads today; that is a decision of its own.
- **A sub-component's translator has its own name.** The client page binds
  `clientRequests` in three components and `requestPage` once; with `t`
  bound three times the i18n guard could not attribute its keys and counted
  the file as unbindable. `tItems` and `tSubmit` make every key checked.
- **Cancel sits in "More"** although the phone rule of `PageActions` keeps a
  destructive action visible: decision 107 names Cancel among the menu items,
  and Cancel still asks for confirmation.
