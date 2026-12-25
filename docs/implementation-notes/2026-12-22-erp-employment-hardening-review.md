# 2026-12-22 — ERP employment records hardening review (Inflect Business P22.H)

**Commit:** see the pull request that adds this note.

## Design

P22.H checks P22.1 to P22.3 on their own and then tries to disprove the
release gate:

- a hire without its accepted protocol stays blocked;
- an approved correction keeps the rejected version;
- one leave request lowers the balance once and reaches payroll once;
- a termination starts no directory disable by itself.

The challenge is "a manager sees medical details": the reporting line changes
while leave is approved, and both managers look through every read, list,
count, search and export.

Six reviewers worked apart, each on its own database. Their suites are
`tests/integration/erp-hr-review-{access,module-gate,integrity,boundaries,privacy}.test.ts`
and `tests/unit/erp/hr/rules-properties.test.ts`; the sixth walked the pages in
a browser in both languages, on a desktop and on a phone. Every person,
employer, ЕГН and protocol is synthetic. No live service was contacted and no
signing credential collected.

Run them again with:

```bash
npx jest -w 1 tests/integration/erp-hr tests/unit/erp tests/rendered/erp-hr
```

## Checks

| Check | Result |
| --- | --- |
| No path to work at any stage before the accepted protocol and the employee's copy, by usecase, route or SQL | PASS |
| A refused record, its remediation and a later correction all stay as filed | PASS |
| A protocol that refused a record cannot accept the next | PASS after fix 4 |
| One leave request through retries, races, a change of mind and a reopened month: one entry in the balance, one line in payroll | PASS |
| A termination for a person with an Entra account: no journal row, no new leaver candidate, HR's own departure still makes one | PASS |
| Both managers around a handover read dates and nothing that differs by kind | PASS |
| Pay, ЕГН and medical facts in no error, log line, audit stream, task, search, CRM read, export or plain column | PASS after fixes 2 and 3 |
| A restricted employment in no list, count, filter, search or page cursor | PASS after fix 1 |
| Every handler against every role, another workspace, a stale permission and an API key | PASS |
| ERP never granted, withdrawn, switched off, unreleased, unpaid, read-only and by the seat | PASS |
| CRM, GRC and Audit off: contract to last day over HTTP | PASS |
| Backdated amendment, overlapping shifts, a night across a month end, weekends, holidays, both clock changes | PASS after fix 5 |
| Duplicate employments, terminations, records and commands, sent at once | PASS |
| Writers against each other: finish or refuse by name, no deadlock | PASS |
| Invalid, expired or wrong-service mandate; a missed first record needs an escalation | PASS |
| DSAR erasure restricts in every workspace and may be repeated | PASS |
| Tenant purge keeps the ten tables, readable | PASS |
| Key rotation moves the employment columns | PASS after fix 6 |
| Recovery: handoff and month approval paused, protocols and approved hours readable, the same rows afterwards; a month reopens only by a recorded act | PASS |
| Every legacy workspace, page and handler as before | PASS |
| A record filed at the real НАП portal | BLOCKED: submission is off (U17) |
| The deadlines and pay codes confirmed by an accountant | BLOCKED: needs a person |

## Findings

Fixed:

1. **A list cursor told a restricted employment existed**, and a page after
   one could lose a visible record. Cursors now name a place, not a record.
2. **Absence audit rows carried dates and the kind.** They now carry ids only.
3. **Reading restricted absence details left no trace.** It is audited, and so
   are reading pay and reading a statutory record.
4. **One protocol could refuse a record and accept the next.** Refused by name.
5. **Contract changes and starts could recount time already counted**, or put
   the start after leave already taken. Both are refused.
6. **Rotating the master key was refused by the write-once triggers** on these
   tables, because they admitted a move to the workspace key only.
7. **Discarding an amendment's event left the new terms in force
   unregistered.** Refused until the contract is corrected back.
8. **Correcting an accepted record left nothing owed.** The event now carries
   the day a correcting record is due, and the owed list shows it.
9. **A hire the register accepted who never came could not be closed.** They
   can now be terminated and ended.
10. **Leave was still earned after a fixed term ended.** It stops with it.
11. **Shifts stayed planned after the last day.** The termination voids them.
12. **A month could be approved on its own last day.** It waits for the next.
13. **An approver could approve lines they were not shown.** Refused.
14. **A restricted employment stayed linked to the person's account.** The
    link goes with the restriction.
15. Eleven screen faults: dialog answers out of view, words that did not say
    whose request a button decides, a table wider than 1280 px in Bulgarian.

Decided by the owner on 2026-12-22, and built where a change was asked for:

- **The steps of a hire or a leaver are seen by everybody who manages
  employment.** They were seen only by the person who opened them. The steps
  of a restricted employment stay with those who also hold the payroll view.
- **Nobody changes their own employment record.** They read it; a colleague
  changes their contract, pay, hours and absences, and records a filing.
- **A planned shift is confirmed as worked in one step**, at its planned times
  or corrected ones, and somebody else approves it.
- **HR without the medical key can still tell an absence is a sickness** by
  elimination, since every other kind is named. Kept as it is.
- **Work on a weekday public holiday counts as REGULAR and as HOLIDAY.** An
  accountant confirms what payroll does with both.
- **A leaver's balance may show below zero.** It is not cut to zero.

Outside this phase:

- About thirty writers waiting on one lock hold the connections the holder
  needs for its audit row; at that load some fail after five seconds. It is
  how audit rows are written everywhere.
- Write-once triggers elsewhere may refuse a master-key rotation the way
  these did (fix 6). Each needs the same look before a rotation.
