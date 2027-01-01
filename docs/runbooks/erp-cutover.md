# ERP cutover: rehearsal, switch, way back and restore runbook

This runbook covers moving a company's books to ERP, one area at a time, and
what to do after a database restore (Inflect Business P27). Names in it are
synthetic. No step here sends anything to an authority or a bank, and none
enables anything in production by itself.

One rule holds everywhere: each area of a book has one writer. The areas are
SALES, PAYMENTS, FILINGS, PAYROLL and STOCK. ERP issues, pays, files, runs
payroll or keeps stock only where the area is ERP's and its first day has come.
Otherwise the act is refused by name:

| Refusal | What it means |
| --- | --- |
| `ERP_AUTHORITY_EXTERNAL` | The former system still writes this area. |
| `ERP_CUTOVER_FROZEN` | The figures are being handed over: neither system writes. |
| `ERP_AUTHORITY_NOT_YET` | The area is ERP's from a later day. |
| `ERP_REHEARSAL_WORKSPACE` | A rehearsal sends nothing. |
| `MODULE_DISPATCH_HELD` | ERP is held after a restore (section 4). |

Drafts, internal journals, stock records and the month's close stay possible in
every state, because the parallel month needs them.

## 1. The rehearsal

1. Make a workspace for the rehearsal alone and mark it as one **before its
   first book**. The mark is never taken off, and the workspace never becomes
   the real books. Its document numbers start with `TEST`, its PDFs are
   watermarked, and its official and bank files are not handed out.
2. Bring the records over in a pack (contract `inflect-erp-migration/1`): state
   for each kind how many rows there are and their control totals. A kind with
   nothing in it is stated as none. Sign the pack, load it, and settle every
   held row. A second person accepts it, once the records read back equal the
   signed counts and totals. Amounts in lev stay as they were signed; the euro
   figure is the fixed conversion of each line, with the difference in cents on
   its own line.
3. Work one full month in both systems. Compare every area the month has. Give
   each difference a cause and a reference. Where people are paid, compare two
   separate payroll runs and one correction. Close the month in ERP. A second
   person signs, and the month gets its certificate (`inflect-erp-parallel/1`),
   which the live workspace takes in as a file.
4. Run the drills and record each with what was measured and a reference:
   `RESTORE`, `SECOND_WRITER`, `ROLLBACK`, `CORRECTION` and `CAPACITY` always,
   and the filing drills (`NAP_OUTAGE`, `REJECTED_FILE`, `AUTHORIZED_FALLBACK`,
   `DEADLINE_TIMEOUT`, `SIGNER_LOST`) where filings or payroll move. Another
   person confirms each. A failed drill stays on the record and does not count:
   run it again.
5. For `RESTORE`, do section 4 on a copy of the rehearsal database. Record how
   long it took, how many effects were lost and settled, and the `digest` of
   the OBJECTS check.

## 2. The cutover

1. Plan it in the live workspace: the book, the areas and the day. The
   checklist is made from the areas, and each open line is a task.
2. Do every line. Lines about records are read from the records and cannot be
   ticked by hand. Anything that left and was not confirmed, in either system,
   is settled first.
3. State the former system's last document number. ERP continues after it, or
   from a new range that starts above it. Protocols under article 117 have a row
   of numbers of their own: set the next one in the accounting policy, above the
   former system's last protocol.
4. On the evening before the day, stop writing in the former system, then
   freeze. The freeze waits for work already under way, reads the closing
   figures and gives them a hash. If something outside is still unconfirmed it
   takes itself back and says what.
5. Everybody who has to sign checks their own part and signs that hash. The
   owner and the controller are two people unless the owner allows one. If the
   figures or the checklist change, sign again.
6. On the day, the owner switches the areas on, one at a time. Check each before
   the next: one invoice with the expected number, one approved payment batch,
   the stock counts.
7. Tell the people who used the former system that it is read only for these
   areas. Close the cutover once the first month in ERP is locked.

### 2.1 The shorter checklist, when files are uploaded by hand

A company that brings no records over and uploads its own files to the tax
agency can plan its cutover with the shorter checklist. It covers SALES and
FILINGS only. It needs no section 1: no records to bring over, no parallel month
and no rehearsal workspace.

It leaves out the trial month, the room for the work and eight of the ten
drills. It keeps:

