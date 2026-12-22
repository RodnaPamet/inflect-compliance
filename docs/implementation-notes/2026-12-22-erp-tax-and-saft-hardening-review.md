# 2026-12-22: Tax and SAF-T filings hardening review (Inflect Business P19.H)

**Commit:** see the pull request that adds this note.

## Design

P19.H checks P19.1 to P19.3 on their own, and then tries to disprove the release
gate: an applicable export needs a resolved check, reconciled totals and a
refusal of every invalid file, and a receipt never proves acceptance. The
challenge is "a local workaround looks certified": the pinned schema and one
invalid file of each class, a good upload that НАП then rejects, and a company
that does not owe the filing.

It ran in two rounds. An independent reading of the finished code came first.
Then a new set of suites ran both filings through the real usecases, route
handlers and database triggers, with row-level security live. A walk through the
screens followed the first round, in English and Bulgarian, on a desktop and a
360 px phone.

The company holds ERP alone, in an organization with the EXPLICIT module policy.
Other workspaces hold CRM only, Audit only, GRC only, ERP without a release, and
ERP in another organization. Every company, number, receipt and notice is
synthetic. No live service is called and no signing credential is asked for. Two
people at once are forced by holding the book's lock in a raw transaction until
both callers wait. The filing switches, which are off in the product, are
replaced in the tests only, so the steps after them can be checked.

## Checks

Commands, against a migrated test database:

```bash
npx jest tests/integration/erp-filing-review.test.ts
npx jest tests/integration/erp-filing-review-saft.test.ts
npx jest tests/integration/erp-filing-review-cit.test.ts
npx jest tests/integration/erp-filing-review-access.test.ts
npx jest tests/integration/erp-filing-review-races.test.ts
npx jest tests/integration/erp-filing-review-database.test.ts
npx jest tests/unit/erp/filing-bodies-take-no-secret.test.ts
```

| Check | Result |
| --- | --- |
| The published schema is the official download, byte for byte, in the file, the module and every verdict; one changed byte judges nothing and lets nothing through to approval (`…-saft`) | PASS |
| A valid file passes, and one invalid file of each class is refused for its own reason: structure, code list, reference, total, period, missing section, another schema | PASS after fix 3 |
| A schema is chosen by the day of filing, and no file is written under one that was not in force | PASS |
| The file equals the ledger, the VAT return and the asset register, each read by separate SQL | PASS |
| The same file, hash for hash, after later postings | PASS |
| Corporate tax worked by hand (€34,500.05 profit, €3,450.01 tax, €250.01 overpaid) is the figure in the estimate, the frozen year and the packet (`…-cit`) | PASS |
| A company outside the filing has nothing prepared, sent or overdue (`erp-filing-review`) | PASS |
| A refused signature leaves the filing owed and nothing sent | PASS |
| A broken connection, or an answer that comes too late: one sending, the result unknown, and nothing sent again until a person records what НАП shows | PASS |
| Every unknown result has one named owner, also after that person leaves, and another can take it over | PASS |
| Received, rejected, corrected, accepted: a receipt never reads as acceptance, and both versions stay as filed | PASS |
| One incoming number belongs to one filing, across VAT, corporate tax and SAF-T | PASS after fixes 1 and 2 |
| The annual return, VAT and SAF-T each have their own authority and channel; evidence for one opens no other | PASS |
| No request takes a key, PIN, certificate or password | PASS |
| With sending paused, files, hashes and receipts stay readable | PASS |
| Every filing route, read from disk, by role; External auditor and Client reach none (`…-access`) | PASS |
| An API key with full access reads and does nothing else; a narrower one reaches nothing | PASS |
| No ERP, or ERP switched off later: no route, file, page, job, search result or row; all back when it is on again | PASS |
| ERP alone, from the first packet to the decision, by the routes only | PASS after fix 4 |
| A right or a membership lost between submission and approval is gone at approval | PASS |
| Another workspace's ids in every parameter: not found | PASS |
| Two people at once for each act (`…-races`) | PASS |
| Raw SQL as `app_user` and as the owning role: no frozen content, hash, approver, order or history rewritten, and nothing deleted (`…-database`) | PASS |
| Every other `erp-` and `module-` integration suite | PASS |
| The screens on a desktop and a phone, in both languages | PASS after the fixes of the first round |
| НАП's own published sample files as valid files | BLOCKED: they predate format 1.0.3 and are not valid under it |
| НАП's own SAF-T checking program (U11) | BLOCKED: not available here, so every SAF-T handoff is refused |
| A real channel for any of the filings (U17) | BLOCKED: off by design |
| The 2026 annual return form | BLOCKED: not published |
| An accountant's review of the tax and SAF-T rules | BLOCKED: nobody has done it |
| Production proof | BLOCKED: nothing is deployed or activated |

## Findings

The second round found four defects. All are fixed, and the tests that proved
them now pass.

1. **A filing recorded by hand could take a number an attempt already had.** The
   register checked neither attempts nor VAT packages. It now does, under the
   same lock.
2. **A VAT return could take the number of a filing recorded by hand.** The same
   gap from the other side.
3. **A file naming another format version passed with a warning.** A version
   other than 1.0.3 is now an error (`HEADER_FILE_VERSION`), so the file is
   refused.
4. **A company of the first SAF-T group could not state its sales.** The limit
   on a stated amount was below the group's own threshold.

The first round fixed 18. The ones that could have changed a figure or let a
step through:

5. **A position decided later did not reopen a filing marked as not owed.**
6. **A signing refusal could be recorded after a signed file had left**, with no
   evidence, which would have allowed a second sending.
7. **The basis of a correction was worked out once.** It is worked out again at
   approval, attempt and handoff.
8. **An older approval of the rules counted after a later review refused them.**
9. **A person who ran a build step could approve the packet.**
10. **Foreign currency documents were written without the ledger's euro
    amounts**, and self-assessment protocols without their own number and date.
11. **Tax rows were classified from today's chart**, not from the frozen year.
12. **A stated zero was read as no answer.**

## Residual risks

- A pass of our own checker is not НАП's acceptance, and the screens say so.
- The asset register charges tax depreciation in the month of a disposal. The
  return warns and keeps the figure. It also refuses a car rate above 25%,
  though an electric car may take 50% from 2026. The accountant is asked both.
- Rows 1300, 2200 to 2500 and 2610 to 2650, the taxes on expenses and annexes
  1011 to 1013 are not built. A company that needs them must complete them by
  hand.
- A VAT-registered company's foreign bill needs its VAT decision by a second
  person before a SAF-T file can include it.
- The checker used up to 660 MB for a 31 MB file.
- After a refused signature the register row still reads as handed off while its
  attempt reads not sent. The calendar goes by the attempt.
- No scoped API key reaches any ERP route, only one with full access. That dates
  from P14 and fails closed.
- The reviewer worked in the session that built the phase, so this is not an
  independent review.
