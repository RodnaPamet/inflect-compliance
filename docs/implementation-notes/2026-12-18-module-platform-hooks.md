# 2026-12-18 — Platform hooks across schemas (Islestone module, P8)

**Commit:** see the pull request for P8.

## Design

The Islestone module's tables live in the `pm` Postgres schema (owner decision
808) and will name members, users and workspaces. Four Platform paths had to
learn that before the first module table lands:

| Path | Before | After |
| --- | --- | --- |
| Member removal | deletes the membership | runs each module's hook around a `FOR UPDATE` lock on the membership, then deletes |
| Tenant purge | walks `public` tables with a `tenantId` | walks `TENANT_PURGE_SCHEMAS` (`public`, `pm`), foreign keys across both included |
| Erasure plan | counts every FK to `User` by the bare table name | counts it by its qualified name, `public."User"` only as the target |
| Admin gate (edge, layout) | admits `admin/**` by OWNER or ADMIN | also leaves a role-layered module's section to its handler's key (decision 822) |

```
removeTenantMember: lockTenantOwners → guards → hooks.rowsNaming (held) → membership FOR UPDATE → hooks.rowsNaming (read again) → hooks.afterMembershipLock → delete → MEMBER_REMOVED
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/member-removal-hooks.ts` | The registry, the lock and the runner |
| `src/app-layer/usecases/tenant-admin.ts` | `removeTenantMember` runs the hooks |
| `src/app-layer/usecases/tenant-purge.ts` | `TENANT_PURGE_SCHEMAS`, `purgeTableKey`, `quotedPurgeTable` |
| `src/app-layer/jobs/dsar-erasure.ts` | The plan's catalogue read and counts, schema-qualified |
| `src/lib/modules/layered-admin-section.ts` | `layeredModuleAdminSectionOf`, edge-safe |
| `src/lib/auth/guard.ts`, `src/app/t/[tenantSlug]/(app)/admin/layout.tsx` | The deferral |

## Decisions

- **The rows, then the membership, then the clearing** (issue #6908; until then
  the hook cleared before and after the lock, as Islestone's own removal does,
  and the second clearing asked for rows while it held the membership). A writer
  holds the row it changes when it asks for the person's membership, so the
  removal keeps that order: it holds every row that names the member and writes
  nothing, locks the membership, and reads the rows again. When a writer that
  read the person before the lock has made one more row theirs, everything is let
  go behind a savepoint and it begins again. Only then are the rows cleared.
- **No deactivation hook.** Islestone's deactivation clears nothing; it keeps
  every row naming the person, as inflect's does.
- **Hooks run whatever the module's grant.** Withdrawing a module leaves its
  rows, and they still name the person.
- **A `public` table keeps its bare key in the purge.** The retained set,
  `NEVER_DML` and every guard over them name Platform tables bare; a module
  table is `pm.<Table>`. Model names are unique across the client, so the forms
  never collide.
- **The deferral admits product roles, never a confined one.** An External
  auditor or a Client reaches only its own namespace; the module role layer
  gives them no module role anyway.
- **Tests make their own `pm` tables.** The module has none yet; each suite
  creates its table for the run and drops it, so the tests prove the walk and
  the hook, not a model that does not exist.
