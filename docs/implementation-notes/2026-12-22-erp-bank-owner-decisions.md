# 2026-12-22 — ERP bank: statement files only, and who may approve a match (P20)

Two owner decisions of 2026-12-22, built into P20 after its review.

## Design

**Statement files only, for now.** `ERP_BANK_FEEDS_ACTIVE` is false. Before
this it was true with only the synthetic bank behind it, so an approver in
production could have connected it and imported invented transactions. The
feed code, its consent and its tables stay; the screens show no feed tab or
column unless the server says feeds are on or an account already has one.

**One person may prepare and approve, if an administrator allows it.** A
workspace starts at two people. `ErpBankApprovalSetting` holds one switch per
workspace, moved either way by a person holding `erp_accounting.accounting_approve`,
who names the version read. No row reads as "two people, version 0". It covers
approving a match and deciding to undo one, both under the same key.

When one person does both, the rows say so: `ErpBankMatch.decidedAlone`,
`unmatchedAlone` and the reversal journal's `approvedAlone`. The CHECKs that
held "the approver is not the preparer" now hold "alone exactly when they are
the same person", and a trigger refuses the mark while the setting is off. So
switching back never rewrites what was done, and an auditor can list it.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261223144000_erp_bank_approval_setting/` | table, the three marks, CHECKs, triggers, RLS |
| `src/app-layer/usecases/erp/bank-approval-setting.ts` | the only reader and writer |
| `src/app-layer/usecases/erp/bank-match-posting.ts`, `journals.ts` | apply it when approving and undoing |
| `admin/erp/bank-match-approval` (route), `BankMatchApprovalCard.tsx` | the setting on ERP's admin page |
| `src/lib/erp/bank-brake.ts` | feeds off |

## Decisions

- **Only the bank match's own reversal may be one person's journal.** The
  general ledger keeps its two people; the journal trigger checks that the
  journal reversed came from a bank match.
- **The setting is read under a shared lock inside the deciding transaction**,
  so an approval and a switch back to two people never both win.
- **Rejecting is still for somebody else's match.** A person who may do both
  takes their own back instead, so the record never shows a rejection of
  oneself.
- **It switches both ways**, unlike the ledger's correction rule, which the
  owner made one-way. They are separate settings.
