# 2026-12-25 — ERP cutover hardening review (Inflect Business P27.H)

**Commit:** see the pull request that adds this note.

## Design

P27.H checks P27.1 to P27.3 and then tries to disprove the release gate with
the challenge **"a restore creates a second live writer"**: the database goes
back to before the cutover while the new issuer has already had an invoice
accepted. ERP is held and released first, then CRM.

Three reviewers who wrote none of the code they read did this in the same
session, so it is not an outside review. Every company, person, amount and
document is synthetic. No live service was contacted, no signing credential
was collected, and nothing was sent, filed, paid or deployed.

```bash
npx jest -w 1 tests/integration/erp-cutover-
npx jest -w 1 tests/unit/erp/cutover- tests/rendered/erp-{cutover,migration,parallel}-screens.test.tsx
```

## Checks

| Check | Result |
| --- | --- |
| Two companies load from a signed manifest, one kept in lev and one in euro: rows, totals and exceptions agree | PASS |
| A changed file, a row taken twice, a pack loaded by two people at once | PASS after fix 6 |
| One shadow month: sales, purchases, payroll, stock, bank, VAT and close compared with the former system | PASS |
| Payroll compared twice, by two people | PASS |
| The month closes, is corrected, is restored from before its correction, and reads the same | PASS |
| НАП does not answer, refuses a file, and an authorised backup files before the deadline | PASS |
| An invoice, a payment, a declaration, a pay run and a dispatch, each interrupted, sent twice and made by two people at once: one effect each | PASS |
| All five areas move one at a time, and each goes back before its first live effect | PASS after fix 4 |
| A freeze waits for what is halfway, and two freezes or activations leave one | PASS |
| After a restore ERP and CRM both stay held, and each is released apart | PASS |
| The invoice the restore lost comes back once, with its own number | PASS |
| A lost payment, filing and declaration are settled once, on evidence | PASS after fixes 1 and 2 |
| ERP alone; both modules; CRM taken away; ERP taken away and given back | PASS |
| Every command with another workspace's ids: nothing found and nothing written | PASS |
| Every page and handler against every role, an API key, an agent and a job | PASS |
| A GRC and Audit workspace reads the same before and after | PASS |
| A month end beside another workspace's reads, on one machine | PASS for the result; 13% to 39% slower reads at the usual size over two runs, above the proposed 10% |
| Recovery point of 15 minutes and recovery time of 4 hours | BLOCKED: needs a restore of the real instance, and backups are off (U08) |
| A bank, a provider, НАП or НОИ taking a real file | BLOCKED: off by design (U12, U17) |
| The rules confirmed by an accountant | BLOCKED: needs a person (U10) |
| The signatures of the release lead, controller, payroll and operations | BLOCKED: needs those people |

## Findings

Fixed:

1. **A lost payment could be entered again as a new batch**, which would pay it
   twice. It is only settled, once the bank's lines match what it paid.
2. **A lost filing could be settled with a record of something else.** The
   record must be of the same filing and have left after the restore point.
3. **What was settled outside ERP could be handed over again.** Each hand-over
   refuses it unless it names the lost effect it records, once.
4. **An area could go back to the former system after its VAT return or filing
   was approved.** An approved package counts as a live effect.
5. **A release did not ask about cash or goods.** The owner states what the cash
   box and the warehouse were compared with.
6. **Two people loading one pack could enter a row twice.** Loading takes the
   company's lock, like every other entry.
7. **Rows set aside did not show their amounts.** Whoever accepts the pack sees
   and confirms them, and a pack with every row set aside says so.
8. **Assets were not compared with the opening balances.** They are, in euro.
9. **A month's certificate could be edited in its file.** It carries a seal, and
   the cutover checks the company, the month, the scope and the approval.
10. **A first set of books could be opened while the workspace was being marked
    a rehearsal.** Both wait for one lock.
11. **An older good exercise hid a newer failed one.** The newest reviewed one
    decides.
12. **One person could hold both signatures through the database.** The trigger
    counts people, not signatures.
13. **Somebody without the payroll or treasury key saw those lines among the
    lost effects.** They see one count.
14. **After a refusal the pages kept the old version**, so trying again was
    refused again. Every refusal reads the page again.

Opening every page, tab and dialog in a browser, in both languages, on a desktop
and a phone, found what no test had:

- a loop variable the app's compiler refused, so a page did not open;
- the import of customers, suppliers and items stopping at the database's
  5-second limit on a real-sized file. It now has 60 seconds;
- a raw record id shown as the document behind a checklist line. It is now a link;
- the exercise for a month of work at once asking about people instead of the
  server. It now records the documents handled, the time taken and how much
  slower everybody else's work became;
- check results squeezed into a narrow column on a phone.

Known limits:

- The restore is imitated inside the test database, a workspace at a time. The
  script and the runbook were not run against a real instance's backup.
- The exercises for handing off to НАП pass on synthetic records in the tests.
  In the product they cannot be run before the cutover, because handing off is
  switched off. Those lines of the checklist stay open until U17 is settled.
- Assets signed with no opening balance posted yet are compared only later.
- The manifest has no kind for a pay run approved after the backup. The payroll
  comparison of the release check finds it.
- Reminders and social-insurance hand-overs are not among the figures the
  freeze reads.
- A number missing at the very start of a series is not reported as missing.
- One VAT number is read for each company.
- An invoice settled outside ERP cannot sit in its receivables. See the build
  note.

## For the signers

- The recovery objectives, and whether ERP's jobs run on a worker of their own.
- The name of the person who answers for each НАП service, and their backup.
- Whether one parallel month is enough for this company.
