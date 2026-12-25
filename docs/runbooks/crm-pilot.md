# CRM pilot: cutover, restore and switch runbook

This runbook covers moving a CRM workspace's records, rehearsing that move,
and checking the result (Inflect Business P13). Every step here uses synthetic
data and the product's own import. No step enables anything in production by
itself.

## 1. The migration export

CRM is read out through one versioned, scoped API, `inflect-crm-migration/1`:

| Route | What it returns |
| --- | --- |
| `GET /api/t/:slug/crm/migration/export?kind=<kind>&cursor=<id>&take=<n>` | One page of one kind, in id order after the cursor (1 to 500 rows). |
| `GET /api/t/:slug/crm/migration/summary` | The reconciliation figures, counted by the database. |

The kinds are `accounts`, `people`, `account-people`, `leads`, `deals`,
`quote-revisions`, `timeline-links` and `documents`. The last two carry no
text: a timeline link names the records a timeline fact points to, and a
document is a stored quote PDF named by size and SHA-256.

Both routes take `crm.import`. A person or an API key with the `crm:admin`
scope holds it. Records are exported as the caller may see them, so another
seller's private records stay out: each owner moves their own. Every read is
audited by kind and row count.

**Reconciling an export.** Read every kind to the end, then read the summary
once. Recompute the figures from the rows with `summarizeCrmMigrationRows` and
compare them with `compareCrmMigrationSummaries` (both in
`src/lib/crm/migration.ts`). The export is complete only when the comparison
returns nothing. Each difference names its figure:

- a count (`counts.deals`);
- an owner's share (`owners.accounts.<userId>`);
- a currency total (`currencyTotals.deals.EUR`);
- the documents digest;
- the timeline links.

Amounts are decimal text per currency and are never summed across currencies.

## 2. The cutover rehearsal

A cutover goes through CRM's CSV import, never around it, so it keeps the
import's plan, journal and reversal.

1. Export `accounts`, `people` and `account-people` from the source.
2. Build the files with `crmCutoverFiles` (`src/lib/crm/migration-cutover.ts`).
   Each record keeps its source id as its external id.
   - A person linked to several accounts carries its first link (by account id). The rest are listed in `unmigratedLinks`.
   - Private records are listed in `excludedPrivate` and left for their owner.
   - A name that starts with a spreadsheet formula character arrives with a leading apostrophe, as every CRM CSV neutralises it.
3. Stage, map and commit the accounts file, then the people file, in the target workspace under one source code.
4. Reconcile with `reconcileCrmCutover`. It reports:
   - every source id that has no record in the target;
   - every target record no source id names;
   - every carried link that is missing.

   An empty source is never complete.
5. To repeat the cutover, import the same files again under new import keys. Every row matches its alias, so nothing is created.
6. The deletion rehearsal reverses each import, newest first. The target then
   holds no CRM record, while the import journal and the audit trail stay as
   the retained record of what was moved and undone.

`tests/integration/crm-migration-rehearsal.test.ts` runs these steps end to
end on synthetic workspaces.

Deals, leads, quotes, timelines and documents are reconciled by count and
total. The CSV import carries accounts and people only.

## 3. After a database restore: the CRM restore hold

A restored database is older than the providers CRM talks to. A mailbox, a
book and the marketing sink remember what was sent, deleted and suppressed
after the backup; the restored rows do not. So nothing of CRM leaves Inflect
until a person has reconciled the two.

1. **Before any worker or web process starts on the restored database**,
   write the restore manifest (`crm-restore-manifest/1`,
   `src/lib/crm/restore-hold.ts`) from sources the restore did not touch:
   - `deleted.accounts`, `deleted.people`, `deleted.leads`: record ids
     deleted after the restore point (the erasure register, the provider's
     own deletions);
   - `suppressed`: `{ channel, contactHash }` for each contact point
     suppressed after it. The hash is the keyed lookup hash, never the
     address or the number;
   - `handedOff`: finance entry ids handed off by hand after the restore
     point, from the handoff files finance kept. The restored database
     holds them queued again.
2. Preflight, then place the hold for each workspace:

   ```bash
   npx tsx scripts/crm-restore-hold.ts --tenant <slug> --restored-from <ISO time> --manifest <file.json>
   npx tsx scripts/crm-restore-hold.ts --tenant <slug> --restored-from <ISO time> --manifest <file.json> --confirm
   ```

   From then on, in that workspace: no CRM event is published, every CRM
   job pauses (`DISPATCH_HELD`), handoffs and invoice issuing refuse
   (`MODULE_DISPATCH_HELD`), and every reply still waiting to leave becomes
   UNKNOWN (`RESTORE_UNCERTAIN`): it is never sent again on a guess.
