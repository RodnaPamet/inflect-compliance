# 2026-12-18 — The module role writer (Islestone module, P5)

**Commit:** see the pull request for P5 (the role layer, deploy 2).

## Design

P4 made `TenantModuleRole` and taught every resolver to read it; nothing wrote
it. P5 adds the one writer, `setMembershipModuleRole`, behind
`PUT /api/t/:slug/admin/members/:membershipId/module-roles` with a literal
`requirePermission('admin.members')` (owner decision 818), and a column on the
Members page for each role-layered module the workspace holds.

```
picker change ─▶ PUT { module, role | null, version | null }
                   │ admin.members (route) ─▶ usecase: a person, a layer, an assignable role
                   ▼
             membership + row read ─▶ version matches? ─▶ owner tier? ─▶ member and module checks
                   ▼
             create | updateMany(version) | deleteMany(version) ─▶ MEMBER_MODULE_ROLE_CHANGED
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/module-roles.ts` | The one writer |
| `src/app-layer/schemas/module-roles.schemas.ts` | The strict body |
| `src/app/api/t/[tenantSlug]/admin/members/[membershipId]/module-roles/route.ts` | The route, `admin.members` |
| `src/lib/modules/role-layers.ts`, `src/lib/modules/pm/contract/roles.ts` | `assignableRoles` on the layer (PM: OWNER to VIEWER) |
| `src/app-layer/usecases/tenant-admin.ts` | The members list carries each row with its version |
| `src/app/t/[tenantSlug]/(app)/admin/members/ModuleRoleCell.tsx`, `page.tsx` | The column |
| `messages/en.json`, `messages/bg.json` | The column's copy and the audit action's label |
| `tests/guards/module-role-single-writer.test.ts` | One writer, one caller, no raw SQL |

## Decisions

- **`null` removes the row.** A member returns to the default from their
  inflect role (decision 817) by deleting the row, not by storing the default:
  a stored default would stop following a later change of the inflect role.
- **The owner tier is asked both ways.** Decision 818 names a move TO the
  module's owner; an admin who could move a module owner down could undo an
  owner's choice, so changing or removing a row that holds the owner role asks
  `admin.owner_management` too.
- **The workspace owner takes no row.** Inflect's OWNER is the module's owner
  whatever a row says, so a row would be dead data the page could mislead with.
- **An inline picker, not a dialog.** One value from a short list, saved on
  change, as the line-of-defence column already does. It adds no primary
  button, so the product-wide primary ceiling is unchanged.
- **The version is the row's, not the membership's.** The row is the thing two
  admins race on; `null` means "I saw no row", and the primary key turns a
  second create into the same 409.
