/**
 * What the books and the returns say of a supplier bill's VAT, read once for
 * the entry that moves it to cost (`bill-tax-to-cost.ts`) and for the month's
 * close, so the two never name different amounts.
 *
 * @module usecases/erp/bill-tax
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { ERP_BILL_TAX_SOURCE_SYSTEM, ERP_BILLS_SOURCE_SYSTEM } from '@/lib/erp/document-posting';
import { bridgeFact } from '@/lib/erp/vat/package';
import { rulesetForPeriod } from '@/lib/erp/vat/ruleset';
import { taxToCostStanding, type TaxToCostStanding } from '@/lib/erp/vat/tax-to-cost';
import { TAX_ENTRY_SELECT, taxEntryFacts } from './tax-entries';

const IDS_AT_ONCE = 10_000;

interface BookScope {
    readonly tenantId: string;
    readonly bookId: string;
}

/** What the return that reports a bill takes as credit, and the whole tax it takes it from. Null is not known: the credit until the year's coefficient is recorded. */
export async function taxOfBills(db: PrismaTx, { tenantId, bookId }: BookScope, sourceIds: string[]) {
    const read = (ids: string[]) => db.erpTaxEntry.findMany({
        where: { tenantId, bookId, sourceKind: 'SUPPLIER_BILL', entryStatus: 'INCLUDED', sourceId: { in: ids } },
        orderBy: [{ documentNumber: 'asc' }, { id: 'asc' }], take: ids.length, select: TAX_ENTRY_SELECT,
    });
    const entries: Awaited<ReturnType<typeof read>> = [];
    // A statement takes some 32,000 values, and a year may hold more bills.
    for (let at = 0; at < sourceIds.length; at += IDS_AT_ONCE) entries.push(...await read(sourceIds.slice(at, at + IDS_AT_ONCE)));
    if (entries.length === 0) return [];
    const yearOf = (e: { periodCode: string }) => Number(e.periodCode.slice(0, 4));
    const years = [...new Set(entries.map(yearOf))];
    const coefficients = new Map((await db.erpTaxCoefficient.findMany({
        where: { tenantId, bookId, taxYear: { in: years } }, orderBy: { revision: 'desc' }, distinct: ['taxYear'], take: years.length + 1, select: { taxYear: true, coefficientBp: true },
    })).map((c) => [c.taxYear, c.coefficientBp]));
    return entries.map((entry) => {
        const ruleset = rulesetForPeriod(entry.periodCode);
        if (!ruleset) return { entry, creditMinor: null, taxMinor: null };
        const coefficientBp = coefficients.get(yearOf(entry));
        const tax = bridgeFact(ruleset, taxEntryFacts(entry), coefficientBp ?? 0);
        return {
            entry,
            creditMinor: coefficientBp === undefined && tax.partialTaxMinor !== 0 ? null : BigInt(tax.fullCreditMinor + tax.partialCreditMinor - tax.outputMinor),
            taxMinor: BigInt(tax.fullCreditMinor + tax.partialTaxMinor + tax.nonDeductibleMinor - tax.outputMinor),
        };
    });
}

/** One posted bill that is still in the books, and where its tax stands over every month. */
export interface PostedBillTax {
    readonly billId: string;
    readonly journalId: string;
    readonly periodId: string;
    readonly entryDate: Date;
    /** The VAT account it was posted to; null when it put nothing on one. */
    readonly vatAccountCode: string | null;
    readonly standsMinor: bigint;
    /** The entry that moved its tax to cost, unless it was discarded or taken back. */
    readonly move: { readonly journalId: string; readonly status: 'DRAFT' | 'POSTED'; readonly createdAt: Date; readonly movedMinor: bigint } | null;
}

/**
 * The posted bills named, or those posted in the months named, with what each
 * has on its VAT account today: its posting and everything that moved of it
 * since, whichever month that is in.
 */
