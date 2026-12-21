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
