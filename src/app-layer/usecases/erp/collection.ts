/**
 * Who owes the company what, and since when (Inflect Business P31): a book's
 * receivables by age, each overdue one with its days late, the reminders that
 * went out, an open dispute, and what Търговски закон, чл. 309а lets a
 * business claim for a late payment from another business.
 *
 * The interest and the collection cost are INFORMATION. They are worked out
 * on every reading from the items, their payments and the rates, and stored
 * nowhere: nothing here posts them, puts them on an invoice or claims them.
 * Whether they are outside VAT is a question for the accountant.
 *
 * A payment counts from the day it reached the books (its entry day) or the
 * day it was matched, whichever is earlier, so a payment matched late does
 * not earn interest for the days nobody matched it.
 *
 * @module usecases/erp/collection
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { minorAsText } from '@/lib/erp/ledger';
import {
    collectionCostMinor, halfYearsWithoutRate, lateInterest, type LateInterest, type LateInterestOutcome, type LateInterestRate,
} from '@/lib/erp/late-interest';
import { agingBucket, agingRows, daysBetween, ERP_AGING_BUCKETS, reminderStageFor, type ErpAgingBucket } from '@/lib/erp/open-items';
import { lateInterestRatesInTx } from './late-interest-rates';
import { keptItems, readOpenItemsBook, type KeptItem } from './open-items';
import { assertErp, holdsErpKey, isErpPerson, isErpRecordId } from './policy';
import { sofiaDay } from './tax-support';

/** The most overdue items one reading lists; `truncated` says more wait. */
export const ERP_COLLECTION_MAX = 200;
/** The most payments of the listed items one reading takes. */
const PAYMENTS_MAX = 20_000;
/** The most reminders one item's history shows. */
const REMINDERS_MAX = 50;

/** The bands a receivable past its due day can be in. */
export const ERP_OVERDUE_BANDS = ['DAYS_1_30', 'DAYS_31_60', 'DAYS_61_90', 'OVER_90'] as const satisfies readonly ErpAgingBucket[];
export type ErpOverdueBand = (typeof ERP_OVERDUE_BANDS)[number];

/** Why a late receivable has a figure or has none. */
export type ErpLateChargeOutcome = LateInterestOutcome | 'NOT_A_BUSINESS' | 'NO_DUE_DAY';

export interface ErpLateCharge {
    outcome: ErpLateChargeOutcome;
    interest: LateInterest | null;
    costMinor: number | null;
}

export interface CollectionCustomer {
    id: string;
    number: number;
    name: string;
    business: boolean;
}

/** The customers of these ids. */
export async function collectionCustomersInTx(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Map<string, CollectionCustomer>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await db.erpCustomer.findMany({
        where: { tenantId: ctx.tenantId, id: { in: unique } }, take: unique.length,
        select: { id: true, customerNumber: true, legalName: true, partyKind: true },
    });
    return new Map(rows.map((c) => [c.id, { id: c.id, number: c.customerNumber, name: c.legalName, business: c.partyKind === 'COMPANY' }]));
}

/**
 * What each receivable's own document is for, by journal, where the document is
 * in another currency than the books. The books hold the debt in euro; the
 * customer knows it by the amount on the invoice.
 */
export async function documentAmountsInTx(db: PrismaTx, ctx: RequestContext, items: readonly KeptItem[]): Promise<Map<string, { amountMinor: number; currency: string }>> {
    const currencyOf = new Map(items.map((i) => [i.journalId, i.currency]));
    if (currencyOf.size === 0) return new Map();
    const rows = await db.erpSalesDocument.findMany({
        where: { tenantId: ctx.tenantId, journalId: { in: [...currencyOf.keys()] }, eurRate: { not: null } }, take: currencyOf.size,
        select: { journalId: true, grossMinor: true, currency: true },
    });
    return new Map(rows.flatMap((d) => (d.journalId !== null && d.currency !== currencyOf.get(d.journalId) ? [[d.journalId, { amountMinor: d.grossMinor, currency: d.currency }] as const] : [])));
}

