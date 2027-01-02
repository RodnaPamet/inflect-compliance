# 2027-01-02 — Closing a Bulgarian company's tax year (Inflect Business P35)

**Commit:** the pull request "ERP: close the Bulgarian tax year (P35)"

## Design

P18 froze the year and P19 worked out the tax. What a company still did outside
Inflect sits between and after them: the yearly count, the activity report to
the statistics institute (НСИ), the return in НАП's own file, the owner's
decision on the result, and the published statements. P35 adds the records of
those five steps and one page that shows them in order, `/erp/year-end`.

```
frozen close (P18) ─ approved statements ─ worksheet in thousands ─ НСИ number ─┐
        └──────────── computation (P19) ─ form 1010 file ─ needs the number ◄───┘
```

- **The number gates the return.** ПМС 355/2026 puts the activity report before
  the return, and form 1010 asks for its number. `activity-standing.ts` is the
  one reader of "is there a number that still stands", and a CIT packet with none
  carries the blocker `CIT_ACTIVITY_REPORT_NOT_FILED`, so it cannot be submitted,
  approved or handed off. A year stated to have had no activity owes no report.
- **A worksheet is frozen and bound** to the statements' content hash and to its
  form. Taking the statements back invalidates an unfiled worksheet in the same
  transaction. A filed one is never altered: it is marked to be corrected, and
  the return waits for the correction or for a recorded reason why none follows.
- **The return's file** is written from a layout generated out of НАП's own
  published schema (`scripts/erp-cit-schema.ts`, pinned by SHA-256). A year whose
  schema is not out is written in the last one, as a rehearsal: it says so in the
  file and in its name, and the packet refuses a handoff.
- **What the file needs about people** is an encrypted revision
  (`ErpCitProfile`). A personal number is shown by its last four digits, and goes
  in no figure, finding or audit row.

## Files

| Path | Role |
| --- | --- |
| `prisma/schema/erp-year-end.prisma`, migration `20270415200000_erp_bulgarian_year_end` | The year-end records, their triggers and row policies |
| `src/lib/erp/activity-report/` | The report's rows by code, the worksheet, its CSV |
| `src/lib/erp/year-end/` | The count, the owner's decision, the page's helpers |
| `src/lib/erp/cit/{expense-tax,profile}.ts`, `cit/xml/` | Taxes on expenses, the company's details, the file |
| `src/lib/erp/assets/tax-ruleset.ts` | The 1,000 euro threshold, the AI equipment rate, electric cars |
| `src/app-layer/usecases/erp/year-end/` | The writes and the page's one read |
| `src/app/t/[tenantSlug]/(app)/erp/year-end/` | The page |

## Decisions

- **The activity report is recorded, not sent.** ИСБС takes figures typed by a
  person with their own account. The worksheet gives each figure by the survey's
  code; Inflect asks for no credentials.
- **What the accounts do not say is asked, never guessed.** Land apart from
  buildings, or where a sale went, has to add up to its parent before the
  worksheet can be submitted.
- **A number can be recorded without a worksheet**, because in the first year most
  accountants file from their own program. Such a record says so.
- **Parts VI, VII, IX and X of form 1010 stay by hand on the portal.** The packet
  lists them as left out.
- **The correcting return blocks on the report too.** When the year changed after
  both were filed, the report is corrected first. After 30 September it cannot
  be, and that is a recorded reason.
- **Statements: one channel, two routes.** From 2026 they go in through one entry
  point, made by НСИ from the report or attached as files. The route is chosen
  per package, and the first needs a filed report.
- **The owner's decision posts nothing.** The dividend's tax and its declaration
  are another form, and the note on the page says so.
- **Rules are NOT_REVIEWED**, the form is not published, and the handoff stays
  refused (`ERP_FILING_DISPATCH_ACTIVE`, the form check). No constant was turned.

## Assumptions an accountant has to confirm

- In НСИ's form, codes 10510/10520, 11110, 11210/11220 and 16110 to 16330 are
  read as "of which".
- Row 26 of form 1010 is read as the year's own advances.
- The yearly count covers seven areas, and a company with net sales up to 130,000
  euro owes none.
- Tax on expenses: no adjustment of the result beside it.

## Rollback

Redeploy the previous image. The migration only adds tables, nullable columns and
triggers, so an earlier build runs over it. Filed numbers stay stored.