export async function postedBillTaxInTx(
    db: PrismaTx, { tenantId, bookId }: BookScope, which: { readonly billIds: string[] } | { readonly periodIds: string[] },
): Promise<PostedBillTax[]> {
    const chosen = 'billIds' in which ? Prisma.sql`s."sourceId" = ANY(${which.billIds})` : Prisma.sql`j."periodId" = ANY(${which.periodIds})`;
    const rows = await db.$queryRaw<(Omit<PostedBillTax, 'standsMinor' | 'move'> & {
        stands: string; moveId: string | null; moveStatus: string | null; moveAt: Date | null; movedMinor: string;
    })[]>`
        WITH "bill" AS (
            SELECT s."sourceId" AS "billId", j."id" AS "journalId", j."periodId", j."entryDate"
              FROM "ErpSourceEvent" s JOIN "ErpJournal" j ON j."id" = s."journalId" AND j."tenantId" = s."tenantId" AND j."status" = 'POSTED'
             WHERE s."tenantId" = ${tenantId} AND s."bookId" = ${bookId} AND s."sourceSystem" = ${ERP_BILLS_SOURCE_SYSTEM} AND s."effectType" = 'BILLING' AND ${chosen}
               AND NOT EXISTS (SELECT 1 FROM "ErpJournal" r WHERE r."tenantId" = j."tenantId" AND r."reversesJournalId" = j."id" AND r."status" = 'POSTED')),
        "moving" AS (
            SELECT s."sourceId" AS "billId", j."id", j."status"::text AS "status", j."createdAt",
                   EXISTS (SELECT 1 FROM "ErpJournal" r WHERE r."tenantId" = j."tenantId" AND r."reversesJournalId" = j."id" AND r."status" = 'POSTED') AS "takenBack"
              FROM "ErpSourceEvent" s JOIN "bill" b ON b."billId" = s."sourceId" JOIN "ErpJournal" j ON j."id" = s."journalId" AND j."status" <> 'DISCARDED'
             WHERE s."tenantId" = ${tenantId} AND s."bookId" = ${bookId} AND s."sourceSystem" = ${ERP_BILL_TAX_SOURCE_SYSTEM}),
        "part" AS (
            SELECT "billId", "journalId" AS "id" FROM "bill"
            UNION ALL SELECT "billId", "id" FROM "moving" WHERE "status" = 'POSTED' AND NOT "takenBack"),
        "onVat" AS (
            SELECT p."billId", sum(l."debitMinor"::bigint - l."creditMinor") AS "stands", min(a."code") AS "code"
              FROM "part" p JOIN "ErpJournalLine" l ON l."journalId" = p."id" JOIN "ErpAccount" a ON a."id" = l."accountId" AND a."controlKind" = 'VAT' GROUP BY 1)
        SELECT b."billId", b."journalId", b."periodId", b."entryDate", v."code" AS "vatAccountCode", COALESCE(v."stands", 0)::text AS "stands",
               m."id" AS "moveId", m."status" AS "moveStatus", m."createdAt" AS "moveAt",
               COALESCE((SELECT sum(l."creditMinor"::bigint - l."debitMinor") FROM "ErpJournalLine" l JOIN "ErpAccount" a ON a."id" = l."accountId" AND a."controlKind" = 'VAT' WHERE l."journalId" = m."id"), 0)::text AS "movedMinor"
          FROM "bill" b LEFT JOIN "onVat" v ON v."billId" = b."billId" LEFT JOIN "moving" m ON m."billId" = b."billId" AND NOT m."takenBack"
         ORDER BY b."billId"`;
    return rows.map(({ stands, moveId, moveStatus, moveAt, movedMinor, ...r }) => ({
        ...r, standsMinor: BigInt(stands),
        move: moveId && moveAt ? { journalId: moveId, status: moveStatus === 'DRAFT' ? 'DRAFT' as const : 'POSTED' as const, createdAt: moveAt, movedMinor: BigInt(movedMinor) } : null,
    }));
}

/** How a bill's tax stands between its return and its cost. An entry still waiting for a second person has moved nothing yet. */
export function standingOfBillTax(
    bill: PostedBillTax, tax: { readonly entry: { readonly createdAt: Date; readonly decidedAt: Date | null }; readonly creditMinor: bigint | null; readonly taxMinor: bigint | null },
): TaxToCostStanding {
    return taxToCostStanding(
        { standsMinor: bill.standsMinor, creditMinor: tax.creditMinor, taxMinor: tax.taxMinor },
        bill.move?.status === 'POSTED' ? { movedMinor: bill.move.movedMinor, decidedSince: (tax.entry.decidedAt ?? tax.entry.createdAt) > bill.move.createdAt } : null,
    );
}

/**
 * Which of these bills have moved tax that a fixed asset carries in its cost:
 * the assets bought with the bill cost more than its net amount. The register
 * has no change of an asset's cost, so such an entry is not taken back.
 */
export async function taxKeptByAssetsInTx(db: PrismaTx, { tenantId, bookId }: BookScope, billIds: string[]): Promise<ReadonlySet<string>> {
    if (billIds.length === 0) return new Set();
    const assets = await db.fixedAsset.groupBy({
        by: ['sourceBillId'], where: { tenantId, bookId, sourceBillId: { in: billIds }, assetStatus: { in: ['PENDING_APPROVAL', 'ACTIVE', 'DISPOSED'] } }, _sum: { costMinor: true },
    });
    if (assets.length === 0) return new Set();
    const bills = await db.erpSupplierBill.findMany({ where: { tenantId, id: { in: assets.flatMap((a) => a.sourceBillId ?? []) } }, take: assets.length, select: { id: true, netMinor: true } });
    const net = new Map(bills.map((b) => [b.id, b.netMinor ?? 0]));
    return new Set(assets.flatMap((a) => (a.sourceBillId && (a._sum.costMinor ?? 0) > (net.get(a.sourceBillId) ?? 0) ? [a.sourceBillId] : [])));
}
