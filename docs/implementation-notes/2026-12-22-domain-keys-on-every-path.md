# 2026-12-22 — A domain's key is asked on every path to the domain

**Commit:** `fix(security): every path to a domain asks the domain's own permission key`

## Design

A request context carries two answers to "may this person". `ctx.permissions`
(`canRead`, `canWrite`, …) is computed from a role, and for a member with a
custom role that is the role the custom role is based on. `ctx.appPermissions`
is the permission set itself, with the custom role's choices in it. A usecase
that asks only the first answers a role whose grid has the domain switched off.

Each usecase of a domain that has keys now asks that domain's assert:

```
read    assertCanRead<Domain>     coarse read tier  AND  <domain>.view
write   assertCan<Verb><Domain>   coarse write tier AND  <domain>.create / edit
delete, restore, purge            canAdmin          AND  <domain>.edit
```

The key is asked beside the coarse tier, never instead of it, so nobody gains
anything. Every built-in role that reads holds every `view` key and every
built-in role that writes holds the create and edit keys asked here, so no
built-in role loses anything either;
`tests/integration/custom-role-domain-key-off.test.ts` checks that against
`getPermissionsForRole`.

What a person sees follows the same answer: a server page renders
`<ForbiddenPage />`, a cached page's `authorize` makes the same assert, a delete,
restore or purge route takes both keys (so the refusal is recorded), and its
button is offered only where the server accepts it.

## Files

| File | Role |
|---|---|
| `src/app-layer/policies/audit.policies.ts`, `report.policies.ts` | new: the audits and reports asserts |
| `src/app-layer/policies/{asset,audit-readiness,finding,framework,test,vendor}.policies.ts` | the missing asserts, or the missing half of one |
| usecases of assets, audits, controls, findings, frameworks, policies, risks, tasks, tests, vendors, reports, SoA | ask the domain's assert |
| `src/lib/dto/soa.ts`, `soa/SoAClient.tsx`, `reports/soa/export.csv/route.ts` | an evidence or task count the reader may not see is `null` |
| delete, restore, purge and exception routes, `src/lib/security/route-permissions.ts` | the domain's key beside `admin.manage` |
| `tests/guards/keyed-domain-usecases-ask-their-domain-key.test.ts` | every exported usecase of a keyed domain reaches the domain's assert |

## Decisions

- **Refuse the register, omit the neighbour.** The same rule as the
  traceability reads (2026-11-12, #5376 part C): the domain a read is about is
  asserted, and another domain's rows inside it (a risk's or an asset's controls,
  an audit's findings) are left out for somebody without that domain's view key.
  A reference by name beside a record, such as a finding's control, is unchanged.
- **Counts on composed dashboards stay.** The executive dashboard, the trend and
  posture figures and the KPI counts answer every reader, following the owner's
  decision for the coverage page (#5442): a count is an aggregate, a name list is
  a read of the register.
- **A report that names rows says what it left out.** The readiness report and an
  audit cycle's readiness gaps name controls and tasks from inside a frameworks or
  an audits read, so each list follows its own register's view key. The score and
  the counts are the same for every reader, a CSV says how many lines it did not
  list, and the readiness snapshot records every gap whoever opened the page. The
  business continuity picker offers assets, vendors and risks by the same keys,
  and the calendar shows findings on `findings.view` and access reviews on
  `access_reviews.view`.
- **A framework page still names the controls mapped to each requirement.** That
  read asks `frameworks.view` alone. Leaving the names out would show the
  requirement as unmapped, which is a statement about coverage, so it needs its
  own wording first.
- **`null` for a withheld count, never zero.** The Statement of Applicability
  shows evidence and open tasks per control. A zero there is a statement about the
  control.
- **Audits writes ask `audits.view`, framework progress `frameworks.view`.** The
  key named for the verb (`audits.manage`, `frameworks.install`) is not held by the
  built-in Editor, who does this work today. The view key is the one a custom role
  switches off to close the domain.
- **An API key needs the record's own write scope to delete it.** `admin:write`
  alone reached the delete, restore and purge routes; the record's scope is now
  asked beside it, as for a person.
- **Domains without a view key are unchanged**: business continuity, processes and
  AI systems, by owner decision.
- **Evidence is under the same guard, with one rule more.** Its records are also
  read from other records' files, so a read elsewhere that is named for evidence
  must refuse on the evidence key or leave the evidence out by it. What each
  evidence key means is in `2026-12-22-evidence-access-one-rule-per-file.md`.
- **A text written from a register shows the register.** A questionnaire draft
  and a risk suggestion are written from controls, policies, evidence titles and
  assets, so a register the person asking may not view is left out of what the
  model is given.
- **The guard reads the assert's code, not its name.** An assert counts when it
  reads `appPermissions.<domain>`, so a renamed or new assert needs no list; a
  function that asks no key is listed with where the decision is made instead.
