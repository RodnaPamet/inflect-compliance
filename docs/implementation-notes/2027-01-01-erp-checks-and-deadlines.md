# 2027-01-01 — VAT number checks, ECB rates and one list of deadlines in ERP (P30)

**Commit:** see the pull request that adds this note.

## Design

Three things a Bulgarian company needs around its VAT month: proof that a
foreign customer's VAT number was checked, the rate a foreign bill's VAT base
is converted at, and one place that says what is due when.

```
VIES ──(two VAT numbers)──► ErpVatNumberCheck ──read──► customer, invoice, bill
ECB  ──(the same file)────► ErpReferenceRate ──proposed──► a person ──► bill (rate, day, source)
law texts ──► duties/catalogue.ts ─┐
ERP's own registers ───────────────┼──► getErpDeadlines ──► /erp/deadlines ──► a task
what a person recorded ────────────┘        ErpDutyRecord
```

- **Both look-ups ship off** (`src/lib/erp/checks/lookup-brake.ts`), as source
  constants. Turning one on is the owner's decision (U33) and a one-line diff.
  Off, a check made on VIES's own page is written down by hand, and a rate is
  typed.
- **An answer that is not a plain yes or no is UNKNOWN.** VIES passes a question
  to the member state's register, which may be down. Only `valid: true` or
  `false` about the number that was asked, with a day, counts. An error code
  beside `valid: false` is an error.
- **A check is written before the question leaves** and settled once, so one
  that was lost is seen as lost. It blocks, holds and changes nothing.
- **An invoice's and a bill's check is not stored on them.** It is read from the
  checks at the document's own moment. Checks never change, so the answer is the
  same whenever it is read, and a later check shows beside it.
- **Rates belong to no workspace.** Everybody downloads the same file, so one
  reading serves all and the request says nothing about who asked. The first
  reading of a day's rate stands.
- **A proposal says what it is**: the day's own rate, the last before a day
  without any, the last before a working day the bank left out, or one that may
  have been overtaken since the file was read. The last is never offered for use.
- **The list of deadlines is worked out on every read.** A duty is done only on
  a recorded result: ERP's own register, or a number and a day a person wrote
  down. Where ERP keeps the state itself, a person's record is refused.

## Files

| File | Role |
| --- | --- |
| `src/lib/erp/checks/*` | The brakes, VIES's answers, the bank's file, the two requests |
| `src/lib/erp/duties/*` | The 32 duties with their law, and how a day moves |
| `src/app-layer/usecases/erp/{vat-checks,reference-rates,duties}.ts` | The one writer of each table |
| `prisma/schema/erp-checks.prisma` | The four tables |
| `prisma/migrations/20270411100000_…`, `20270411101000_…` | The task link value; the tables and the bill's rate source |
| `src/app/t/[tenantSlug]/(app)/erp/deadlines` | The page |
| `tests/integration/erp-{public-checks,deadlines}.test.ts` | The outage, the missing rate, the calendar, against a real database |

## Decisions

- **Which days move.** A tax term moves off a day off (ДОПК чл. 22 ал. 7).
  Nobody read whether the 25th, НОИ's 10th or the Commercial Register's seven
  days do, so those stay and the later day is shown as a possibility.
- **Unconfirmed is said per date**: the text was read only in part, the move was
  not read, or the year is later than the one the laws were read for. Above the
  list stands that no accountant has checked any of them.
- **НАП, НОИ, НСИ, the Employment Register and the Commercial Register only.**
  The central bank's reports, the labour inspectorate, municipal tax and what an
  owner files as a person are not in the list.
- **Payroll's, medical and restricted records keep their keys.** Without one, a
  person gets the same answer for every month, so no month says that somebody was
  ill, hurt or paid. A record and a task about sick papers or a work accident
  follow the medical key, and the audit row names neither.
- **Filing and paying are separate lines.** An accepted declaration says nothing
  about the payment due the same day.
- **The register answers only where it has a line.** A month it lists nothing for,
  such as one without EU supplies, is a person's to answer.
- **Taking back a wrong result keeps the event.** An accident or a change in the
  register happened, so its term is owed again.
- **A task's closing marks nothing.** Otherwise a reminder somebody ticked off
  would read as a filing НАП accepted.
- **Accounting may need another rate.** ЗДДС names the European Central Bank and
  the accountancy law names БНБ. The screen says to ask the accountant.
- **No live service was called** while this was built or tested. The answers'
  shapes follow the published descriptions. The first live question, after U33,
  is part of turning the look-up on.
