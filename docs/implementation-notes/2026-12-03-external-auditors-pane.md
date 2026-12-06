# 2026-12-03 — The External auditors pane (auditor step 15b, #6044)

## Design

Step 15a gave the role its writer behind four routes. This step puts a page on them: `/t/:slug/admin/external-auditors`, gated on the server (`admin.view` + `admin.members`), modelled on the DSAR register.

```
page.tsx (gateAdminPage, listExternalAuditors) ── initial view ──▶ ExternalAuditorsClient
   EntityListPage: state filter, search, table of grants
   ├─ InviteModal    POST …/external-auditors          → shows the link and whether it was emailed
   ├─ GrantSheet     PUT  …/:grantId, POST …/:grantId/revoke (ConfirmDialog, tone danger)
   └─ TemplateModal  PUT  …/template
   after every write: GET …/external-auditors (the server decides each state)
```

`grant-form.ts` holds the form rules as pure functions:
- Download is offered on Evidence only, and only while it is viewed.
- Cycles are offered only for a cycle-limited grant; a cycle no longer offered is dropped when an existing grant is edited.
- The expiry is a day, sent as the end of that UTC day. The picker offers today to 364 days out, so the server's 365-day bound is never crossed.

## Files

| File | Role |
| --- | --- |
| `src/app/t/[tenantSlug]/(app)/admin/external-auditors/page.tsx` | the gated server page |
| `…/ExternalAuditorsClient.tsx` | the list, the default card, and the three surfaces |
| `…/GrantFields.tsx` | the area matrix, scope and expiry, shared by the invitation and the sheet |
| `…/InviteModal.tsx`, `GrantSheet.tsx`, `TemplateModal.tsx` | one action each |
| `…/grant-form.ts` | the form's rules |
| `tests/e2e/external-auditor-invitation.spec.ts` | invite → redeem → read → revoke → nothing |
| `docs/user/guide/admin/external-auditors.md` | the help page |

## Decisions

- **The list is read again after every write** rather than patched locally. A row's state (invited, active, revoked…) is the server's to decide, and the invitation's row only exists once the server wrote it.
- **The revoke confirmation says the access cannot come back**, and how to give it again (owner decision 2026-12-03: revoking stamps the grant only). The sheet of a revoked or closed grant offers no change, as the server refuses one.
- **The default card is configuration, shown above the table.** Its summary names the areas, the scope and the days, and says when nothing has been saved yet.
- **The invitation link is shown even when the email was sent**, so an administrator can pass it on when mail is slow. It is valid for seven days and only the invited address can accept it.
