# 2026-12-23 — ERP payroll and benefit filings (Inflect Business P24)

**Commit:** see the pull request that adds P24.1 to P24.3.

## Design

Approved payroll becomes what an employer states to two authorities, and what
it then pays. Nothing is sent: a person signs and files in the authority's own
portal and records here what came back.

```
approved payslips (P23) ──> ErpDeclaration, one per book, kind and month
                             ├─ record  declaration 1, one per person   ┐ each with its own
                             ├─ column  declaration 6, one per payment  ┘ result and reference
                             └─ liability  what the month owes ──> ErpPaymentObligation (P21)
sick note / application ───> ErpSickDocument ──> ErpNoiCertificate (annex 9 or 10)

ErpDeclarationAttempt: READY > DISPATCHING > RECEIVED | UNKNOWN > ACCEPTED | PARTLY_ACCEPTED | REJECTED
```

**Two clocks.** CONTRIBUTIONS is declaration 1 with declaration 6 code 5, for
the month worked. TAX is declaration 6 code 8, for the month the tax was
withheld. Each is due on the 25th of the next month.

**Only what is not yet accepted is filed.** The planner compares payroll as it
stands with everything the authority accepted, record by record. An accepted
record keeps its first reference for good and is never filed again. A person
who was refused is filed again alone. More money is a new column with the
difference; less replaces the newest column in full, because declaration 6 has
no negative amounts.

**One cent stops it.** The law's rates applied to every record, the columns of
declaration 6 and payroll's own liabilities are three ways to the same figure.
Any difference is a blocker that names the liability.

**A number is not an acceptance.** A receipt says a file arrived. Acceptance
comes from the protocol, kept encrypted with its hash. An attempt with no
answer is UNKNOWN and is never repeated until a person records what the portal
shows.

**НОИ is its own channel.** One certificate per paper, prepared by one person,
approved by another, filed by the person a mandate names. Only that person
reads its content. A wrong key field is a deletion and then a new certificate;
anything else is a full correction. Papers ERP cannot certify are refused by
name.

**Filing and paying are apart.** No outcome of a filing creates, approves or
releases a payment, and no payment settles a filing. A person proposes what an
approved declaration owes, and P21's two people take it from there. While a
month is in doubt (`ErpDeclarationDispute`), nothing is filed for it and none
of its payments is released.

**Salaries reach the payment batch.** Each payable salary instruction of P23
becomes one payment obligation with the instruction's own key, so asking twice
registers once. An instruction that has an obligation cannot be withdrawn.

## Files

| Path | Role |
| --- | --- |
| `src/lib/erp/declarations/` | pure: records, plan, checks, deadlines, control sheets, adapters, brakes |
| `src/lib/erp/benefits/` | pure: certificates, working days by month, deadlines, refusals by name |
| `prisma/schema/erp-declarations.prisma` | the thirteen tables |
| `prisma/migrations/20261226100000…120000` | declarations and attempts, НОИ, payments |
| `src/app-layer/usecases/erp/hr/declarations/` | НАП's declarations, and the attempts both authorities share |
| `src/app-layer/usecases/erp/hr/benefits/` | the register of papers, mandates, certificates |
| `src/app-layer/usecases/erp/hr/payroll/{instruction-payments,standing-instructions}.ts` | the bridge from salary instructions to payments |
| `src/app/t/[tenantSlug]/(app)/erp/hr/{declarations,benefits}/` | the screens |

## Decisions

- **No file is exported.** НАП's layout for declaration 1 and НОИ's schema could
  not be opened from here, and a file written from memory would be refused at
  best. A control sheet lists what a person enters. An exporter is a later
  change, on the official documents, pinned by hash as SAF-T's schema is.
- **One attempt table for both authorities**, because following an attempt is the
  same. The adapters, services and evidence stay apart.
- **What is shown to payments.** An amount that covers fewer than three people is
  one person's pay. It is registered as payroll, hidden from anybody without
  that access.
- **Two people always.** Filings touch pay and health, so the setting that lets one
  person prepare and approve a VAT return does not reach here.
- **Dates are nominal.** No rule was found that moves a 25th or a 10th off a day
  off. The screens also name the last working day before it.
- **Health papers live with the employment records** (50 years, U21). НОИ asks for
  five. Keeping them less is a decision for the owner.
