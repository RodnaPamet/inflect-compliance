# 2027-01-02 — ERP's part of a one-person export: HR, pay and sickness

Step 5 of the one-person export (F4).

## Design

ERP's records about a person mostly name the EMPLOYMENT, not the person: a
payslip, a shift, an absence, a register filing carry `employmentId`. So a
manifest column may say `{ via: 'ErpEmployment' }`: its rows are the person's
when they name one of the person's own employments. The reader reads those in a
second pass, through the ids of the employment rows the first pass found, and a
cut in the employments is a cut in what it reads through them.

ERP's exporter (`usecases/erp/person-export.ts`, entry point
`src/lib/modules/erp/person-export.ts`) reads the whole manifest and SEALS its
pay and sickness tables: each names the restricted key a reader needs
(`erp.payroll_view` for pay, the personal number, contracts and register
filings; `erp.medical_view` for absences, sick documents and certificates).
The reading is whole; the release step decides who sees which part, and shows
anybody else the count alone.

## Files

| File | Role |
| --- | --- |
| `src/lib/dsar-person-export/manifest-types.ts`, `collect.ts` | the `via` use, its second pass, and `sealedBy` |
| `src/lib/modules/erp/person-export-manifest.ts` | the sixteen tables read through an employment |
| `src/app-layer/usecases/erp/person-export.ts`, `src/lib/modules/erp/person-export.ts` | ERP's exporter and its entry point |
| `tests/guardrails/person-export-manifest.test.ts` | a `via` names a real column and a model of the same manifest |

## Decisions

- **One hop.** A row read through an employment is the person's; a row read
  through that row (a declaration's columns through its record) is not followed.
  The record itself is exported, which is what a person can be shown.
- **Sealed by table, not by field.** A payslip is pay as a whole; splitting it
  by field would show an amount's date and hide the amount, which says little
  and invites mistakes.
- **Trade records are the next step.** An individual customer or supplier is
  not named by a person id, so finding them is a question of its own.
