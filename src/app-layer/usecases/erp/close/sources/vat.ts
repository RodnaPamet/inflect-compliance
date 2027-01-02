/**
 * VAT beside the ledger for a month (Inflect Business P18.2). A registered
 * month needs every document decided and a return a second person approved,
 * and the VAT accounts must still say what that return was reconciled with
 * (P17's bridge explains the return's own differences). A return that leaves
 * out a document decided for the month since, or still holds one taken back,
 * is out of date even where the two sums agree. A document of this month that
 * came after the return and is reported in a later one is that month's: a
 * document a second person moved there, whole, or a bill claimed there with no
 * second person, as far as the claim and the books say the same. What it
 * posted here is explained, not a difference, and so is an entry that moved a
 * bill's tax to its cost after the return. A month outside registration must
 * hold nothing on the VAT accounts.
 *
 * Tax of a bill that no month claims belongs to the bill's cost
 * (`bill-tax-to-cost.ts`). The month says so and does not wait for it; the
 * year's last month waits until every bill of the year is put right, because
 * the yearly statements have to hold the true cost (ЗСч чл. 24), also where the
 * company is registered for VAT no longer. What is wrong
 * with the month's VIES statement is said, and holds nothing.
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { blockersOf, closeFigure, closeReading, withWarnings } from '@/lib/erp/close/readings';
import type { CloseBlocker, CloseFigure, CloseSourceReading } from '@/lib/erp/close/contract';
import { ERP_BILL_TAX_SOURCE_SYSTEM, ERP_BILLS_SOURCE_SYSTEM } from '@/lib/erp/document-posting';
import { isYearEndPeriod } from '@/lib/erp/close/codes';
import { claimedLaterMinor, type LateBill } from '@/lib/erp/vat/claimed-later';
import { rulesetForPeriod } from '@/lib/erp/vat/ruleset';
import { postedBillTaxInTx, standingOfBillTax, taxKeptByAssetsInTx, taxOfBills } from '../../bill-tax';
import { FROZEN_PACKAGE_STATUSES } from '../../tax-support';
import { ERP_SALES_SOURCE_SYSTEM } from '../../sales-documents';
import { packagesOffTheirMonthInTx, viesWarningsInTx } from '../../tax-standing';
import { periodCountsInTx, TAX_SOURCES_MAX } from '../../tax-sources';
import type { CloseScope } from '../scope';

/** Whether an approved policy registers the book for VAT on any day of the month. */
export async function registeredInMonth(db: PrismaTx, scope: Pick<CloseScope, 'tenantId' | 'bookId' | 'startsOn' | 'endsOn'>): Promise<boolean> {
    const policies = await db.erpAccountingPolicy.findMany({
        where: { tenantId: scope.tenantId, bookId: scope.bookId, status: 'APPROVED', effectiveFrom: { lte: scope.endsOn } },
        orderBy: { effectiveFrom: 'desc' }, take: 100, select: { effectiveFrom: true, vatStatus: true },
    });
    const atStart = policies.findIndex((p) => p.effectiveFrom <= scope.startsOn);
    return policies.slice(0, atStart === -1 ? policies.length : atStart + 1).some((p) => p.vatStatus === 'REGISTERED');
}

/** The documents a second person moved from this month's VAT to another month's, by their kind. */
async function movedElsewhere(db: PrismaTx, scope: CloseScope): Promise<Readonly<Record<'sales' | 'bills', string[]>>> {
    const { tenantId, bookId } = scope;
    const moved = await db.erpTaxEntry.findMany({
        where: { tenantId, bookId, entryStatus: 'INCLUDED', correctionBasis: 'DISCOVERY_PERIOD', periodCode: { not: scope.periodCode } },
        orderBy: { id: 'asc' }, take: TAX_SOURCES_MAX, select: { sourceId: true, sourceKind: true },
    });
    const of = (kind: string) => moved.filter((e) => e.sourceKind === kind).map((e) => e.sourceId);
    return { sales: of('SALES_DOCUMENT'), bills: of('SUPPLIER_BILL') };
}

/**
 * What those documents put on this month's VAT accounts after its return was
 * prepared, a debit positive.
 *
 * A bill is taken whole even where not all its tax is claimed in the other
 * month: `billsLeftForCost` says how much of it belongs to the cost.
 */
