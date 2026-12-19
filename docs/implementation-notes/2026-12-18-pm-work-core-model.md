# 2026-12-18 — The PM module's work core model (A1)

**Commit:** `feat(modules): the PM module's work core model (A1)`

## Design

Islestone's sub-phase 2.1 (the work-item model), ported into the `pm`
Postgres schema (owner decision 808) as the module's own work engine (owner
decision 799 reversed D11). Fourteen tenant tables, three enums, one
migration. The usecases, routes, activity and jobs are A2.

The migration is `prisma migrate diff` output plus what Prisma cannot say:
`COLLATE "C"` on every `sortKey` (fractional keys compare by byte), the
parent link `NO ACTION DEFERRABLE INITIALLY DEFERRED` (a move rewrites a
parent and its sub-items in one transaction), the relation CHECKs, the
partial uniques, the immutable state category, the grants (key bookkeeping
is never deleted) and row-level security: Platform's three policies plus the
module's RESTRICTIVE `module_visibility` on `app.held_modules`, the shape the
task engine's module rows already use.

The assignee key is RESTRICT, so P8's member-removal hook gets its first
user: two passes around the membership's lock, items locked in id order,
unassigned, versions increased.

## Files

| File | Role |
|---|---|
| `prisma/schema/pm-work.prisma` | The model, `@@schema("pm")` |
| `prisma/schema/auth.prisma` | `pm`-prefixed back relations on Tenant, TenantMembership, User |
| `prisma/migrations/20261218210000_pm_work_core/migration.sql` | The tables and every construct Prisma cannot declare |
| `src/app-layer/usecases/pm/member-removal.ts` | The two passes |
| `src/app-layer/repositories/pm/WorkItemMemberRepository.ts` | The lock and the clear |
| `src/lib/modules/pm/member-removal.ts` | The hook's declared entry point (a SEAM) |
| `src/app-layer/usecases/member-removal-hooks.ts` | PM's hook registered |
| `eslint-rules/module-boundaries.js` | The SEAM, and the hook interface in `PLATFORM_APP_LAYER` |
| `src/lib/security/encrypted-fields.ts` | `WorkItem` and `PmComment` text, encrypted |
| `src/lib/security/person-columns.ts` | Five `name` columns that name no person |
| `tests/helpers/prisma-enum-order.ts` | Reads schema-qualified enum DDL |
| `tests/integration/pm-work-core.test.ts` | Catalogue, isolation and the removal hook |

## Decisions

- **Only 2.1's columns.** Islestone's `WorkItem` has grown thirty columns
  since 2.1 (cycle, milestone, estimates, goal, waiting on, answer, rich
  text's pair). Each later area adds its own in its own migration, so a
  column never lands before the code that owns its rules. The one exception
  is the rich-text pair: Islestone stores both from 4.1g on, and starting
  with both means no conversion job here (decision 800, start fresh).
- **`PmComment`, not `Comment`.** `Comment` is a `public` model; one Prisma
  client cannot hold two models of one name, whatever their schemas.
- **The hook widens `app.held_modules` for its own statements.** The key
  refuses the delete whether or not the workspace still holds PM, and
  foreign-key checks ignore row-level security, so a withdrawn module's
  rows would refuse a removal the hook could not see. The setting is read,
  widened and restored inside the hook; nothing after it sees PM rows.
- **No change notices yet.** Islestone's `unassignAll` records item notices;
  the module's live views arrive with A3, and the notices with A2's writes.
- **The enum guard learns schemas instead of an exemption.** `pm`'s
  `WorkItemPriority` shares its name with the task engine's mapped type;
  the guard now keys a non-`public` type as `schema.name`, so both are
  checked, and a `public` name reads as before.
