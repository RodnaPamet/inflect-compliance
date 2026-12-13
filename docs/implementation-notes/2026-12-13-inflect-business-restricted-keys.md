# 2026-12-13 — Inflect Business P02.1c: payroll, bank and treasury keys

**Commit:** `feat(modules): payroll, bank and treasury data need an owner's grant to a person (P02.1c)`

## Design

Owner decision U20: an OWNER or ADMIN does not see payroll, bank or treasury
data by default. Access needs an explicit grant and an audit row.

```
role set (built-in or custom)  ──┐
                                 ├─ withRestrictedAccess ─▶ appPermissions
TenantMembership.restrictedAccess┘   (sets the listed restricted keys true)
```

- A new permission domain, `erp`, holds the three keys `payroll_view`,
  `bank_view` and `treasury_view`. Every built-in role states them false.
- A role can never carry them. `validatePermissionsJson` refuses a custom
  role that sets one, and `parsePermissionsJson` skips them when it reads a
  stored role, so the base's false stands. That makes a data migration of
  existing custom roles unnecessary: a stored `true`, if one existed, is never
  read.
- A person holds a key only through their membership's own list, written by
  one usecase behind one OWNER-only route. The context builders lay the list
  over the role's set, so every gate that reads `appPermissions` sees it.
- No API-key scope reaches the domain, and `*` resolves to ADMIN's set, which
  is false.

## Files

| File | Role |
|---|---|
| `src/lib/permissions.ts` | `erp` domain, `RESTRICTED_PERMISSION_KEYS`, `withRestrictedAccess`, validator and parser rules |
| `src/lib/tenant-context.ts`, `src/app-layer/context-system.ts`, `usecases/workflow-runs.ts` | Lay the grant over the role's set in each context builder |
| `prisma/schema/auth.prisma`, migration `20261213140000_membership_restricted_access` | `TenantMembership.restrictedAccess` and its two CHECKs |
| `usecases/membership-restricted-access.ts`, its schema and route | The one writer |
| `src/lib/security/route-permissions.ts` | The route's rule, above the members catch-all |
| `admin/members/RestrictedAccessCell.tsx`, `page.tsx` | The column and the page's one dialog, shown only where ERP is held |
| `admin/roles/page.tsx` | The custom-role grid offers no restricted key |
| `src/lib/modules/erp/manifest.ts` | ERP declares the three keys |

## Decisions

- **A per-person list, not a role.** U20 asks for an explicit grant to
  somebody. A custom role carrying the keys would let an ADMIN who manages
  roles hand them out, and a role change would move them silently. A list on
  the membership is granted to one person and audited per person.
- **OWNER-only, by the built-in role.** The same gate as the line of defence:
  `admin.owner_management` and a built-in OWNER, in person. A custom role
  carrying the owner key does not make its holder one.
- **An OWNER may grant their own membership.** U20 asks that OWNER not see
  payroll by default, not that an OWNER can never choose to. The audit row
  records `ownMembership: true`, so a self-grant is visible. This is an
  assumption to confirm with the owner.
- **Adding needs ERP; taking away never does.** The keys belong to ERP's data,
  so a grant in a workspace without ERP grants nothing useful and is refused.
  A grant can always be removed, also after ERP is withdrawn.
- **Conditional write.** The update names the stored list in its WHERE, so two
  owners editing one member at once cannot both win; the loser gets a 409 and
  reloads.
- **The dialog belongs to the page.** The members table re-derives its column
  definitions as its reads land and remounts cells, so a dialog held in a cell
  closed under the person editing it. The cell shows the summary and the
  Change button; the page holds the one dialog.
- **Only the three read keys now.** Preparing or releasing a payroll run, and
  any medical data, belong to the phases that build them (P20 to P24). They
  join the same list and the same CHECK in their own migration.