- two drills: `CORRECTION` (correct a return that was already accepted) and
  `REJECTED_FILE` (the portal refuses the file), the second where filings move;
- for each tax service in use, the proof that it works and who keeps its
  deadlines, with a backup;
- what the tax agency has not answered, what left and was not confirmed,
  waiting work, the backups and where earlier records are kept;
- the last number used, where sales move.

The owner, the controller and the accountant sign. Everything after that is the
same as the full move, steps 3 to 7. A return still needs the accountant's review
of the year's rules and a second person's approval. Tax filings alone can start
on any day, also one that has passed, so a whole month can be filed from ERP.

Use the full checklist where a former system's records come over, where CRM
issues the sales, and for payments, payroll or stock. An area left out now is
planned later in a cutover of its own.

Bank payments, filing channels and the SAF-T checker each have a switch and an
approval of their own. Moving an area to ERP does not turn them on.

## 3. The way back

An area goes back to the former system only **before its first live effect** in
ERP: an issued document, a released payment, a handed off filing, an approved
pay run, a dispatched stock movement. The owner returns it with a reason code,
and the former system writes again from the next day.

After a live effect the return is refused (`ERP_CUTOVER_LIVE_EFFECTS`). Correct
forward in ERP: a credit or debit note, a reversal, a correcting pay run or a
correcting filing. Never delete a document or give its number again.

Before activation a cutover can be unfrozen, changed or abandoned at no cost.

## 4. After a database restore

A restored database does not know what left ERP after the backup: invoices,
payments, returns, declarations, register records. Working on it as it is would
give a number twice, pay twice or file twice. So ERP is held first, and a
person settles what was lost.

### 4.1 Write the manifest

Keep every worker and web process stopped. Write `erp-restore-manifest/1`
from sources the restore did not touch: the issued PDFs, the bank files and
statements, the portals' receipts, the logs.

```json
{
  "contract": "erp-restore-manifest/1",
  "books": [{ "bookId": "book-1", "highestNumber": 42 }],
  "effects": [
    { "kind": "SALES_DOCUMENT", "bookId": "book-1", "reference": "doc-42", "sourceReference": "intent-7", "day": "2026-08-14", "documentNumber": 42, "documentKind": "INVOICE", "grossMinor": 12000 },
    { "kind": "PAYMENT_BATCH", "bookId": "book-1", "reference": "batch-3", "sourceReference": "item-9", "day": "2026-08-14" }
  ]
}
```

- `books` names **every** book with the highest number it ever gave, or 0. A
  book that is left out is refused (`ERP_RESTORE_BOOK_UNLISTED`). When unsure,
  state a higher number: a gap can be explained, a repeated number cannot be
  taken back.
- `effects` has one line for each thing that left after the restore point. A
  line the database still knows does no harm, so list too much rather than too
  little. At most 5,000 lines.

| Kind | `reference` | `sourceReference` |
| --- | --- | --- |
| `SALES_DOCUMENT` | the document's id | an invoice's own source: the CRM request or the order; for an invoice written in ERP, `written-` and the 24 characters after `written-invoice:` in the audit row `ERP_SOURCE_ROUTED`; for a note, the number of its invoice |
| `PAYMENT_BATCH` | the batch's id | what it paid: the open item or the amount to pay, one line for each |
| `FILING` | the id of the attempt or the VAT package | the filing it belongs to |
| `DECLARATION` | the id of the attempt | the declaration or certificate |
| `REGISTER_RECORD` | the id of the record | the employment event |

A sales document also needs `documentNumber` and `documentKind`, and may carry
`grossMinor`, `contentSha256`, `artifactSha256` and, when it was voided later,
`voidCode`. State what you have: each one is compared when the document is
recorded again. The file holds ids, numbers, days, cents and hashes, and never
a name.

Protocols under article 117 are not in the manifest. Keep a list of those issued
after the restore point, with their numbers, from the issued PDFs: section 4.6
puts them back.

### 4.2 Place the hold

```bash
npx tsx scripts/erp-restore-hold.ts --tenant <slug> --restored-from <ISO time with zone> --manifest <file.json>
npx tsx scripts/erp-restore-hold.ts --tenant <slug> --restored-from <ISO time with zone> --manifest <file.json> --confirm
```

