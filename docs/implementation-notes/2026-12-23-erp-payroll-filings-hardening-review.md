# 2026-12-23 — ERP payroll filings hardening review (Inflect Business P24.H)

**Commit:** see the pull request that adds this note.

## Design

P24.H checks P24.1 to P24.3 and then tries to disprove the release gate with
the challenge **"one rejection repeats accepted filings"**: a month comes back
with one person refused, that person alone is corrected and filed again, and
the first receipt is recorded once more after it.

A reviewer who wrote none of the code did this in the same session, so it is
not an outside review. Every person, employer, wage, account and protocol is
synthetic. No live service was contacted and no signing credential collected;
the switch that stops handing off stays off outside the tests.

```bash
npx jest -w 1 tests/integration/erp-declaration-review-{failures,payments,certificates,access,privacy}.test.ts
npx jest -w 1 tests/integration/erp-decl tests/integration/erp-benefits tests/integration/erp-salary-payments.test.ts \
  tests/unit/erp/declarations tests/unit/erp/hr/benefits-rules.test.ts
```

## Checks

| Check | Result |
| --- | --- |
| July reconciles: every person's record, declaration 6 and payroll's liabilities, to the cent | PASS |
| One person refused: they stay listed, and the next declaration holds only them | PASS |
| Accepted records and columns keep their first reference through three rounds | PASS |
| The same receipt and protocol again: nothing changes, and the number of payments stays | PASS |
| A refused filing creates, approves or releases no contribution or salary payment | PASS |
| A wrong personal number: deletion and new record, each refused in turn | PASS after fix 1 |
| A person missing from payroll is named, and the month is not whole | PASS |
| A cent moved between people and totals stops the filing | PASS |
| A result a day late reads UNKNOWN, takes the answer, and is not sent again | PASS |
| Leave changed while a certificate waits, and after it was filed | PASS |
| The day to file and the day to pay are kept apart | PASS after fix 11 |
| Two people at once at every step | PASS |
| ERP never granted, withdrawn, switched off and read-only; CRM, GRC and Audit off | PASS |
| Every handler against every role, a stale permission, another workspace, an API key, an agent and a job | PASS |
| Wages, names, numbers and health in no refusal, log, audit row, stream, notice, search, export or plain column | PASS after fix 4 |
| Erasure, tenant purge and both key rotations | PASS after fix 10 |
| Recovery: preparing, handing off and payments paused; protocols read, answers recorded, disputed months held | PASS |
| Every legacy workspace, page and handler as before | PASS |
| The rules below confirmed by an accountant (U10) | BLOCKED: needs a person |
| The control sheets compared with НАП's and НОИ's own programs | BLOCKED: needs their files |
| A filing accepted by НАП or НОИ | BLOCKED: off by design (U17) |
| Production proof | BLOCKED: ERP is unreleased there |

## Findings

Fixed:

1. **A half-taken correction of a wrong personal number dropped the wrong
   record.** It is asked for until its deletion is accepted.
2. **A month could be stuck** when one form was answered, the other never left,
   and payroll changed meanwhile. The unanswered form can be put aside.
3. **Stored content was never checked against its hash.** It is, before each
   approval, hand-off and answer.
4. **One person's raise could be read by treasury** when it was filed beside
   records sent again. The count is of people whose pay moved.
5. **The product's database role could rewrite encrypted text** through the
   key-rotation exemption. Only the owning role can.
6. **A person could hand off a certificate about themselves.**
7. **A hand-off read the attempt before asking for permission**, so a refusal
   told whether it existed.
8. **A deletion repeated a certificate changed after НОИ took it.** Its hash is
   checked first.
9. **The access sweeps of P22 and P23 missed the new handlers.** They list them.
10. **The tenant purge would have deleted what was filed.** The tables are kept.
11. **A contribution left unpaid took a later month's pay day.** It keeps its own.

Found while the screens were joined: a certificate missing only facts that are
stated while preparing it could not be prepared, and a file whose only
warnings were duplicates could not be acknowledged. Both work.

Found while every screen was opened in a browser: a certificate НОИ had already
given a number still read as late, a filing only prepared here read as handed
off, and four texts said the wrong thing (declaration 6 named the wrong portal
path, an approver was told the certificate had not loaded). All are corrected.

Known limits:

- The total of a payment batch, and the salary figure of the cash forecast,
  can be one person's pay when few are paid. P21 shows both to treasury.
- Somebody who reads the bank sees each salary as a line of the statement.
- While ERP is read-only, a kept protocol cannot be opened.
- A declaration 1 number typed on declaration 6 is accepted as given. The same
  number again with another date answers the first record and says nothing.
- A free-text reference could hold a personal number. The field asks for a
  document number and cannot know.
- A warning that appears after preparing is not shown again at approval.
- A column stated twice in one month blocks the plan, and only a change to the
  payroll that made it clears it.
- The kind of a paper is a plain column. Its dates, number and reason are
  encrypted.
- Handing off has no browser test, because its switch is off.

## For the accountant

The questions, with worked examples in Bulgarian, are in the project's P24
review pack. The ones that change a figure or a date:

- State insurance rounded once for each side, not per fund.
- Hours, base and income on declaration 1 for the employer's sick days, and the
  definition of net income.
- Code 5 or 6 for pay added to a month after its 25th.
- Whether a 10th or a 25th on a day off moves.
- The employer's sick days in the days certified to НОИ, and whether they are
  owed without six months of insurance, in care, quarantine or an accident.
- НОИ's insured-person codes for each kind of contract.
