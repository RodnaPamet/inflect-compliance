/**
 * What a SAF-T file is made from, as one hash (Inflect Business P19).
 *
 * Asked before every step and again before anything is handed on, so it is
 * cheap: the rows are digested in the database. A field that moves without
 * changing the file (an invoice's printed copy, a return's receipt) is left
 * out, or a finished file would go stale for nothing.
 */
import type { PrismaTx } from '@/lib/db-context';
import { Prisma } from '@prisma/client';
import { ConflictError } from '@/lib/errors/types';
import { datasetKindOf, filingPeriodBounds } from '@/lib/erp/filing/contract';
import { erpNameKey } from '@/lib/erp/normalize';
import { contentHashOf } from '@/lib/erp/vat/hash';
import type { FilingBook } from '../filing/packet-service';
import { frozenPackagesInTx } from '../tax-support';
import { vatRegisteredInTx } from './company';
import { requireSaftMonthInTx, requireSaftYearInTx } from './period';
import { newestSaftProfileInTx } from './profile';
import { saftStockRegistry, type SaftStockScope, type SaftStockSource } from './stock-source';

/** More line texts than one month's file names. */
const LABELS_MAX = 20_000;

/** One digest of many rows. `rows` selects a single text column named `x`. */
async function digest(db: PrismaTx, rows: Prisma.Sql): Promise<string> {
    const [row] = await db.$queryRaw<Array<{ d: string; n: string }>>`SELECT md5(COALESCE(string_agg(t."x", '|' ORDER BY t."x"), '')) AS "d", COUNT(*)::text AS "n" FROM (${rows}) t`;
    return `${row.n}:${row.d}`;
}

interface Scope { readonly tenantId: string; readonly bookId: string; readonly startsOn: string; readonly endsOn: string; readonly label: string }

/** What a person typed for these files: the newest revision of each is what a file uses. */
const typed = async (db: PrismaTx, s: Scope) => ({
    profile: (await newestSaftProfileInTx(db, s.tenantId, s.bookId))?.id ?? null,
    parties: await digest(db, Prisma.sql`SELECT "id" AS "x" FROM "ErpSaftParty" WHERE "tenantId" = ${s.tenantId} AND "bookId" = ${s.bookId}`),
    mappings: await digest(db, Prisma.sql`SELECT "id" AS "x" FROM "ErpSaftMapping" WHERE "tenantId" = ${s.tenantId} AND "bookId" = ${s.bookId}`),
    accounts: await digest(db, Prisma.sql`SELECT concat_ws('~', "id", "code", "label", "nature"::text, "controlKind"::text) AS "x" FROM "ErpAccount" WHERE "tenantId" = ${s.tenantId} AND "bookId" = ${s.bookId}`),
});

const postedTo = (s: Scope) => Prisma.sql`"tenantId" = ${s.tenantId} AND "bookId" = ${s.bookId} AND "status" = 'POSTED' AND "entryDate" <= ${s.endsOn}::date`;
const monthsJournals = (s: Scope) => Prisma.sql`SELECT "id" FROM "ErpJournal" WHERE ${postedTo(s)} AND "entryDate" >= ${s.startsOn}::date`;

/** The parties the ledger names, as they are registered now. */
function partyRows(s: Scope, table: Prisma.Sql, column: Prisma.Sql): Prisma.Sql {
    return Prisma.sql`
        SELECT concat_ws('~', p."id", p."version", (SELECT string_agg(concat_ws('=', r."id", r."validTo"::text), ',' ORDER BY r."id") FROM "ErpTaxRegistration" r WHERE r."tenantId" = ${s.tenantId} AND r.${column} = p."id")) AS "x"
          FROM ${table} p WHERE p."tenantId" = ${s.tenantId}
           AND EXISTS (SELECT 1 FROM "ErpJournalLine" l WHERE l."tenantId" = ${s.tenantId} AND l."bookId" = ${s.bookId} AND l.${column} = p."id")`;
}

