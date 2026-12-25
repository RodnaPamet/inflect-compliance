# 2026-12-22 — ERP employment records (Inflect Business P22)

**Commit:** see the pull requests that add P22.1 to P22.3.

## Design

ERP keeps what an employer must hold about the people it employs: the
employment and its contract versions, the records filed with the employment
register (ЕТЗ), and the time each person worked or was away. A person is the
HR directory's `Employee`, which ERP reads and never writes.

```
Employee (HRIS, read only)
   └─ ErpEmployment ── one per person and employer at a time
        ├─ ErpEmploymentContractVersion   written once; AMENDMENT or CORRECTION adds one
        ├─ ErpEmploymentEvent             HIRE, AMENDMENT, TERMINATION, each with its deadline
        │    └─ ErpEmploymentSubmission   one attempt at a record, kept as filed
        ├─ ErpShift, ErpAbsence           hours, leave, sickness
        └─ ErpLeaveEntry                  the leave ledger, insert only
ErpEmployeeStatutoryRecord                name and ЕГН, one per person
ErpTimeMonthApproval ─ ErpTimeMonthLine   what payroll reads, frozen per revision
```

**Who reads what.** `erp_hr.view`, `manage` and `approve` open the records.
Pay, the ЕГН, a register record's contents and a restricted employment need
`erp.payroll_view`; the kind and document of a sickness need
`erp.medical_view`. Both are held per person, never by a role. A manager
without an HR key sees the dates their own reports are away, taken from the
reporting line as it stands at that moment, and never why.

**The register.** Nothing is sent. A person files at the portal under a live
НАП authority and records what came back. An employment starts only when its
hire has an accepted protocol and the employee has their copy; a trigger holds
the same line. A refused record stays as filed and a remediation is a new
attempt. Correcting a contract the register already accepted leaves the event
registered and gives it `correctBy`, the day a correcting record is owed.

**The month.** Approval freezes pay-code lines under a content hash the
approver has just read. Reopening records a cause, and the next approval pays
the difference as an adjustment of the revision before it.

**Leaving.** A termination opens register and access-review steps as shared
tasks. It writes no `Employee`, no account and no directory journal, so the
leaver pass finds nothing new in it.

## Files

| Path | Role |
| --- | --- |
| `prisma/schema/erp-hr.prisma` | the ten tables |
| `prisma/migrations/20261223181000_*`, `20261223181100_*` | enum values (own deploy, first), then tables, triggers and policies |
| `prisma/migrations/20261223181200_task_audience` | the audience column and its row policy |
| `src/lib/modules/task-audiences.ts` | who belongs to which audience |
| `src/lib/erp/hr/` | pure rules: deadlines, contract order, leave, shifts, the month |
| `src/app-layer/usecases/erp/hr/` | the usecases; `policy.ts` is their gate |
| `src/lib/modules/erp/erasure.ts` | the seam a DSAR erasure uses to restrict |
| `src/app/api/t/[tenantSlug]/erp/hr/` | the routes |
| `src/app/t/[tenantSlug]/(app)/erp/hr/` | the four pages |
| `src/lib/erp/hr/brakes.ts` | stops handoff to the portal, and month approval |

## Decisions

- **Restrict, not erase.** Employment records are kept for fifty years, so a
  DSAR erasure stamps them restricted and drops the account link. A trigger
  refuses lifting it. An employment never linked to an account is not found by
  the erasure; the runbook has HR restrict it first.
- **Steps are shown to everybody who manages employment** (owner decision).
  Anybody holding ERP reads ERP's tasks, so a step carries an audience
  (`Task.visibleToAudience`), and a row policy hides it from everybody else.
  Its title still names an employment number only.
- **Nobody changes their own record** (owner decision). "Own" is the linked
  account, or the directory person with the caller's work address, so leaving
  the account unlinked is no way round it.
- **Confirming a plan records a worked shift beside it.** The plan is never
  turned into hours, so what was planned stays readable, and one plan is
  confirmed once.
- **An amendment is withdrawn only once the contract says again what it said
  before.** Otherwise terms the register never saw would stay in force with
  nothing left asking for their record.
- **The rules name no clock for correcting an accepted record.** The shortest
  one, the three days a refusal has, is used until HR says otherwise.
- **Months are approved after their last day**, because that day may still be
  worked.
- **Whoever approves a month sees all of it.** Where it holds a restricted
  employment, only a holder of the payroll view approves.
- **Contracts signed before 1 June 2025 are refused**, as are profiles other
  than a private-sector labour contract. Both stay in the existing process.
- **The new enum values deploy first.** A running container meeting a value
  its client does not know fails the whole read.