3. Start the workers and the web tier. Everything else in CRM, and every
   other module, works as before.
4. A sales manager, in person (`crm.team_manage`, never a key), runs the four
   checks: `POST /api/t/:slug/crm/restore-hold/checks`.
   - **DELETIONS**: no record the manifest names is in the database.
   - **SUPPRESSIONS**: the marketing sink's stops are replayed first; every
     contact point named is suppressed.
   - **PROVIDER_RECORDS**: no reply made uncertain is unresolved, no invoice
     attempt is unsettled, no entry named in `handedOff` is queued, and
     every book that may hold an invoice CRM issued (whatever its writes
     switch says now, a stopped connection included) was read in full and
     holds no invoice tagged by an attempt the database does not know.
   - **OBJECTS**: every stored quote document and delivery note exists and
     matches its stored SHA-256. A missing object fails the drill. The check
     records a `digest`: SHA-256 over the sorted `<id>:<sha256>` lines of
     every object it verified.
5. Fix what a check names (apply the deletion again, record the suppression,
   record what the mailbox shows for each uncertain reply, reconcile each
   unsettled attempt, have finance record each lost book invoice again (below)
   and hold each handed-off entry with the reason `DUPLICATE`, put a missing
   object back from the off-site copy), then release:
   `POST /api/t/:slug/crm/restore-hold/release` with `{ "expectedVersion": n }`.
   The checks run again and the hold is released only when all four pass.
   Events published before the restore and never consumed are queued again;
   a consumer applies each event once, so none is applied twice.
6. Record the restore time and the checksums the drill read: the hold keeps
   `restoredFromAt`, `heldAt`, `releasedAt` and the last checks, the OBJECTS
   digest among them.

A book invoice the restored database holds no attempt for
(`BOOK_TAG_UNRECORDED`) keeps CRM held until finance records it again. A
finance reviewer, in person (`crm.finance_review`, never a key), does it on
the finance queue (`/t/:slug/crm/finance`), which shows a notice while a book
holds such an invoice:

1. Open **Record lost invoice**. It lists each invoice with the entries that
   have its currency and gross. Nothing is chosen for you.
2. Choose the entry the invoice belongs to, checking the buyer and the
   accepted quote. A held entry is released first, and one with an attempt
   whose outcome is unknown is reconciled first. If the entry itself was made
   after the restore point, offer the accepted quote to finance again (record
   the acceptance again if it was lost too), and it appears.
3. Inflect reads the invoice in the book again and records the attempt, its
   invoice link and the entry as linked in one step. Nothing is sent to the
   book, so it works while CRM is held and with the book's writes off.
4. Run the checks again. PROVIDER_RECORDS stops naming the book once every
   such invoice is recorded.

The same act over the API is `GET` and `POST
/api/t/:slug/crm/finance/book-recoveries`. It refuses, by name, an invoice
with other figures than the entry's, one an attempt already records, one
linked to another entry, one whose tag another invoice in the book carries
too, and a book it could not read in full. An invoice that fits no entry is a
question for the book's owner, not a reason to release.

## 4. Expanding the pilot: the expansion gate

CRM is piloted in one workspace whose organization holds CRM alone (ERP, GRC
and Audit off), with tasks, admin and agents working as usual. It expands to
another organization only after 24 hours with support and recovery evidence.

```bash
npx tsx scripts/crm-pilot-gate.ts --tenant <slug> --pilot-started <ISO time>
```

The script reads, counts and changes nothing. It exits 0 when every fact the
database can prove passes, 3 when one does not (the output names it), and 2
on bad arguments. The facts (`src/lib/crm/pilot-gate.ts`):

- `CRM_NOT_HELD`: the workspace does not hold CRM;
- `PILOT_START_INVALID` / `PILOT_UNDER_24_HOURS`: no valid pilot start, or
  less than 24 hours since it;
- `RESTORE_HOLD_OPEN`: CRM is still held after a restore (section 3);
- `DUPLICATE_FINANCIAL_EFFECT`: a finance entry handed off twice, issued
  twice through a book, or both;
- `IMPORT_UNSETTLED`: an import is committing or paused half way;
- `OPTIONAL_CHANNEL_LIVE`: a mailbox or calendar is connected, or a campaign
  has left its draft, before that channel's own gate has passed.

A passing script is never the whole gate. Every reading lists the three
things only a person can attest, and expansion needs all three recorded with
the pilot's evidence: no tenant isolation failure, no unresolved critical
defect, and the recovery target met (a restore drill from section 3, with
its measured time and checksums).

If the pilot fails, freeze the rollout: stop granting CRM to new
organizations, let CRM's consumers pause (a restore hold does this for one
workspace), reconcile pending work, and keep ERP, GRC and Audit available.
