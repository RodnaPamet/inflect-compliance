# 2026-12-10 — Infleqt Audit 1b: a firm's staff on its clients

**Commit:** `feat(edition): assign a firm's staff to its clients` (and the Team panel commit after it)

## Design

An audit firm (an organization whose edition is `AUDIT`) has three kinds of
people: Owners and Admins (partners and managers), who reach every client
through the organization's existing admin fan-out, and staff, who are the
firm's `ORG_READER` members and reach only the clients they are put on.

```
Clients page ── Team (canManageMembers) ──► ClientTeamSheet (next/dynamic)
                                               │ GET / POST / DELETE
                                               ▼
              /api/org/:slug/tenants/:tenantId/team  (requireOrgPermission)
                                               │
                                               ▼
                         usecases/firm-client-team.ts
             assign ─► TenantMembership { role: AUDITOR, status: ACTIVE,
                                          provisionedByOrgId: firm }
             unassign ─► deleteMany (only rows the firm tagged)
             releaseFirmStaffAssignments ◄── org-members.ts
                 (removal from the firm; promotion to ADMIN/OWNER)
```

The assignment is an ordinary tenant membership, so the workspace's own
gates, the JWT membership claim and every role check already apply to it.
The tag `provisionedByOrgId` is what makes it the firm's: only tagged
AUDITOR rows are listed as assigned, taken off, or released.

`listFirmClients` narrows to the clients where the caller holds an ACTIVE
membership when they are not admin-tier, so a staff member's Clients page
lists only their clients.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/firm-client-team.ts` | List, assign, unassign, release; the only writer of a staff assignment |
| `src/app/api/org/[orgSlug]/tenants/[tenantId]/team/route.ts` | GET / POST / DELETE, `canManageMembers` |
| `src/app-layer/usecases/org-members.ts` | Releases assignments on removal and on promotion, inside the same transaction |
| `src/app-layer/usecases/org-tenants.ts` | Staff see only their clients |
| `src/app/org/[orgSlug]/(app)/tenants/ClientsTable.tsx` | Team action on each row for a partner or manager |
| `src/app/org/[orgSlug]/(app)/tenants/ClientTeamSheet.tsx` | The panel: assigned staff, remove with undo, add from the firm's staff |
| `src/app/org/[orgSlug]/(app)/tenants/new/YearEndPicker.tsx` | 1a's year-end pickers, split out so they load on demand (bundle budget) |
| `tests/guardrails/no-auto-join.test.ts`, `tests/unit/no-direct-prisma.test.ts` | The new membership writer is listed |

## Decisions

- **Staff are `ORG_READER`, not a new org role** (owner decision 31). A new
  `OrgRole` value is a two-deploy enum change and every org reader would need
  teaching; Reader already reaches nothing in an audit firm's console beyond
  what a staff member should see.
- **The client role is `AUDITOR`.** It already carries fieldwork and nothing
  administrative, and the External auditor role is for people outside the firm.
- **A person the workspace already holds another way is refused, untouched**
  (409). Converting a workspace's own member into a firm assignment would let
  the firm take that membership away later.
- **Removal is at once** (owner decision 33), behind the panel's standard undo
  window: the DELETE is sent when the window closes. Leaving the firm and
  promotion release every assignment in the same transaction as the change,
  before the admin fan-out runs, so a promoted person ends with ADMIN rows,
  not AUDITOR ones.
- **The surface refuses a Compliance organization** (`NOT_IN_EDITION`) in the
  usecase; the route's permission is `canManageMembers`, so a staff member's
  attempt is an audited `ORG_AUTHZ_DENIED`.
- **The panel is loaded with `next/dynamic`**, and so are 1a's year-end
  pickers: the Combobox put the org new-workspace page 3.5 KB over the root
  bucket's First Load JS budget, and the panel would have done the same to
  the Clients page.