/** What the law lets a business claim on each of these receivables, as of a day. */
export async function lateChargesInTx(
    db: PrismaTx, ctx: RequestContext, bookId: string, items: readonly KeptItem[], customers: ReadonlyMap<string, CollectionCustomer>,
    rates: readonly LateInterestRate[], asOfDay: string,
): Promise<Map<string, ErpLateCharge>> {
    const asked = items.filter((i) => i.dueDay !== null && customers.get(i.counterpartyId)?.business);
    const allocations = asked.length === 0 ? [] : await db.erpAllocation.findMany({
        where: { tenantId: ctx.tenantId, bookId, debitItemId: { in: asked.map((i) => i.id) }, reversedAt: null, allocationDay: { lte: dayAsDate(asOfDay) } },
        orderBy: { id: 'asc' }, take: PAYMENTS_MAX + 1, select: { debitItemId: true, creditItemId: true, amountMinor: true, allocationDay: true },
    });
    if (allocations.length > PAYMENTS_MAX) {
        throw badRequest('Too many payments for one reading; name a customer.', { reason: 'ERP_REPORT_TOO_LARGE' });
    }
    const creditIds = [...new Set(allocations.map((a) => a.creditItemId))];
    const credits = new Map((creditIds.length === 0 ? [] : await db.erpOpenItem.findMany({
        where: { tenantId: ctx.tenantId, id: { in: creditIds } }, take: creditIds.length, select: { id: true, entryDate: true },
    })).map((c) => [c.id, dateAsDay(c.entryDate)]));
    const payments = new Map<string, { day: string; amountMinor: number }[]>();
    for (const a of allocations) {
        const matched = dateAsDay(a.allocationDay);
        const arrived = credits.get(a.creditItemId) ?? matched;
        const list = payments.get(a.debitItemId) ?? [];
        list.push({ day: arrived < matched ? arrived : matched, amountMinor: a.amountMinor });
        payments.set(a.debitItemId, list);
    }
    return new Map(items.map((i): [string, ErpLateCharge] => {
        if (i.dueDay === null) return [i.id, { outcome: 'NO_DUE_DAY', interest: null, costMinor: null }];
        if (!customers.get(i.counterpartyId)?.business) return [i.id, { outcome: 'NOT_A_BUSINESS', interest: null, costMinor: null }];
        const interest = lateInterest({ owedMinor: i.signedMinor, payments: payments.get(i.id) ?? [], currency: i.currency, dueDay: i.dueDay, asOfDay, rates });
        return [i.id, { outcome: interest.outcome, interest, costMinor: collectionCostMinor(interest) }];
    }));
}

