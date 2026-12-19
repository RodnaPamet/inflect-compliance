# 2026-12-19 — A new workspace's modules and its access review (Inflect Business P12.3b)

**Commit:** `P12.3b feat(modules): choose a new workspace's modules and review its access`

## Design

Creating a workspace from the organization console used to give it every
module the organization holds, with no say and no account of what resulted.
Now the form lists the organization's granted modules, each chosen by
default, and the request names the ones kept. The choice is the per-workspace
opt-out (U26) written at the workspace's birth:

```
createTenantUnderOrg (one transaction)
  planNewWorkspaceModulesInTx   grant lock; live grants + mode; refuse an ungranted choice
  tenant.create, OWNER membership, onboarding
  applyNewWorkspaceModulesInTx  TenantModuleOptOut per unchosen module
after commit
  provisionAllOrgAdminsToTenant (unchanged, best-effort)
  auditNewWorkspaceModuleChoice ORG_MODULE_WORKSPACE_OPTED_OUT, atCreation (best-effort)
  readModuleAccess(creator)     -> access review, or null
```

The response carries the review: the creator's role, the admins provisioned,
the organization's mode, and per granted module what the creator holds
(FULL, READ_ONLY, NEEDS_SEAT, NOT_HELD, SWITCHED_OFF), read through the one
access reader after the commit. The form shows it and "Open workspace" goes
on from there. An organization holding no modules, and an audit firm, keep
the direct redirect.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/org-module-grants.ts` | the plan, the opt-out write and the audit, beside the grant writer |
| `src/app-layer/usecases/org-tenants.ts` | calls them in and after the creating transaction; builds the review |
| `src/app-layer/schemas/organization.schemas.ts` | `modules`: known values, each once |
| `src/app/api/org/[orgSlug]/tenants/route.ts` | passes the choice, answers `access` |
| `src/app/org/[orgSlug]/(app)/tenants/new/*` | the choice, the review, where the workspace opens |
| `tests/guards/module-grant-single-seam.test.ts` | the three verbs have one caller, in transaction order |

## Decisions

- **Written by the grant writer, not by the creation usecase.** The single
  seam guard holds `org-module-grants.ts` as the only writer of the opt-out
  table. The creation calls three exported verbs instead of writing the table
  itself, and the guard pins that `org-tenants.ts` is their one caller and
  that it plans before the workspace row and applies after it.
- **The plan takes the grant lock first.** The platform operator's grant and
  withdrawal take the same lock, so a choice is decided wholly before or
  wholly after a grant change: a module withdrawn at the same moment is
  refused rather than recorded as kept.
- **Refuse, never drop.** A chosen module the organization does not hold is a
  409 naming the modules, and nothing is created. Silently dropping it would
  create a workspace the person did not ask for.
- **The choice narrows only.** No choice keeps every granted module, which is
  what a workspace created before this change holds. A module granted later
  reaches the workspace as it reaches every workspace that has not switched
  it off: the choice records what was offered, not a standing refusal.
- **The review is the server's reading, not the form's echo.** It is read
  through `readModuleAccess` after the commit, so it reflects the commercial
  term and the seat as the gate will apply them. A failure to read it leaves
  the workspace as created and answers `access: null`, the same best-effort
  shape as the admins' provisioning.
- **Where it opens.** An explicit-mode organization's workspace reaches no
  compliance product, so its dashboard would refuse. It opens on the first
  module the creator holds in full, else on its tasks, and the form offers no
  framework in that mode.
