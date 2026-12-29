# 2026-12-18 — PM granted to organizations (Islestone module, P3)

**Commit:** see the pull request for P3 (the module set, deploy 2).

## Design

P2 taught every reader the `GrantedModule` value `PM` and held it back from
both writers (`MODULES_NOT_OFFERED_YET`). P3 empties that list, so the platform
operator's grant and an organization admin's per-workspace opt-out take PM as
they take CRM and ERP.

**Changed on 2026-12-29:** owner decision 862 lets PM stand beside CRM and ERP, so
`MODULES_NOT_COMBINED` and its refusal, described below, are gone. The lock stays.

Owner decision 836 settles U16's rows for the module: PM alone in an EXPLICIT
organization, PM with GRC in a legacy Compliance organization, never in the
audit edition, and beside CRM or ERP only once U16 is decided for them. The
first two need nothing new (the grant does not look at the policy mode); the
audit edition was already refused for every module. The third is new:
`MODULES_NOT_COMBINED` names, for each module, the modules it may not be
granted beside, and the grant refuses with 409
`MODULE_COMBINATION_NOT_OFFERED` when one of them is live.

The check reads the organization's live grants and then writes, so two grants
at once could each read the other as absent. Both now run in one transaction
that first takes `pg_advisory_xact_lock(hashtext('org-module-grant:<id>'))`.
The grant usecase is the only writer of the table
(`tests/guards/module-grant-single-seam.test.ts`), so the lock covers every
writer.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/org-module-grants.ts` | `MODULES_NOT_OFFERED_YET` emptied; `MODULES_NOT_COMBINED`; the grant's check and write in one locked transaction; the audit-edition sentence names the module |
| `src/data/error-i18n/bg.json` | The new sentences in Bulgarian; the CRM-and-ERP sentence retired |
| `tests/unit/org-module-grants-pm.test.ts` | The lists, and the symmetry of the combination table |
| `tests/integration/org-module-grants.test.ts` | PM's round trip through the route, a workspace's switch, the combination both ways, a grant held behind another's lock, the audit edition |

## Decisions

- **The empty list stays.** The next module that ships readers first uses
  the same two-deploy path; removing the mechanism would mean writing it again.
- **The combination is checked only when granting.** A withdrawal only
  narrows, and so does a workspace's opt-out; neither can create a
  combination.
- **The lock is proved by holding it.** A test that fires two grants at once
  passed with the lock removed (the two transactions did not overlap), so the
  test holds the lock in a transaction that has written CRM, shows the PM grant
  waiting, and shows it refused once that transaction commits. With the lock
  removed, that test fails.
- **The old `create` catch for a unique violation is gone.** Under the lock
  the existing row is counted before the insert, and no other writer exists.
