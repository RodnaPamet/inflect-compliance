# 2026-11-29 — The Auditor role's two keys that did nothing

Step 4 of the auditor programme (#6029, issue #6033).

## Design

The built-in AUDITOR role held two keys that reached nothing:

- **`audits.share`.** Sharing a pack is decided by built-in role (OWNER,
  ADMIN; `src/lib/audit-readiness/access.ts`), so the key gated nothing. It is
  now `false` for AUDITOR.
- **`admin.compliance_dsar_view`.** The DSAR page asked for `admin.view`, and the
  edge refused every `/api/t/:slug/admin/**` call from an AUDITOR membership.
  Owner decision (2026-11-29): make it work, so an auditor reads the register
  as compliance evidence.

The DSAR fix follows the reconciliation-queue precedent (#5695), gate by gate:

```
edge (src/lib/auth/guard.ts)
  DSAR_VIEW_READ_PATHS = ['/api/t/[slug]/admin/dsar-requests'], GET/HEAD only
  DSAR_VIEW_EDGE_ROLES = {AUDITOR}
page gate (admin-page-requirements.ts)
  '/admin/dsar-requests': keys [compliance_dsar_view], roles OWNER/ADMIN/AUDITOR
route (unchanged)
  GET   requirePermission('admin.compliance_dsar_view')   ← still the authority
  POST  requirePermission('admin.compliance_dsar_manage') ← edge refuses AUDITOR
  PATCH requirePermission('admin.compliance_dsar_manage') ← edge refuses AUDITOR
way in
  Audits hub link, offered where the page's own row admits the viewer and the
  membership has no admin console (membershipOpensAdminConsole)
```

## Files

| File | Role |
| --- | --- |
| `src/lib/auth/guard.ts` | The DSAR read allowance and its line in `checkAdminAccess` |
| `src/app/t/[tenantSlug]/(app)/admin/_lib/admin-page-requirements.ts` | The page row admits the view key on an AUDITOR membership |
| `src/app/t/[tenantSlug]/(app)/audits/AuditsClient.tsx` | The hub link |
| `src/lib/permissions.ts` | `audits.share` off for AUDITOR; the org drill-down comment corrected |
| `tests/unit/dsar-view-key-edge.test.ts` | The edge half, with the real middleware |

## Decisions

- **A separate allowance, not a line in `AUDITOR_ADMIN_READ_PATHS`.** That list
  is the agent inventory's. The DSAR register is a different key with its own
  holder set, derived and pinned by its own test, as the reconciliation queue's
  is.
- **No `admin.view` on the page row.** Requiring it would leave the key dead,
  which is the defect. The row still requires the membership role to be
  OWNER, ADMIN or AUDITOR, so a custom role granting the key on a Reader or
  Editor membership opens nothing, matching the edge.
- **The hub link and the page gate share one predicate.** The page's admission
  rule lives in `src/lib/auth/dsar-register-access.ts`, because a route
  directory is not a module another surface may import from
  (`route-import-boundaries`); the page row reads its roles from there, the hub
  reads `mayOpenDsarRegister`, and a test holds the two equal for every
  built-in role. The link is hidden from OWNER and ADMIN, who reach the page
  from the admin console.
- **Stored custom roles are not migrated.** A custom role on an AUDITOR base
  keeps whatever `audits.share` it states; the key gates nothing anywhere.
- **The org comment** said org administrators are provisioned as AUDITOR
  members of each child tenant. `org-provisioning.ts` writes ADMIN; the
  comment now says so. The ORG_OWNER "when it lands" note was stale too: it
  landed in #4576.
