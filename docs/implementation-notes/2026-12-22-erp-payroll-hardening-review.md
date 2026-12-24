# 2026-12-22 — ERP payroll hardening review (Inflect Business P23.H)

**Commit:** see the pull request that adds this note.

## Design

P23.H checks P23.1 to P23.3 on their own and then tries to disprove the
release gate:

- cases worked by hand on paper agree to the cent;
- gross less contributions, tax and other deductions is net, and the
  employer's cost is net and every liability;
- the challenge "correction duplicates salary": July is paid, then leave and a
  bonus arrive late, and the correction asks for the difference only.

The suites are `tests/integration/erp-payroll-review{,-access,-privacy}.test.ts`,
beside the phase's own. Two reviewers who wrote none of the code then read it
for ways round it. They, and everything else here, worked in the same session,
so none of this is an outside review. Every person, employer, wage and account
is synthetic. No live service was contacted and no credential collected.

```bash
npx jest -w 1 tests/integration/erp-payroll tests/unit/erp/payroll tests/rendered/erp-payroll
```

## Checks

| Check | Result |
| --- | --- |
| Paper cases for July and August 2026 to the cent, by person, fund and journal line | PASS |
| The same inputs twice, thrown away and prepared again, give the same figures and hashes | PASS |
| Late leave and a late bonus: a correction for two people, its own journal, one asked back and one paid the difference | PASS |
| A run once posted cannot be edited, reversed by hand or posted again | PASS |
| One command repeated and raced makes one run; approval and posting too | PASS |
| Another rule set, a changed contract, component, account map or approved month after preparing stops the approval | PASS |
| ERP never granted, withdrawn, switched off, unreleased, unpaid, read-only and by the seat; CRM, GRC and Audit off | PASS |
| Every handler against every role, a stale permission, another workspace, an API key, an agent and a job | PASS |
| An employee reads their own approved payslips and nobody else's; nobody changes their own pay | PASS |
| Wages, accounts and names in no error, log line, audit row, stream, notice, search, export, agent tool or plain column | PASS |
| The two people who change where a salary goes | PASS after fix 1 |
| DSAR erasure restricts and the next month is still paid; tenant purge keeps the tables; both key rotations move them | PASS |
| Recovery: preparing, paying out and declarations paused; approved payslips read and verified | PASS |
| Every legacy workspace, page and handler as before | PASS |
| 500 people: prepare 0.8 s, approve 0.6 s, post 0.1 s | PASS |
| The rates, floors, ceilings and treatments below confirmed by an accountant (U10) | BLOCKED: needs a person |
| A month run beside an outside payroll and compared | BLOCKED: needs that payroll |
| Declarations 1 and 6 accepted by НАП; a salary paid by a bank | BLOCKED: off by design |
| Production proof | BLOCKED: ERP is unreleased there |

## Findings

Fixed, from the two reviews:

1. **One person could change where a colleague's salary goes.** Withdrawing and
   replacing an instruction now takes two people, neither the preparer.
2. **Repeated corrections could overpay.** Instructions ask for what the month
   still owes. Where it already asks for too much, nothing is payable until one
   is withdrawn, also on the original run.
3. **Pay could not be corrected to zero**, so a person who never worked the
   month kept it. Zero is a result in a correction.
4. **Approval compared the run with itself.** It reads every source again.
5. **A wage reached the audit trail** as the total of a one-person journal.
   Payroll journals carry no total there.
6. **A payroll journal could be reversed by hand**, leaving payslips and books
   apart. Only a correction changes it.
7. **Sick pay in a second month used that month's average.** It uses the month
   the sickness began in.
8. **Two employments of one person with one employer** each took the whole
   ceiling. Both are left out until somebody says what is insured elsewhere.
9. **Scheduled days nobody explained lowered pay silently.** The person is left
   out by name.
10. **A payslip showed when a sickness began** to staff without the medical
    key. The line and its amount stay; the dates and the record do not.
11. **An approver could approve pay they had entered.** The run records and
    shows it.
12. **A map changed after approval moved the posting.** The run keeps its own.
13. **The product's database role could rewrite encrypted columns** through the
    key-rotation exemption. It cannot update them; rotation uses the owning role.
14. **A later engine would have read old runs as different.** It names the
    version.
15. **A repeated decision after a lost reply was refused as stale.** It answers
    the first result to the same person.

Known limits:

- Work on a rest day can hide one missing scheduled day.
- One employer is one set of books; two books of one employer are not joined.
- Somebody with approved time and no contract in force is left out.
- Whoever withdrew an instruction may approve a correction another person
  prepared, and that approval writes the new instruction. Two people acted.
- If an account of the kept map is closed after approval, the ledger refuses
  the posting until it is opened again.
- The books show payroll totals per account to everybody who reads them. The
  owner accepted this for small companies.

## For the accountant

- Every rate above; the pension fund split came from a secondary source.
- State insurance (pensions, sickness and maternity, unemployment) is rounded
  once for each side at the combined rate, because Ordinance H-13 paragraph 2
  names it as one contribution and the declaration states one rate. The cents
  are then divided by largest remainder. Rounding each fund by itself, as this
  phase first did, differs by a cent on many payslips.
- The employer's sick days are paid to everybody. Nothing records six months
  of insured service, an earlier note that this one continues, or maternity;
  the payslip carries a notice that the right was not checked.
- Overtime and holiday supplements are worked out on the salary alone, without
  permanent allowances; a weekday holiday pays the day and the supplement.
- The monthly ceiling is not shared with the health base of sickness or unpaid
  leave, and that base is not capped. The floor counts the employer's sick days.
- Leave pay does not follow a later raise (Labour Code art. 177), carries last
  month's rounded daily figure (up to about 11 cents over 20 days), and its
  floor at the minimum wage. The sickness average leaves bonuses out.
- Contributions on a correction fall due by the month it is accrued in, all on
  the nominal 25th. The declarations' figures of a correction are differences.
- Expired leave at the end of a contract; collecting health contributions for a
  whole month of unpaid leave; the first two sick days as insurable.
