# 2026-12-22 — ERP payroll (Inflect Business P23)

**Commit:** see the pull request that adds P23.1 to P23.3.

## Design

Payroll turns an approved month of time into pay, payslips, what is owed to
the state, and one journal. A run freezes everything it reads, works each
person out from that alone, and is approved by somebody else.

```
approved time (P22) + contracts + pay terms + components + employer values + rule set
        │  frozen per person when the run is prepared
        ▼
   ErpPayRun ── PREPARED ─ SUBMITTED ─ APPROVED ─ posted (or DISCARDED)
        ├─ ErpPayslip             one per person: input, every line, totals; or why they were left out
        ├─ ErpPayrollObligation   per liability, with its due day      ┐ written by
        └─ ErpSalaryInstruction   net pay still owed, and the account  ┘ the approval
```

**Rules are dated and reviewed.** A rule set is code (`rulesets.ts`), chosen by
the month the work was done in: `BG-2026-01` for January to July 2026,
`BG-2026-08` from August. A month outside both has no payroll. A run needs a
person's approving review of the exact hash of its rule set, and an approved
set of the employer's own values (accident rate, floors, supplements).

**The engine is pure.** Integer cents, each line rounded once, half up; the
state insurance funds are rounded once together for each side (below). Every
line keeps what it was worked out from, so a payslip can be followed by hand.
What it cannot work out safely is left out by name (`PayrollIsolation`), never
guessed; the approver confirms the names, and a correction pays them later.

**A correction is a second run.** It works everybody out again from what is
approved now and keeps only the differences from everything approved for the
month before. The original stays as it was. Its journal is its own, and the
instructions ask for what the month still owes a person, never for the month
again. That is what answers "correction duplicates salary".

**Who reads what.** Preparing takes `erp_hr.payroll_prepare`, approving
`erp_hr.payroll_approve`, and both take `erp.payroll_view`, which only a person
is given and no role carries. A bank account needs `erp.bank_view` as well, the
start of a sickness `erp.medical_view`. An employee reads their own approved
payslips. Accounting reads totals per liability, withheld when a run paid fewer
than three people.

**Nothing leaves.** No bank payment, no declaration, no message. P21 reads the
instructions (`erp-salary-instructions/1`); the figures of declarations 1 and 6
are a source for a person.

## Files

| Path | Role |
| --- | --- |
| `src/lib/erp/payroll/` | pure: rule sets, engine, sickness episodes, correction, reconciliation, posting plan, deadlines, brakes |
| `prisma/schema/erp-payroll.prisma` | the nine tables |
| `prisma/migrations/20261224140000_erp_payroll` | tables, triggers, row policies |
| `src/app-layer/usecases/erp/hr/payroll/` | the usecases; `gate.ts` is who may, `inputs.ts` what is frozen, `run-decisions.ts` the approval |
| `src/app-layer/usecases/erp/journals.ts` | a payroll journal's total stays out of the audit trail, and it is never reversed by hand |
| `src/app/api/t/[tenantSlug]/erp/hr/payroll/` | the routes |
| `src/app/t/[tenantSlug]/(app)/erp/hr/payroll/` | runs and set-up, one run, a person's own payslips |

## Decisions

Of the owner, on 2026-12-22:

- **Somebody who cannot be calculated safely does not stop the run.** The rest
  are paid; the approver confirms the names left out.
- **A run of one or two people is posted, with a warning.** Anybody who reads
  the books can work the pay out from the total, so the approver confirms it.
- **An approver may be on the payroll they approve.** It is shown before and
  after. Two people are still needed and nobody changes their own pay.
- **Work on a weekday public holiday** counts as REGULAR and as HOLIDAY. The
  engine pays the day and the supplement.

Of the build:

- **Approval reads everything again**, compares every hash, and refuses with
  codes only (`ERP_PAYROLL_SOURCE_CHANGED`). Inputs are never edited: a wrong
  source is fixed and the run prepared again.
- **Changing where a salary goes takes two people.** Whoever prepared or
  submitted a run withdraws none of its instructions, and whoever withdrew one
  does not write its replacement. An account changed since the approval says so.
- **Nobody is paid from a list that asks for too much.** Once a month asks for
  more than it owes somebody, none of their instructions is payable until one
  is withdrawn, the original run's included.
- **Hashes over pay are keyed**: a plain hash of a wage can be guessed.
- **A run keeps its posting map** from the day it is prepared. Another map in
  use refuses the approval; one chosen after it moves nothing.
- **Verification names the engine.** A run of an older engine reads "worked out
  by another version", not "different".
- **Occupational categories I and II have no contribution schedule.** No
  approved source for the whole split was found, so those people are left out.
- **Kept fifty years** (U21), purge and erasure included; an erasure restricts.

## Rates used, for the accountant to confirm

| | Jan to Jul 2026 | From Aug 2026 |
| --- | --- | --- |
| Minimum wage | 620.20 | 620.20 |
| Maximum insurance base | 2,111.64 | 2,300.00 |
| Self-insured minimum | 550.66 | 620.20 |

Income tax 10%. Health 8% (4.8 + 3.2). Third category, born from 1960:
pensions 14.8 (8.22 + 6.58), sickness and maternity 3.5 (2.1 + 1.4),
unemployment 1 (0.6 + 0.4), universal pension fund 5 (2.8 + 2.2); born before
1960: pensions 19.8 (11.02 + 8.78) and no universal pension fund. Work accident
0.4 to 1.1%, employer only. Pensions, sickness and unemployment are one
contribution for each side (10.92% and 8.38%, or 13.72% and 10.58% born before
1960): rounded once, then divided among the three by largest remainder. Sources stand beside each value in `rulesets.ts`.
Nobody qualified has reviewed them (U10).