The first reads the manifest and prints its counts. The second places the hold
in one transaction, or does nothing. It exits 0 when done, 2 on a bad argument
or manifest, 1 when refused. From then on in that workspace:

- everything in the table at the top is refused, and ERP's jobs pause;
- payments, filings, declarations and register records caught on their way are
  UNKNOWN (`RESTORE_UNCERTAIN`). None is sent again;
- each manifest line the database does not know is a lost effect;
- no later document takes a number up to the highest one stated.

Do this for every workspace that holds ERP. CRM has its own hold and its own
release: see `docs/runbooks/crm-pilot.md`, section 3. Then start the workers
and the web tier.

### 4.3 Settle what was lost

A person who approves for the books settles each line. A payment also needs the
right to see payments, and a declaration or a register record the right to see
payroll. Anybody else sees only how many lines they cannot open.

- **An invoice or a note** is recorded again by its recovery. It keeps its
  number and its day, and its journal is posted. If its source was lost too,
  route the source again first (`ERP_RESTORE_SOURCE_MISSING`). An invoice
  written in ERP needs no such step: its lines and its tax point are asked for
  and its sale is recorded with it. Record an
  invoice before its note. If the document comes out different from the
  manifest, nothing is written (`ERP_RESTORE_DOCUMENT_DIFFERS`): put the
  customer's details, the lines or the rates back to what they were on that
  day, then try again. If another document took the number meanwhile, void that
  one first (`ERP_RESTORE_NUMBER_TAKEN`).
- **A payment** is never recorded again as another batch
  (`ERP_LOST_PAYMENT_NOT_AGAIN`), because that would pay it twice. Enter the bill
  or the amount to pay again if it is missing, match the bank's line to it, then
  choose it in the list and settle the line outside ERP. The list offers what
  the payment named and what was entered since the restore point. ERP refuses
  while the books still show it as owed. Two part payments of one bill need two
  bank lines.
- **A filing, a declaration or a register record**: nothing is handed off while
  ERP is held, so settle it outside ERP with the portal's reference as evidence.
  After the release ERP does not hand the same thing off again
  (`ERP_HAND_OFF_SETTLED_OUTSIDE`). To bring its record up to date, send the
  hand-off with the lost line's id as `recordsLostEffectId`: this only records
  what the portal already has, and works once for each line.
- **It never happened**: confirm that it is absent, with evidence.
- **Something found later** that the manifest left out: add it to the list, then
  settle it the same way.

Nothing already settled outside ERP is invoiced again from the same source.

### 4.4 Settle what was on its way

Each UNKNOWN attempt waits for a person who reads the bank or the portal and
records what it shows: received, or not there. Nothing is guessed and nothing
is sent again before that.

### 4.5 Check and release

The workspace's owner, who also approves for the books, runs the six checks:

- **DOCUMENTS**: every number up to the highest one given has its document or a
  settled line, no number was given twice, and every document recorded again is
  posted.
- **PAYMENTS**, **FILINGS**, **PAYROLL**: nothing lost is open, and nothing on
  its way is unknown.
- **STOCK**: every warehouse's balance is the sum of its movements.
- **OBJECTS**: the newest 500 stored files of each kind are read and hashed. How
  many are stored is stated beside how many were read. Compare the rest with the
  off-site copy.

| Code | What to do |
| --- | --- |
| `LOST_EFFECT_OPEN` | Settle the line (4.3). |
| `NUMBER_UNEXPLAINED` | A number was given and nobody listed it. Find the document and add it to the list. |
| `NUMBER_GIVEN_TWICE` | Void the later document. One that is posted does not stop the release and is counted as `numbersTwicePosted`: correct it with a note as soon as ERP is released. |
| `JOURNAL_MISSING` | Recover the document again: the same call posts what is missing. |
| `PAYMENT_UNRESOLVED`, `FILING_UNRESOLVED`, `DECLARATION_UNRESOLVED`, `REGISTER_RECORD_UNRESOLVED` | Record what the bank or the portal shows (4.4). |
| `STOCK_DIFFERS` | Do not correct it with a count. Restore again from a sound copy, or escalate. |
| `DOCUMENTS_TRUNCATED`, `STOCK_TRUNCATED` | There is more than one check reads. Escalate. |
| `OBJECT_MISSING`, `OBJECT_ALTERED` | Put the file back from the off-site copy. |

