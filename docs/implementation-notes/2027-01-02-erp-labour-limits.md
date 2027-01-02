# 2027-01-02 — The Labour Code's limits on overtime and leave in ERP

**Commit:** see the pull request that adds this note.

## Design

ERP recorded overtime and leave and held neither to the law. It now does, and
the two halves work differently: overtime is judged when a month is approved,
leave is derived each time a balance is read.

```
approved shifts ─► overtimeStanding ─► findings ─► answered with a reason? ─► month approved
   case, order ──────┘ (чл. 144, 146, 147)            (second person)           │
                                                                                ▼
                 OVERTIME / OVERTIME_REST_DAY / OVERTIME_HOLIDAY ─► payroll-engine/3 ─► payslip
                                                                                │
                                     book and report of the year ◄──────────────┘

ledger + statements ─► leaveYears ─► each year's days, what lapses when ─► balance, leaver's pay
```

- **A finding never takes an hour away.** Overtime that was worked is recorded
  and paid (чл. 149, 262). What passes a limit, has no case of чл. 144 or was
  worked by somebody чл. 147 protects keeps the month from approval until
  somebody other than that person answers with a reason. The answer names a
  keyed hash of the findings, so a later change asks again.
- **A finding belongs to the day the limit was passed**, so a week over a
  month's end or a year is answered for once. The week and the pair of working
  days are read across the boundary. The limits are the person's: whoever left
  and came back goes on counting, and the finding stands with the employment
  they worked that day under.
- **A month's approval asks about every approved month of its year.** An hour
  changed in January can pass the year's limit in an approved March. That month
  is not opened: its overtime is answered for, and January waits until it is
  (`OVERTIME_OTHER_MONTH_NOT_ACKNOWLEDGED`). Recording another case in an
  approved month is refused when somebody would have to answer again.
- **`ErpLabourRecord`** holds everything a person states, in one encrypted
  column: written once, numbered per subject, the latest in force.
- **`payroll-engine/3` and `BG-2027-01-R2`.** The figures of 2027 are the same;
  what differs is the rate of each kind of day, and leave pay by the ordinance
  (НСОРЗ чл. 18 and 19). A review names a hash, so `BG-2027-01` was not edited:
  it stays readable and no month uses it. 2026 is untouched, its hashes and
  results pinned.
- **Leave by year.** The days that lapse first go first, which is the oldest
  year unless some were postponed; a day that is past its last day lapses; postponed days have a last day of their own. Nothing is written when
  a day lapses, so a statement recorded late corrects the balance by itself.

## Decisions

- **Enforced from January 2027.** Nobody was asked for a case or an order
  before, so an earlier month shows its findings and waits for nobody.
- **The protected group is not asked for.** The screen asks whether somebody is
  protected and agreed, never whether it is a pregnancy, a child or an illness.
  ERP knows age from the ЕГН, and uses it without showing it. A reader without
  the payroll key sees somebody under 18 as somebody it was stated of, and where
  nothing was stated the finding is not shown to them. So for overtime with no
  case on record only a reader of payroll answers, for anybody's: an answer
  never covers something its author was not shown.
- **Overtime on a public holiday is paid once**, doubled, and a holiday on a day
  of rest is a holiday. Holiday work inside regular hours stays what it was.
- **The yearly limit above 150 hours is a proposal a second person approves**
  with the collective agreement named. One that ended is a proposal of 150.
- **The book shows what was paid only when the payslip and the shifts agree.**
  A payslip has one line for each kind of day; it is shared by minutes. Where
  they differ by a minute the amount is left out and counted as missing, never
  estimated.
- **No form for the yearly report was found**, in the Code or the ordinance. The
  PDF is a list of totals a person copies, due 31 January, and the day is a
  duty on the deadlines page. Nothing is sent.

## Not covered

- A month of 2027 approved before this was deployed was paid with its overtime
  undivided, at the working day's rate.
- Whether an order was given 24 hours before the work is not judged.

The readings no accountant has confirmed are written where they are used, in
`labour-limits.ts`, `leave-years.ts` and `overtime-book.ts`.