async function movedMinor(db: PrismaTx, scope: CloseScope, preparedAt: Date, sourceSystems: string[], sourceIds: string[]): Promise<bigint> {
    if (sourceIds.length === 0) return BigInt(0);
    const posted = { sourceSystem: { in: sourceSystems }, sourceId: { in: sourceIds } };
    const sums = await db.erpJournalLine.aggregate({
        where: {
            tenantId: scope.tenantId, account: { controlKind: 'VAT' },
            journal: {
                bookId: scope.bookId, periodId: scope.periodId, status: 'POSTED', currency: scope.currency, postedAt: { gt: preparedAt },
                // The posting, or its reversal.
                OR: [{ source: { is: posted } }, { reverses: { is: { source: { is: posted } } } }],
            },
        },
        _sum: { debitMinor: true, creditMinor: true },
    });
    return BigInt(sums._sum.debitMinor ?? 0) - BigInt(sums._sum.creditMinor ?? 0);
}

/**
 * What a bill has on the month's VAT accounts up to the moment given, and after
 * it, a debit positive: every bill that moved after it. Its own posting and
 * what moved its tax to cost are told apart.
 */
async function billsOnVat(db: PrismaTx, scope: CloseScope, until: Date) {
    const moment = Prisma.sql`(${until.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
    const rows = await db.$queryRaw<{ sourceId: string; before: string; after: string; costBefore: string; costAfter: string; accounts: number }[]>`
        WITH "onAccount" AS (
            SELECT s."sourceId", l."accountId",
                   COALESCE(sum(l."debitMinor" - l."creditMinor") FILTER (WHERE j."postedAt" <= ${moment} AND s."sourceSystem" = ${ERP_BILLS_SOURCE_SYSTEM}), 0) AS "before",
                   COALESCE(sum(l."debitMinor" - l."creditMinor") FILTER (WHERE j."postedAt" > ${moment} AND s."sourceSystem" = ${ERP_BILLS_SOURCE_SYSTEM}), 0) AS "after",
                   COALESCE(sum(l."debitMinor" - l."creditMinor") FILTER (WHERE j."postedAt" <= ${moment} AND s."sourceSystem" = ${ERP_BILL_TAX_SOURCE_SYSTEM}), 0) AS "costBefore",
                   COALESCE(sum(l."debitMinor" - l."creditMinor") FILTER (WHERE j."postedAt" > ${moment} AND s."sourceSystem" = ${ERP_BILL_TAX_SOURCE_SYSTEM}), 0) AS "costAfter"
              FROM "ErpJournal" j
              JOIN "ErpSourceEvent" s ON s."journalId" = COALESCE(j."reversesJournalId", j."id") AND s."sourceSystem" IN (${ERP_BILLS_SOURCE_SYSTEM}, ${ERP_BILL_TAX_SOURCE_SYSTEM})
              JOIN "ErpJournalLine" l ON l."journalId" = j."id"
              JOIN "ErpAccount" a ON a."id" = l."accountId" AND a."controlKind" = 'VAT'
             WHERE j."tenantId" = ${scope.tenantId} AND j."bookId" = ${scope.bookId} AND j."periodId" = ${scope.periodId} AND j."status" = 'POSTED' AND j."currency" = ${scope.currency}
             GROUP BY 1, 2)
        SELECT "sourceId", sum("before")::text AS "before", sum("after")::text AS "after", sum("costBefore")::text AS "costBefore", sum("costAfter")::text AS "costAfter",
               (count(*) FILTER (WHERE "before" + "after" <> 0))::int AS "accounts"
          FROM "onAccount" GROUP BY 1 HAVING bool_or("after" <> 0 OR "costAfter" <> 0)`;
    return rows.map((r) => ({ sourceId: r.sourceId, beforeMinor: BigInt(r.before), afterMinor: BigInt(r.after), accounts: r.accounts, toCost: { beforeMinor: BigInt(r.costBefore), afterMinor: BigInt(r.costAfter) } }));
}

/**
 * The bills posted in the months named whose tax no month claims and that is
 * not in their cost, or that were moved there and then decided otherwise, or
 * taken out of every return. The amount is the sum over all of a code, left out
 * while part of it is not known. What a fixed asset already carries cannot be
 * put right here, so that is said and never waited for.
 */
async function billsLeftForCost(db: PrismaTx, scope: CloseScope, periodIds: string[], codes: { readonly left: string; readonly otherwise: string }): Promise<{ open: CloseBlocker[]; kept: CloseBlocker[] }> {
    const posted = new Map((await postedBillTaxInTx(db, scope, { periodIds })).filter((b) => b.standsMinor > BigInt(0) || b.move).map((b) => [b.billId, b]));
    const left: { ref: string | null; minor: bigint | null }[] = [];
    const otherwise: string[] = [];
    const inNoReturn = new Set([...posted.values()].filter((b) => b.move?.status === 'POSTED').map((b) => b.billId));
    for (const tax of await taxOfBills(db, scope, [...posted.keys()])) {
        const bill = posted.get(tax.entry.sourceId);
        if (!bill) continue;
        inNoReturn.delete(bill.billId);
        const standing = standingOfBillTax(bill, tax);
        if (standing.state === 'LEFT') left.push({ ref: tax.entry.documentNumber, minor: standing.leftMinor });
        if (standing.state === 'MOVED_OTHERWISE') otherwise.push(bill.billId);
    }
    otherwise.push(...inNoReturn);
    const byAssets = await taxKeptByAssetsInTx(db, scope, otherwise);
    const numbers = new Map(otherwise.length === 0 ? [] : (await db.erpSupplierBill.findMany({
        where: { tenantId: scope.tenantId, id: { in: otherwise } }, take: otherwise.length, select: { id: true, billNumber: true },
    })).map((b) => [b.id, b.billNumber]));
    const refs = (kept: boolean) => otherwise.filter((id) => byAssets.has(id) === kept).map((id) => numbers.get(id) ?? null).sort();
    const sum = left.reduce<bigint | null>((total, l) => (total === null || l.minor === null ? null : total + l.minor), BigInt(0));
    return {
        open: [
            ...blockersOf(codes.left, left.map((l) => l.ref)).map((b) => (sum === null ? b : { ...b, amountMinor: sum.toString() })),
            ...blockersOf(codes.otherwise, refs(false)),
        ],
        kept: blockersOf('VAT_COST_IN_ASSET', refs(true)),
    };
}

/** December's view of every bill of its year. */
async function yearLeftForCost(db: PrismaTx, scope: CloseScope) {
    const { tenantId, bookId, periodCode } = scope;
    const year = await db.erpFiscalPeriod.findMany({ where: { tenantId, bookId, periodCode: { gte: `${periodCode.slice(0, 4)}-01`, lte: periodCode } }, orderBy: { periodCode: 'asc' }, take: 12, select: { id: true } });
    return billsLeftForCost(db, scope, year.map((p) => p.id), { left: 'VAT_YEAR_NOT_IN_COST', otherwise: 'VAT_YEAR_COST_CHANGED' });
}

/** What entries to a bill's cost put on the month's VAT accounts, a debit positive. */
async function movedToCostMinor(db: PrismaTx, scope: CloseScope): Promise<bigint> {
    const own = { sourceSystem: ERP_BILL_TAX_SOURCE_SYSTEM };
    const sums = await db.erpJournalLine.aggregate({
        where: {
            tenantId: scope.tenantId, account: { controlKind: 'VAT' },
            journal: { bookId: scope.bookId, periodId: scope.periodId, status: 'POSTED', currency: scope.currency, OR: [{ source: { is: own } }, { reverses: { is: { source: { is: own } } } }] },
        },
        _sum: { debitMinor: true, creditMinor: true },
    });
    return BigInt(sums._sum.debitMinor ?? 0) - BigInt(sums._sum.creditMinor ?? 0);
}

/**
 * What the month's own bills, claimed straight in a later month, put on its
 * VAT accounts after its return was prepared, and what any bill's entry to cost
 * did. `claimedLaterMinor` holds the rule; here each bill meets what the later
 * month claims of it. A bill a second person moved is already taken whole.
 */
async function claimedLater(db: PrismaTx, scope: CloseScope, preparedAt: Date, movedBillsMinor: bigint, movedBills: readonly string[]): Promise<bigint> {
    const bills = (await billsOnVat(db, scope, preparedAt)).filter((b) => !movedBills.includes(b.sourceId));
    const claims = new Map((await taxOfBills(db, scope, bills.map((b) => b.sourceId))).map(({ entry: e, creditMinor, taxMinor }): [string, LateBill['claim']] => {
        const straight = e.originPeriodCode === scope.periodCode && e.periodCode > scope.periodCode && e.correctionBasis !== 'DISCOVERY_PERIOD';
        // Before the year's coefficient is known nothing of a partial credit is claimed.
        return [e.sourceId, straight && taxMinor !== null ? { creditMinor: creditMinor ?? BigInt(0), taxMinor } : 'OTHER'];
    }));
    return claimedLaterMinor(bills.map((b) => ({ ...b, claim: claims.get(b.sourceId) ?? 'NONE' })), movedBillsMinor);
}

export async function readVatInTx(db: PrismaTx, scope: CloseScope): Promise<CloseSourceReading> {
    const { tenantId, bookId, periodCode, currency } = scope;
    const accounts = scope.ledger.filter((l) => l.controlKind === 'VAT' && l.currency === currency);
    const movement = accounts.reduce((sum, l) => sum + l.monthDebitMinor - l.monthCreditMinor, BigInt(0));
    const registered = await registeredInMonth(db, scope);
    const year = isYearEndPeriod(periodCode) ? await yearLeftForCost(db, scope) : null;
    if (!registered) {
        // A bill of the months before may still put its tax in its cost here.
        const strange = movement !== BigInt(0) && movement !== await movedToCostMinor(db, scope);
        const blockers: CloseBlocker[] = [...(strange ? [{ code: 'VAT_NOT_REGISTERED' }] : []), ...(year?.open ?? [])];
        const reading = closeReading('VAT', movement !== BigInt(0) || blockers.length > 0, [], blockers, { registered, movement: movement.toString() });
        return withWarnings(reading, year?.kept ?? []);
    }
    if (!rulesetForPeriod(periodCode)) {
        return closeReading('VAT', true, [], [{ code: 'VAT_RULES_MISSING' }], { registered, movement: movement.toString() });
    }
    const counts = await periodCountsInTx(db, tenantId, bookId, periodCode);
    const undecided = counts.unresolved.length + counts.held.length + counts.blocked.length;
    const latest = await db.erpTaxPackage.findFirst({
        where: { tenantId, bookId, periodCode, taxService: 'VAT_RETURN', packageStatus: { notIn: ['WITHDRAWN', 'INVALIDATED'] } },
        orderBy: { revision: 'desc' }, select: { id: true, revision: true, packageStatus: true, bridgeJson: true, manifestHash: true, sourceCutoffAt: true },
    });
    const frozen = latest !== null && (FROZEN_PACKAGE_STATUSES as readonly string[]).includes(latest.packageStatus);
    const blockers: CloseBlocker[] = [];
    if (undecided > 0) blockers.push({ code: 'VAT_UNDECIDED', count: undecided });
    if (!latest) blockers.push({ code: 'VAT_RETURN_MISSING' });
    else if (latest.packageStatus === 'REJECTED') blockers.push({ code: 'VAT_RETURN_REJECTED', ref: String(latest.revision) });
    else if (!frozen) blockers.push({ code: 'VAT_RETURN_NOT_APPROVED', ref: String(latest.revision) });
    // A document still to decide is named above; once it is, the return has to say it too.
    if (latest && frozen && undecided === 0 && (await packagesOffTheirMonthInTx(db, tenantId, [latest.id])).size > 0) blockers.push({ code: 'VAT_RETURN_OUTDATED', ref: String(latest.revision) });
    blockers.push(...(year?.open ?? []));
    const moved = await movedElsewhere(db, scope);
    const figures: CloseFigure[] = [];
    if (latest && frozen) {
        // The bridge keeps credits less debits; a figure here is a debit positive.
        const reconciled = -BigInt((latest.bridgeJson as { ledgerMinor?: number } | null)?.ledgerMinor ?? 0);
        const movedSales = await movedMinor(db, scope, latest.sourceCutoffAt, [ERP_SALES_SOURCE_SYSTEM], moved.sales);
        const movedBills = await movedMinor(db, scope, latest.sourceCutoffAt, [ERP_BILLS_SOURCE_SYSTEM, ERP_BILL_TAX_SOURCE_SYSTEM], moved.bills);
        figures.push(closeFigure('VAT_MOVEMENT', currency, movement, reconciled + movedSales + movedBills + await claimedLater(db, scope, latest.sourceCutoffAt, movedBills, moved.bills)));
    }
    const reading = closeReading('VAT', true, figures, blockers, {
        // A return moving from approved to filed says nothing new about the month.
        registered, movement: movement.toString(), package: latest ? [latest.revision, frozen ? 'FROZEN' : latest.packageStatus, latest.manifestHash] : null,
        outdated: blockers.some((b) => b.code === 'VAT_RETURN_OUTDATED'), undecided: [counts.unresolved.map((u) => u.id), counts.held, counts.blocked.map((b) => b.id)],
    });
    const month = year ? { open: [], kept: year.kept } : await billsLeftForCost(db, scope, [scope.periodId], { left: 'VAT_NOT_CLAIMED', otherwise: 'VAT_COST_CHANGED' });
    return withWarnings(reading, [...month.open, ...month.kept, ...await viesWarningsInTx(db, scope, periodCode)]);
}