/** The day a reading is as of: today in Sofia unless another is named, never a day to come. */
export function cleanCollectionDay(value: string | undefined, now: Date): string {
    const today = sofiaDay(now);
    if (value === undefined) return today;
    if (!isCalendarDay(value)) throw badRequest('A day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'asOfDay' });
    if (value > today) throw badRequest('What is owed is read as of today or an earlier day.', { reason: 'ERP_FIELD_INVALID', field: 'asOfDay' });
    return value;
}

const moneyOrNull = (minor: number | null) => (minor === null ? null : minorAsText(minor));

function chargeView(charge: ErpLateCharge) {
    return {
        outcome: charge.outcome,
        interest: moneyOrNull(charge.interest?.totalMinor ?? null),
        cost: moneyOrNull(charge.costMinor),
        missingHalfYears: charge.interest?.missingHalfYears ?? [],
    };
}

const REMINDER_SELECT = {
    id: true, openItemId: true, reminderStage: true, deliveryStatus: true, withdrawnReason: true, outstandingMinor: true, currency: true, asOfDay: true, deliveredAt: true,
    createdAt: true, reviewedByUserId: true, lateInterestMinor: true, collectionCostMinor: true,
} as const;

export interface ErpCollectionQuery {
    asOfDay?: string;
    customerId?: string;
    band?: string;
}

/** A book's receivables by age, and the overdue ones one by one, longest first. */
export async function getErpCollection(ctx: RequestContext, bookId: string, query: ErpCollectionQuery, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const asOfDay = cleanCollectionDay(query.asOfDay, now);
    if (query.customerId !== undefined && !isErpRecordId(query.customerId)) throw badRequest('Unknown customer.', { reason: 'ERP_FIELD_INVALID', field: 'customerId' });
    if (query.band !== undefined && !(ERP_OVERDUE_BANDS as readonly string[]).includes(query.band)) throw badRequest('Unknown band.', { reason: 'ERP_FIELD_INVALID', field: 'band' });
    return runInTenantContext(ctx, async (db) => {
        await readOpenItemsBook(db, ctx, bookId);
        const items = (await keptItems(db, ctx, bookId, 'CUSTOMER', asOfDay)).filter((i) => i.owedMinor !== 0);
        const mine = query.customerId === undefined ? items : items.filter((i) => i.counterpartyId === query.customerId);
        const aging = agingRows(mine.map((i) => ({
            counterpartyId: i.counterpartyId, currency: i.currency, owedMinor: i.owedMinor, disputedMinor: i.disputedMinor, bucketDay: i.dueDay ?? i.entryDay,
        })), asOfDay);
        const late = mine.filter((i) => i.dueDay !== null && i.owedMinor > 0 && i.dueDay < asOfDay);
        const inBand = late
            .filter((i) => query.band === undefined || agingBucket(i.owedMinor, i.dueDay as string, asOfDay) === query.band)
            .sort((a, b) => ((a.dueDay as string) < (b.dueDay as string) ? -1 : (a.dueDay as string) > (b.dueDay as string) ? 1 : a.id < b.id ? -1 : 1));
        const shown = inBand.slice(0, ERP_COLLECTION_MAX);
        const customers = await collectionCustomersInTx(db, ctx, items.map((i) => i.counterpartyId));
        const rates = await lateInterestRatesInTx(db, ctx);
        const charges = await lateChargesInTx(db, ctx, bookId, shown, customers, rates, asOfDay);
        // One per item and stage at most, withdrawn ones apart.
        const reminders = shown.length === 0 ? [] : await db.erpDueReminder.findMany({
            where: { tenantId: ctx.tenantId, openItemId: { in: shown.map((i) => i.id) }, deliveryStatus: { not: 'WITHDRAWN' } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: shown.length * 3, select: REMINDER_SELECT,
        });
        const lastOf = new Map<string, (typeof reminders)[number]>();
        for (const r of reminders) if (!lastOf.has(r.openItemId)) lastOf.set(r.openItemId, r);

        const totals = new Map<string, { buckets: Record<ErpAgingBucket, number>; disputedMinor: number; totalMinor: number }>();
        for (const row of aging) {
            const t = totals.get(row.currency) ?? { buckets: { NOT_DUE: 0, DAYS_1_30: 0, DAYS_31_60: 0, DAYS_61_90: 0, OVER_90: 0, UNAPPLIED_CREDIT: 0 }, disputedMinor: 0, totalMinor: 0 };
            for (const b of ERP_AGING_BUCKETS) t.buckets[b] += row.buckets[b];
            t.disputedMinor += row.disputedMinor;
            t.totalMinor += row.totalMinor;
            totals.set(row.currency, t);
        }
        const asText = (b: Record<ErpAgingBucket, number>) => Object.fromEntries(ERP_AGING_BUCKETS.map((k) => [k, minorAsText(b[k])])) as Record<ErpAgingBucket, string>;
        return {
            bookId, asOfDay,
            totals: [...totals.entries()].sort(([a], [b]) => (a === b ? 0 : a === 'EUR' ? -1 : b === 'EUR' ? 1 : a < b ? -1 : 1)).map(([currency, t]) => ({
                currency, buckets: asText(t.buckets), disputed: minorAsText(t.disputedMinor), total: minorAsText(t.totalMinor),
            })),
            byCustomer: aging.map((r) => ({
                customerId: r.counterpartyId, currency: r.currency, buckets: asText(r.buckets), disputed: minorAsText(r.disputedMinor), total: minorAsText(r.totalMinor),
            })),
            customers: [...customers.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.number - b.number)),
            items: shown.map((i) => {
                const last = lastOf.get(i.id);
                return {
                    id: i.id, documentRef: i.documentRef, customerId: i.counterpartyId, dueDay: i.dueDay as string, daysLate: daysBetween(i.dueDay as string, asOfDay),
                    band: agingBucket(i.owedMinor, i.dueDay as string, asOfDay) as ErpOverdueBand, currency: i.currency, owed: minorAsText(i.owedMinor),
                    disputed: minorAsText(i.disputedMinor), openDisputeId: i.openDisputeId, stage: reminderStageFor(i.dueDay as string, asOfDay),
                    lastReminder: last ? { stage: last.reminderStage, status: last.deliveryStatus, at: last.deliveredAt ?? last.createdAt } : null,
                    charge: chargeView(charges.get(i.id) as ErpLateCharge),
                };
            }),
            overdueCount: inBand.length,
            truncated: inBand.length > shown.length,
            /** Owed, but on no document with a due day: aged from the entry day, never reminded, no interest. */
            withoutDueDay: mine.filter((i) => i.dueDay === null && i.owedMinor > 0).length,
            halfYearsWithoutRate: halfYearsWithoutRate(rates, asOfDay),
            can: { remind: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage'), recordRate: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
        };
    });
}

/** One receivable: how its interest was worked out, half-year by half-year, and every reminder about it. */
export async function getErpCollectionItem(ctx: RequestContext, openItemId: string, query: { asOfDay?: string } = {}, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpOpenItem', openItemId);
    if (!isErpRecordId(openItemId)) throw notFound('Open item not found.');
    const asOfDay = cleanCollectionDay(query.asOfDay, now);
    return runInTenantContext(ctx, async (db) => {
        const row = await db.erpOpenItem.findFirst({ where: { id: openItemId, tenantId: ctx.tenantId, counterpartyKind: 'CUSTOMER' }, select: { bookId: true } });
        if (!row) throw notFound('Open item not found.');
        const [item] = await keptItems(db, ctx, row.bookId, 'CUSTOMER', asOfDay, { ids: [openItemId] });
        if (!item) throw notFound('Open item not found.');
        const customers = await collectionCustomersInTx(db, ctx, [item.counterpartyId]);
        const rates = await lateInterestRatesInTx(db, ctx);
        const charge = (await lateChargesInTx(db, ctx, row.bookId, [item], customers, rates, asOfDay)).get(item.id) as ErpLateCharge;
        const reminders = await db.erpDueReminder.findMany({
            where: { tenantId: ctx.tenantId, openItemId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: REMINDERS_MAX, select: REMINDER_SELECT,
        });
        const original = (await documentAmountsInTx(db, ctx, [item])).get(item.journalId);
        const dispute = item.openDisputeId === null ? null : await db.erpOpenItemDispute.findFirst({
            where: { tenantId: ctx.tenantId, id: item.openDisputeId }, select: { id: true, amountMinor: true, disputeCode: true, raisedAt: true, version: true },
        });
        return {
            id: item.id, bookId: row.bookId, asOfDay, documentRef: item.documentRef, customer: customers.get(item.counterpartyId) ?? null,
            entryDay: item.entryDay, dueDay: item.dueDay, daysLate: item.dueDay === null || item.owedMinor <= 0 ? 0 : Math.max(0, daysBetween(item.dueDay, asOfDay)),
            currency: item.currency, amount: minorAsText(item.signedMinor), owed: minorAsText(item.owedMinor),
            /** The invoice's own amount, when it is in another currency than the books. */
            original: original ? { amount: minorAsText(original.amountMinor), currency: original.currency } : null,
            dispute: dispute ? { id: dispute.id, amount: minorAsText(dispute.amountMinor), code: dispute.disputeCode, raisedAt: dispute.raisedAt, version: dispute.version } : null,
            charge: {
                ...chargeView(charge),
                daysNotCalculated: charge.interest?.daysNotCalculated ?? 0,
                segments: (charge.interest?.segments ?? []).map((s) => ({
                    halfYear: s.halfYear, fromDay: s.fromDay, toDay: s.toDay, days: s.days, mainRate: s.mainRate, yearlyRate: s.yearlyRate, source: s.source,
                    amount: minorAsText(s.amountMinor), parts: s.parts.map((p) => ({ fromDay: p.fromDay, toDay: p.toDay, days: p.days, owed: minorAsText(p.owedMinor) })),
                })),
            },
            reminders: reminders.map((r) => ({
                id: r.id, stage: r.reminderStage, status: r.deliveryStatus, withdrawnReason: r.withdrawnReason, amount: minorAsText(r.outstandingMinor), currency: r.currency,
                asOfDay: dateAsDay(r.asOfDay), at: r.deliveredAt ?? r.createdAt, reviewedByUserId: r.reviewedByUserId,
                interest: moneyOrNull(r.lateInterestMinor), cost: moneyOrNull(r.collectionCostMinor),
            })),
            can: { dispute: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
        };
    });
}