/** The items the month's lines name. Another item of the same name changes which one a line means, so it counts too. */
async function namedItems(db: PrismaTx, s: Scope): Promise<string> {
    const labels = await db.$queryRaw<Array<{ label: string }>>`
        SELECT DISTINCT e->>'label' AS "label" FROM "ErpSalesDocument" d CROSS JOIN LATERAL jsonb_array_elements(d."linesJson") e
         WHERE d."tenantId" = ${s.tenantId} AND d."bookId" = ${s.bookId} AND d."journalId" IN (${monthsJournals(s)}) AND e->>'label' IS NOT NULL LIMIT ${LABELS_MAX + 1}`;
    if (labels.length > LABELS_MAX) throw new ConflictError('This period is larger than one file can hold.', { reason: 'ERP_SAFT_TOO_LARGE' });
    if (labels.length === 0) return '';
    const keys = [...new Set(labels.map((l) => erpNameKey(l.label)))];
    return digest(db, Prisma.sql`SELECT concat_ws('~', "id", "version") AS "x" FROM "ErpItem" WHERE "tenantId" = ${s.tenantId} AND "itemLabelKey" IN (${Prisma.join(keys)})`);
}

async function monthFacts(db: PrismaTx, s: Scope) {
    const { close, before } = await requireSaftMonthInTx(db, s.tenantId, s.bookId, s.label);
    const packages = (await frozenPackagesInTx(db, s.tenantId, s.bookId, s.label)).map((p) => p.id);
    return {
        close: [close.runId, close.snapshotNo, close.frozenHash], before: before && [before.runId, before.snapshotNo, before.frozenHash], packages,
        journals: await digest(db, Prisma.sql`SELECT "id" AS "x" FROM "ErpJournal" WHERE ${postedTo(s)}`),
        sales: await digest(db, Prisma.sql`
            SELECT concat_ws('~', "id", "status"::text, "contentHash", "journalId") AS "x" FROM "ErpSalesDocument"
             WHERE "tenantId" = ${s.tenantId} AND "bookId" = ${s.bookId} AND ("journalId" IN (${monthsJournals(s)}) OR "issueDay" BETWEEN ${s.startsOn}::date AND ${s.endsOn}::date)`),
        bills: await digest(db, Prisma.sql`
            SELECT concat_ws('~', "id", "status"::text, "billNumber", "documentDay"::text, "expenseAccountCode", "journalId", md5("linesJson"::text)) AS "x" FROM "ErpSupplierBill"
             WHERE "tenantId" = ${s.tenantId} AND "bookId" = ${s.bookId} AND ("journalId" IN (${monthsJournals(s)}) OR "documentDay" BETWEEN ${s.startsOn}::date AND ${s.endsOn}::date)`),
        decisions: await digest(db, Prisma.sql`
            SELECT concat_ws('~', e."id", e."entryStatus", e."periodCode", e."contentHash") AS "x" FROM "ErpTaxEntry" e
             WHERE e."tenantId" = ${s.tenantId} AND e."bookId" = ${s.bookId}
               AND (e."periodCode" = ${s.label}
                 OR e."sourceId" IN (SELECT "id" FROM "ErpSalesDocument" WHERE "tenantId" = ${s.tenantId} AND "journalId" IN (${monthsJournals(s)}))
                 OR e."sourceId" IN (SELECT "id" FROM "ErpSupplierBill" WHERE "tenantId" = ${s.tenantId} AND "journalId" IN (${monthsJournals(s)})))`),
        customers: await digest(db, partyRows(s, Prisma.sql`"ErpCustomer"`, Prisma.sql`"customerId"`)),
        suppliers: await digest(db, partyRows(s, Prisma.sql`"ErpSupplier"`, Prisma.sql`"supplierId"`)),
        items: await namedItems(db, s),
    };
}

