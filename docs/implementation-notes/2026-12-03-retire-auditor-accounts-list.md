# 2026-12-03 — Retire the "auditor accounts" list (auditor step 16, #6045)

**Commit:** see the pull request for #6045.

## Design

The named-auditor list under Audits (`/audits/auditors`) recorded external
auditors and the packs each was meant to see, and gave them nothing: no
sign-in, no access. Step 15 gave External auditors a real writer, an
invitation from Admin → External auditors that carries a grant. Owner
decision (programme #6029): keep share links, retire the list.

```
before                                   after
/audits/auditors  (client page)          /audits/auditors  (server page)
  GET/POST  /api/…/audits/auditors         admits the External auditors pane?
  POST/DEL  /api/…/audits/auditors/access    yes → redirect to
  DELETE    /api/…/audits/auditors/[id]        /admin/external-auditors?moved=auditors
                                                  (the pane shows a "moved" notice)
                                             no  → a notice saying where it went
```

Removed: the five usecases (`inviteAuditor`, `revokeAuditorAccount`,
`grantAuditorAccess`, `revokeAuditorAccess`, `listAuditors`), the three
route files and their two `ROUTE_PERMISSIONS` rules, the helpers only they
used (`assertCanManageAuditors`, `AUDITOR_MANAGER_ROLES`, `mayManageAuditors`,
the `manageAuditors` / `changeAuditorAccess` access flags,
`src/lib/auditor-refusals.ts`), the SWR key, the `audits.auditorsAdmin`
messages. The Audits hub's link now opens Admin → External auditors, offered
only to a viewer who can open it.

Kept for one release: the `AuditorAccount` and `AuditorPackAccess` tables.
The audit log names an auditor by account id (`auditPersonRef`, kind
`auditor`), and `AuditLogRepository` resolves those ids to a name, so old
`AUDITOR_*` rows keep reading as a person rather than an id. Step 17 (#6046)
decides the tables' end.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/audit-readiness/sharing.ts`, `index.ts` | the five usecases removed |
| `src/app-layer/policies/audit-readiness.policies.ts`, `src/lib/audit-readiness/access.ts` | the role helpers only those used, removed |
| `src/app/api/t/[tenantSlug]/audits/auditors/**` | the three routes, deleted |
| `src/lib/security/route-permissions.ts` | their two rules, removed |
| `src/app/t/[tenantSlug]/(app)/audits/auditors/page.tsx` | a server page: redirect or notice |
| `src/app/t/[tenantSlug]/(app)/admin/external-auditors/*` | the "moved" notice on `?moved=auditors` |
| `src/app/t/[tenantSlug]/(app)/audits/AuditsClient.tsx` | the hub link repointed and gated |

## Decisions

- **Redirect only those the pane admits.** The old page was readable by
  Owners and Admins; the pane asks `admin.view` + `admin.members` on an
  OWNER or ADMIN membership. Sending everybody there would show a custom-role
  holder the admin console's forbidden page with no explanation, so the
  server page asks the pane's own requirement (`admitsAdminPage` over
  `ADMIN_PAGE_REQUIREMENTS['/admin/external-auditors']`) and tells everybody
  else where the list went.
- **The hub link asks the same requirement on the client**, through the same
  module the admin layout already imports, so it is offered exactly where it
  opens.
- **No migration.** Dropping the tables would cut the audit log's names for
  the rows the list wrote; that is step 17's call, a release later.
- **The historical-name check moved.** The integration test that wrote
  `AUDITOR_*` rows through the removed usecases is gone with them;
  `tests/unit/audit-person-ref.test.ts` still holds that such a row resolves
  to an auditor id.