Then release. The owner confirms two things that no check can see, cash and
stock (below), and ERP refuses without them (`ERP_RESTORE_SIGN_OFF_NEEDED`). The
checks run again, and ERP is released only when all six
pass. Events held back are published once. CRM is not touched by this.

**What the checks cannot see.** A payment that nobody listed is found only by
the bank reconciliation. Before the first new payment, load the bank's statement
from the restore point to today and match every line. A filing nobody listed is
found only in the portal: read the list of the last months there.

Cash and stock leave no trace outside ERP but paper. Before the release, compare
the paper cash vouchers and the dispatch and receipt notes since the restore
point with what ERP shows. Write in the release what was compared, for example
the last voucher number and the last note number, or that there is no cash box or
no warehouse. Nothing is entered while ERP is held, so enter what is missing
first after the release, in the order of the paper numbers and before any new
voucher or note, or the numbers no longer match the paper.

A book made after the restore point is not in the database. Its lines are
settled outside ERP. If the book is made again, it starts above the highest
number the lost one gave.

### 4.6 After the release

1. **Check that the held back events were published again.** The release is
   saved first and the events are queued after it, so a process that dies in
   between leaves ERP released and some events waiting for nobody. The page
   warns when some could not be queued. An hour later look in the worker's log
   for `module outbox: published events not consumed`, or read the database:

   ```sql
   SELECT "id", "eventName", "publishedAt" FROM "ModuleOutboxEvent"
   WHERE "tenantId" = '<workspace id>' AND "module" = 'ERP'
     AND "publishedAt" IS NOT NULL AND "consumedAt" IS NULL;
   ```

   No rows: done. If rows stay, nothing is lost and nothing was sent twice: an
   event of ERP only asks for a look and opens a task. A release cannot be
   repeated, so do that look by hand. For `erp.effect.unconfirmed` read the
   Unconfirmed list of each book; for a book a cutover switched on, the daily
   watch also opens the missing tasks. For `erp.authority.changed` read
   `GET /api/t/:slug/erp/books/:bookId/authority-check`. Never place a new hold
   to have events published again, and never edit an event's row.

2. **Enter the invoices ERP does not have.** Restored from before the cutover,
   the database does not know ERP as the issuer, so an invoice ERP gave after it
   cannot be recorded again and is settled outside ERP. Its number is never
   given again and its sale is never invoiced again, but it is in neither the
   ledger nor the VAT return. For each one, before its month's VAT return is
   approved and before the month is locked:
   - record it by hand in the month's VAT documents (**Record** on the VAT
     page), with the invoice's own number, days, customer and amounts and the
     reference of the customer's copy;
   - post a journal by hand for it, and a second person checks it. The
     customers' account takes no journal by hand
     (`ERP_CONTROL_ACCOUNT_PROTECTED`), so the accountant names the account the
     money owed is kept on until it is paid;
   - compare both with the list of lines settled outside ERP.

3. **Finish the cutover again.** Where the restore point is before the
   activation, the areas are planned or frozen as they were then, and ERP issues
   nothing in them. Unfreeze, freeze again and have the new figures signed
   (section 2). The next number stays above the highest one stated.

4. **Issue the lost protocols again.** Before anybody issues a new protocol, issue
   the lost ones from their PDFs in their old order, so each takes its old number.
   Check every number against the list from section 4.1. If one comes out
   different, stop and void it, and raise the next number in the accounting policy
   above the last one lost.

5. **Keep CRM's finance entries on hold.** An entry whose invoice ERP or finance
   already gave is queued again in the restored CRM. Once CRM is released, only
   its hold with the reason `DUPLICATE` stops finance from handing it off or
   issuing it again. Finance places it on every such entry before CRM's release
   and does not take it off. CRM's check asks only about the entries its own
   manifest names in `handedOff`, so name them all there
   (`docs/runbooks/crm-pilot.md`, section 3).

### 4.7 Record it

Keep with the evidence: the manifest, the restore point, when ERP was held and
released, the last checks with the OBJECTS digest, and how each line was
settled. `tests/integration/erp-cutover-restore.test.ts` runs this section end
to end on synthetic books.