async function yearFacts(db: PrismaTx, s: Scope) {
    const { december } = await requireSaftYearInTx(db, s.tenantId, s.bookId, s.label);
    const of = (table: Prisma.Sql, status: Prisma.Sql) => Prisma.sql`SELECT concat_ws('~', "id", "version", ${status}) AS "x" FROM ${table} WHERE "tenantId" = ${s.tenantId} AND "bookId" = ${s.bookId}`;
    return {
        close: [december.close.runId, december.close.snapshotNo, december.close.frozenHash],
        assets: await digest(db, of(Prisma.sql`"FixedAsset"`, Prisma.sql`"assetStatus"`)),
        events: await digest(db, Prisma.sql`${of(Prisma.sql`"FixedAssetEvent"`, Prisma.sql`"journalId"`)} AND "eventStatus" = 'APPROVED'`),
        batches: await digest(db, Prisma.sql`${of(Prisma.sql`"ErpDepreciationRun"`, Prisma.sql`"journalId"`)} AND "runStatus" = 'POSTED'`),
        suppliers: await digest(db, partyRows(s, Prisma.sql`"ErpSupplier"`, Prisma.sql`"supplierId"`)),
    };
}

/** The registered stock source, once it answers for every day asked for. */
export async function requireStockSourceInTx(db: PrismaTx, scope: SaftStockScope): Promise<SaftStockSource> {
    const { source } = saftStockRegistry;
    if (!source || !(await source.reconciled(db, scope))) {
        throw new ConflictError('The stock file needs a stock record that was reconciled to the ledger, and there is none yet.', { reason: 'ERP_SAFT_STOCK_SOURCE_MISSING' });
    }
    return source;
}

export async function readSaftSourceHash(db: PrismaTx, tenantId: string, book: FilingBook, periodLabel: string): Promise<string> {
    const { startsOn, endsOn } = filingPeriodBounds(periodLabel);
    const s: Scope = { tenantId, bookId: book.id, startsOn, endsOn, label: periodLabel };
    const kind = datasetKindOf('SAF_T', periodLabel);
    // The period first: an open month is refused before anything is read.
    const facts = kind === 'MONTHLY' ? await monthFacts(db, s)
        : kind === 'ANNUAL' ? await yearFacts(db, s)
            : { stock: await (await requireStockSourceInTx(db, s)).fingerprint(db, s) };
    return contentHashOf({ contract: 'inflect-erp-saft-source/1', periodLabel, taxpayerId: book.taxpayerId, vatNumber: book.vatNumber, vatRegistered: await vatRegisteredInTx(db, tenantId, book, s), label: book.entityLabel, ...(await typed(db, s)), ...facts });
}

/** Everybody whose own words the file repeats: the company's details, the codes chosen, and the details of the parties the ledger names. */
export async function saftContributorsInTx(db: PrismaTx, tenantId: string, bookId: string): Promise<string[]> {
    const rows = await db.$queryRaw<Array<{ id: string }>>`
        SELECT DISTINCT t."changedByUserId" AS "id" FROM (
            (SELECT "changedByUserId" FROM "ErpSaftProfile" WHERE "tenantId" = ${tenantId} AND "bookId" = ${bookId} ORDER BY "revision" DESC LIMIT 1)
            UNION ALL
            (SELECT DISTINCT ON ("mappingKind", "sourceKey") "changedByUserId" FROM "ErpSaftMapping" WHERE "tenantId" = ${tenantId} AND "bookId" = ${bookId}
              ORDER BY "mappingKind", "sourceKey", "revision" DESC)
            UNION ALL
            (SELECT DISTINCT ON (p."partyKind", p."partyId") p."changedByUserId" FROM "ErpSaftParty" p WHERE p."tenantId" = ${tenantId} AND p."bookId" = ${bookId}
                AND EXISTS (SELECT 1 FROM "ErpJournalLine" l WHERE l."tenantId" = ${tenantId} AND l."bookId" = ${bookId} AND (l."customerId" = p."partyId" OR l."supplierId" = p."partyId"))
              ORDER BY p."partyKind", p."partyId", p."revision" DESC)
        ) t ORDER BY 1 LIMIT 200`;
    return rows.map((r) => r.id);
}
