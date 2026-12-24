/**
 * Open items kept: allocations, aging, statements, due reminders and
 * disputes (Inflect Business P16.3b).
 *
 * The open items are P15's, written once from posted receivable and payable
 * lines. This module never changes them or the ledger: it records what
 * matches what (`ErpAllocation`), what a counterparty disputes
 * (`ErpOpenItemDispute`) and which reminders went out (`ErpDueReminder`),
 * and reads them back as aging and statements.
 *
 * - An allocation matches a debit and a credit item of one counterparty on
 *   one control account, partially if need be. The database holds that an
 *   item is never allocated beyond its amount, counted under the book's
 *   lock. It is reversed with a closed code, never deleted, which reopens
 *   both items. P20 reuses the same record for a receipt.
 * - A dispute takes an amount of an item apart: aging shows it in its own
 *   column and no reminder goes out for the item while it is open. It moves
 *   no ledger amount; a credit note corrects the ledger.
 * - A reminder is written once per item and stage and delivered only to the
 *   in-process test sink: real delivery is off (`lib/erp/reminder-sink.ts`).
 *
 * The due day of an item is its document's: the sales document or supplier
 * bill whose billing journal wrote it (P16.3a). An item with no document
 * (an opening balance, a manual source) ages from its entry day and gets no
 * reminder.
 *
 * Reads take `erp.view`; every write is a person's (`accounting_manage`).
 *
 * @module usecases/erp/open-items
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { minorAsText, parseAmountMinor } from '@/lib/erp/ledger';
import {
    agingRows,
    disputedPart,
    ERP_AGING_BUCKETS,
    ERP_ALLOCATION_REVERSAL_CODES,
    ERP_DISPUTE_CODES,
    ERP_DISPUTE_RESOLUTIONS,
    openSignedMinor,
    owedMinor,
    reminderStageFor,
    reminderWithdrawalReason,
    type ErpCounterparty,
} from '@/lib/erp/open-items';
import { deliverToTestSink } from '@/lib/erp/reminder-sink';
import { assertErpEffectsOpenInTx } from './cutover/authority';
import { journalTriggerReason } from './journals';
import { ERP_SALES_SOURCE_SYSTEM } from './sales-documents';
import { ERP_BILLS_SOURCE_SYSTEM } from './document-posting';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, isErpRecordId } from './policy';

/** The most open items one read considers; more is refused, never cut. */
export const ERP_OPEN_ITEMS_MAX = 2000;

/** The source of an allocation a bank match made (P20.3). */
export const ERP_BANK_ALLOCATION_SOURCE = 'BANK';

/** The most reminders one run writes. */
export const ERP_REMINDERS_PER_RUN = 200;

function invalid(field: string, message: string): never {
    throw badRequest(message, { reason: 'ERP_FIELD_INVALID', field });
}

function audit(event: string, details: Record<string, unknown>): Record<string, unknown> {
    return { category: 'custom', event, ...details };
}

async function lockBook(db: PrismaTx, bookId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-book:${bookId}`);
}

async function readBook(db: PrismaTx, ctx: RequestContext, bookId: string) {
    if (!isErpRecordId(bookId)) throw notFound('Book not found.');
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { id: true } });
    if (!book) throw notFound('Book not found.');
    return book;
}

function cleanCounterparty(raw: unknown): ErpCounterparty {
    if (raw !== 'CUSTOMER' && raw !== 'SUPPLIER') invalid('counterparty', 'The counterparty is CUSTOMER or SUPPLIER.');
    return raw;
}

function cleanDay(field: string, raw: unknown): string {
    if (!isCalendarDay(raw)) invalid(field, 'A day is YYYY-MM-DD.');
    return raw;
}

function cleanAmount(raw: unknown): number {
    const minor = parseAmountMinor(raw);
    if (minor === null || minor <= 0) invalid('amount', 'An amount is a positive decimal with at most two places.');
    return minor;
}

/** A trigger's refusal as the caller's error, else the error itself. */
function rethrowGuard(err: unknown): never {
    const reason = journalTriggerReason(err);
    if (reason === 'ERP_ALLOCATION_EXCEEDS') {
        throw new ConflictError('That is more than is left open on an item.', { reason });
    }
    if (reason === 'ERP_ALLOCATION_INVALID') {
        throw badRequest('Those items cannot be matched.', { reason });
    }
    if (reason === 'ERP_ALLOCATION_FIXED' || reason === 'ERP_DISPUTE_FIXED') {
        throw new ConflictError('That record was already decided.', { reason });
    }
    if (reason === 'ERP_DISPUTE_INVALID') {
        throw badRequest('That dispute does not fit the item.', { reason });
    }
    throw err;
}

// ─── Reading open items ───────────────────────────────────────────────────

interface ItemRow {
    id: string;
    journalId: string;
    accountId: string;
    counterpartyKind: ErpCounterparty;
    customerId: string | null;
    supplierId: string | null;
    documentRef: string | null;
    signedMinor: number;
    currency: string;
    entryDate: Date;
}

const ITEM_SELECT = {
    id: true, journalId: true, accountId: true, counterpartyKind: true, customerId: true, supplierId: true,
    documentRef: true, signedMinor: true, currency: true, entryDate: true,
} as const;

export interface KeptItem {
    id: string;
    journalId: string;
    accountId: string;
    counterparty: ErpCounterparty;
    counterpartyId: string;
    documentRef: string | null;
    entryDay: string;
    dueDay: string | null;
    currency: string;
    signedMinor: number;
    allocatedMinor: number;
    openSignedMinor: number;
    owedMinor: number;
    disputedMinor: number;
    openDisputeId: string | null;
}

/** The due days of the documents whose billing journals wrote these items. */
export async function dueDaysOf(db: PrismaTx, ctx: RequestContext, journalIds: readonly string[]): Promise<Map<string, string | null>> {
    const due = new Map<string, string | null>();
    if (journalIds.length === 0) return due;
    const sources = await db.erpSourceEvent.findMany({
        where: { tenantId: ctx.tenantId, journalId: { in: [...journalIds] }, sourceSystem: { in: [ERP_SALES_SOURCE_SYSTEM, ERP_BILLS_SOURCE_SYSTEM] } },
        select: { journalId: true, sourceSystem: true, sourceId: true },
        take: journalIds.length,
    });
    const salesIds = sources.filter((s) => s.sourceSystem === ERP_SALES_SOURCE_SYSTEM).map((s) => s.sourceId);
    const billIds = sources.filter((s) => s.sourceSystem === ERP_BILLS_SOURCE_SYSTEM).map((s) => s.sourceId);
    const [sales, bills] = await Promise.all([
        salesIds.length === 0 ? [] : db.erpSalesDocument.findMany({
            where: { tenantId: ctx.tenantId, id: { in: salesIds } }, select: { id: true, dueDay: true }, take: salesIds.length,
        }),
        billIds.length === 0 ? [] : db.erpSupplierBill.findMany({
            where: { tenantId: ctx.tenantId, id: { in: billIds } }, select: { id: true, dueDay: true }, take: billIds.length,
        }),
    ]);
    const byDoc = new Map<string, Date | null>([...sales, ...bills].map((d) => [d.id, d.dueDay]));
    for (const s of sources) {
        const d = byDoc.get(s.sourceId);
        due.set(s.journalId, d ? dateAsDay(d) : null);
    }
    return due;
}

/**
 * Items of a book with what is allocated and disputed as of a day. Only
 * allocations dated on or before the day count; an open dispute counts.
 */
async function keptItems(
    db: PrismaTx,
    ctx: RequestContext,
    bookId: string,
    counterparty: ErpCounterparty,
    asOfDay: string,
    extra: { counterpartyId?: string; fromDay?: string; ids?: readonly string[] } = {},
): Promise<KeptItem[]> {
    const rows = (await db.erpOpenItem.findMany({
        where: {
            tenantId: ctx.tenantId, bookId, counterpartyKind: counterparty,
            entryDate: { lte: dayAsDate(asOfDay), ...(extra.fromDay ? { gte: dayAsDate(extra.fromDay) } : {}) },
            ...(extra.counterpartyId ? (counterparty === 'CUSTOMER' ? { customerId: extra.counterpartyId } : { supplierId: extra.counterpartyId }) : {}),
            ...(extra.ids ? { id: { in: [...extra.ids] } } : {}),
        },
        select: ITEM_SELECT,
        orderBy: [{ entryDate: 'asc' }, { id: 'asc' }],
        take: ERP_OPEN_ITEMS_MAX + 1,
    })) as ItemRow[];
    if (rows.length > ERP_OPEN_ITEMS_MAX) {
        throw badRequest('Too many open items for one reading; name a counterparty.', { reason: 'ERP_REPORT_TOO_LARGE' });
    }
    const ids = rows.map((r) => r.id);
    const [debits, credits, disputes, due] = await Promise.all([
        db.erpAllocation.groupBy({
            by: ['debitItemId'],
            where: { tenantId: ctx.tenantId, bookId, debitItemId: { in: ids }, reversedAt: null, allocationDay: { lte: dayAsDate(asOfDay) } },
            _sum: { amountMinor: true }, orderBy: { debitItemId: 'asc' },
        }),
        db.erpAllocation.groupBy({
            by: ['creditItemId'],
            where: { tenantId: ctx.tenantId, bookId, creditItemId: { in: ids }, reversedAt: null, allocationDay: { lte: dayAsDate(asOfDay) } },
            _sum: { amountMinor: true }, orderBy: { creditItemId: 'asc' },
        }),
        db.erpOpenItemDispute.findMany({
            where: { tenantId: ctx.tenantId, bookId, openItemId: { in: ids }, disputeStatus: 'OPEN' },
            select: { id: true, openItemId: true, amountMinor: true },
            take: ids.length,
        }),
        dueDaysOf(db, ctx, [...new Set(rows.map((r) => r.journalId))]),
    ]);
    const allocated = new Map<string, number>();
    for (const d of debits) allocated.set(d.debitItemId, (allocated.get(d.debitItemId) ?? 0) + (d._sum.amountMinor ?? 0));
    for (const c of credits) allocated.set(c.creditItemId, (allocated.get(c.creditItemId) ?? 0) + (c._sum.amountMinor ?? 0));
    const disputeOf = new Map(disputes.map((d) => [d.openItemId, d]));
    return rows.map((r) => {
        const used = allocated.get(r.id) ?? 0;
        const open = openSignedMinor(r.signedMinor, used);
        const owed = owedMinor(counterparty, open);
        const dispute = disputeOf.get(r.id);
        return {
            id: r.id, journalId: r.journalId, accountId: r.accountId, counterparty,
            counterpartyId: (counterparty === 'CUSTOMER' ? r.customerId : r.supplierId) ?? '',
            documentRef: r.documentRef, entryDay: dateAsDay(r.entryDate), dueDay: due.get(r.journalId) ?? null,
            currency: r.currency, signedMinor: r.signedMinor, allocatedMinor: used, openSignedMinor: open, owedMinor: owed,
            disputedMinor: dispute ? disputedPart(owed, dispute.amountMinor) : 0, openDisputeId: dispute?.id ?? null,
        };
    });
}

function itemView(i: KeptItem) {
    return {
        id: i.id, journalId: i.journalId, accountId: i.accountId, counterparty: i.counterparty, counterpartyId: i.counterpartyId,
        documentRef: i.documentRef, entryDay: i.entryDay, dueDay: i.dueDay, currency: i.currency,
        amount: minorAsText(i.signedMinor), allocated: minorAsText(i.allocatedMinor), owed: minorAsText(i.owedMinor),
        disputed: minorAsText(i.disputedMinor), openDisputeId: i.openDisputeId, settled: i.openSignedMinor === 0,
    };
}

export interface ErpOpenItemsQuery {
    counterparty: string;
    counterpartyId?: string;
    asOfDay?: string;
    /** Include items fully allocated. */
    includeSettled?: boolean;
}

function todayDay(): string {
    return new Date().toISOString().slice(0, 10);
}

/** The open items of one side of the book as of a day. */
export async function listErpOpenItems(ctx: RequestContext, bookId: string, query: ErpOpenItemsQuery) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const counterparty = cleanCounterparty(query.counterparty);
    const asOfDay = query.asOfDay === undefined ? todayDay() : cleanDay('asOfDay', query.asOfDay);
    if (query.counterpartyId !== undefined && !isErpRecordId(query.counterpartyId)) invalid('counterpartyId', 'Unknown counterparty.');
    return runInTenantContext(ctx, async (db) => {
        await readBook(db, ctx, bookId);
        const items = await keptItems(db, ctx, bookId, counterparty, asOfDay, { counterpartyId: query.counterpartyId });
        const shown = query.includeSettled ? items : items.filter((i) => i.openSignedMinor !== 0);
        return { bookId, counterparty, asOfDay, items: shown.map(itemView) };
    });
}

/**
 * Aging of one side of the book as of a day, per counterparty and currency,
 * with disputed amounts in their own column. Totals are never converted.
 */
export async function getErpAging(ctx: RequestContext, bookId: string, query: { counterparty: string; asOfDay?: string }) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const counterparty = cleanCounterparty(query.counterparty);
    const asOfDay = query.asOfDay === undefined ? todayDay() : cleanDay('asOfDay', query.asOfDay);
    return runInTenantContext(ctx, async (db) => {
        await readBook(db, ctx, bookId);
        const items = await keptItems(db, ctx, bookId, counterparty, asOfDay);
        const rows = agingRows(items.map((i) => ({
            counterpartyId: i.counterpartyId, currency: i.currency, owedMinor: i.owedMinor,
            disputedMinor: i.disputedMinor, bucketDay: i.dueDay ?? i.entryDay,
        })), asOfDay);
        const totals = new Map<string, { buckets: Record<string, number>; disputedMinor: number; totalMinor: number }>();
        for (const r of rows) {
            const t = totals.get(r.currency) ?? { buckets: Object.fromEntries(ERP_AGING_BUCKETS.map((b) => [b, 0])), disputedMinor: 0, totalMinor: 0 };
            for (const b of ERP_AGING_BUCKETS) t.buckets[b] += r.buckets[b];
            t.disputedMinor += r.disputedMinor;
            t.totalMinor += r.totalMinor;
            totals.set(r.currency, t);
        }
        const text = (buckets: Record<string, number>) => Object.fromEntries(ERP_AGING_BUCKETS.map((b) => [b, minorAsText(buckets[b])]));
        return {
            bookId, counterparty, asOfDay, buckets: ERP_AGING_BUCKETS,
            rows: rows.map((r) => ({
                counterpartyId: r.counterpartyId, currency: r.currency, buckets: text(r.buckets),
                disputed: minorAsText(r.disputedMinor), total: minorAsText(r.totalMinor), totalMinor: r.totalMinor,
            })),
            totals: [...totals.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([currency, t]) => ({
                currency, buckets: text(t.buckets), disputed: minorAsText(t.disputedMinor), total: minorAsText(t.totalMinor), totalMinor: t.totalMinor,
            })),
        };
    });
}

/**
 * One counterparty's statement between two days: what it owed before, each
 * item in the window with what is allocated and disputed as of the last day,
 * the allocations made in the window, and what it owes at the end, per
 * currency.
 */
export async function getErpStatement(
    ctx: RequestContext,
    bookId: string,
    query: { counterparty: string; counterpartyId: string; fromDay: string; toDay: string },
) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const counterparty = cleanCounterparty(query.counterparty);
    if (!isErpRecordId(query.counterpartyId)) invalid('counterpartyId', 'Unknown counterparty.');
    const fromDay = cleanDay('fromDay', query.fromDay);
    const toDay = cleanDay('toDay', query.toDay);
    if (fromDay > toDay) invalid('fromDay', 'The first day comes after the last.');
    return runInTenantContext(ctx, async (db) => {
        await readBook(db, ctx, bookId);
        const items = await keptItems(db, ctx, bookId, counterparty, toDay, { counterpartyId: query.counterpartyId });
        const sign = counterparty === 'CUSTOMER' ? 1 : -1;
        const currencies = new Map<string, { opening: number; movement: number; closing: number; disputed: number }>();
        const lines: ReturnType<typeof itemView>[] = [];
        for (const i of items) {
            const c = currencies.get(i.currency) ?? { opening: 0, movement: 0, closing: 0, disputed: 0 };
            if (i.entryDay < fromDay) c.opening += sign * i.signedMinor;
            else {
                c.movement += sign * i.signedMinor;
                lines.push(itemView(i));
            }
            c.closing += i.owedMinor;
            c.disputed += i.disputedMinor;
            currencies.set(i.currency, c);
        }
        const itemIds = items.map((i) => i.id);
        const allocations = itemIds.length === 0 ? [] : await db.erpAllocation.findMany({
            where: {
                tenantId: ctx.tenantId, bookId,
                allocationDay: { gte: dayAsDate(fromDay), lte: dayAsDate(toDay) },
                OR: [{ debitItemId: { in: itemIds } }, { creditItemId: { in: itemIds } }],
            },
            select: { id: true, debitItemId: true, creditItemId: true, amountMinor: true, currency: true, allocationDay: true, reversedAt: true, reversalCode: true },
            orderBy: [{ allocationDay: 'asc' }, { id: 'asc' }],
            take: ERP_OPEN_ITEMS_MAX + 1,
        });
        if (allocations.length > ERP_OPEN_ITEMS_MAX) {
            throw badRequest('Too many allocations for one statement; choose a shorter period.', { reason: 'ERP_REPORT_TOO_LARGE' });
        }
        return {
            bookId, counterparty, counterpartyId: query.counterpartyId, fromDay, toDay,
            balances: [...currencies.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([currency, c]) => ({
                currency, opening: minorAsText(c.opening), movement: minorAsText(c.movement),
                // What is owed at the end: the opening and the movement, less
                // what was settled by allocations (the open amount).
                closingBalance: minorAsText(c.opening + c.movement), owed: minorAsText(c.closing), disputed: minorAsText(c.disputed),
            })),
            lines,
            allocations: allocations.map((a) => ({
                id: a.id, debitItemId: a.debitItemId, creditItemId: a.creditItemId, amount: minorAsText(a.amountMinor), currency: a.currency,
                allocationDay: dateAsDay(a.allocationDay), reversed: a.reversedAt !== null, reversalCode: a.reversalCode,
            })),
        };
    });
}

// ─── Allocations ──────────────────────────────────────────────────────────

const ALLOCATION_SELECT = {
    id: true, bookId: true, debitItemId: true, creditItemId: true, accountId: true, amountMinor: true, currency: true,
    allocationDay: true, allocationSource: true, createdByUserId: true, createdAt: true, reversedAt: true,
    reversedByUserId: true, reversalCode: true, version: true, commandHash: true,
} as const;

type AllocationRow = {
    id: string; bookId: string; debitItemId: string; creditItemId: string; accountId: string; amountMinor: number; currency: string;
    allocationDay: Date; allocationSource: string; createdByUserId: string | null; createdAt: Date; reversedAt: Date | null;
    reversedByUserId: string | null; reversalCode: string | null; version: number; commandHash: string;
};

function allocationView(a: AllocationRow) {
    return {
        id: a.id, bookId: a.bookId, debitItemId: a.debitItemId, creditItemId: a.creditItemId, accountId: a.accountId,
        amount: minorAsText(a.amountMinor), currency: a.currency, allocationDay: dateAsDay(a.allocationDay), source: a.allocationSource,
        createdByUserId: a.createdByUserId, createdAt: a.createdAt.toISOString(), reversed: a.reversedAt !== null,
        reversedAt: a.reversedAt?.toISOString() ?? null, reversedByUserId: a.reversedByUserId, reversalCode: a.reversalCode, version: a.version,
    };
}

export interface ErpAllocationInput {
    debitItemId: string;
    creditItemId: string;
    amount: string;
    allocationDay: string;
    commandId: string;
}

/**
 * Match an amount between a debit and a credit item of one counterparty on
 * one control account. The same command again returns the allocation; the
 * command id with another request is 409 `ERP_COMMAND_REUSED`.
 */
export async function allocateErpOpenItems(ctx: RequestContext, bookId: string, input: ErpAllocationInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const commandId = assertErpCommandId(input.commandId);
    if (!isErpRecordId(input.debitItemId)) invalid('debitItemId', 'Unknown open item.');
    if (!isErpRecordId(input.creditItemId)) invalid('creditItemId', 'Unknown open item.');
    if (input.debitItemId === input.creditItemId) invalid('creditItemId', 'An item is not matched with itself.');
    const amountMinor = cleanAmount(input.amount);
    const allocationDay = cleanDay('allocationDay', input.allocationDay);
    const commandHash = erpFingerprint({ bookId, debitItemId: input.debitItemId, creditItemId: input.creditItemId, amountMinor, allocationDay });

    const result = await runInTenantContext(ctx, async (db) => {
        await readBook(db, ctx, bookId);
        await lockBook(db, bookId);
        const prior = await db.erpAllocation.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: ALLOCATION_SELECT });
        if (prior) {
            if (prior.commandHash !== commandHash) {
                throw new ConflictError('This command id was used for another allocation.', { reason: 'ERP_COMMAND_REUSED' });
            }
            return { row: prior as AllocationRow, replayed: true };
        }
        const pair = await db.erpOpenItem.findMany({
            where: { tenantId: ctx.tenantId, bookId, id: { in: [input.debitItemId, input.creditItemId] } },
            select: { id: true, accountId: true, currency: true }, take: 2,
        });
        const debit = pair.find((p) => p.id === input.debitItemId);
        const credit = pair.find((p) => p.id === input.creditItemId);
        if (!debit || !credit) throw notFound('Open item not found.');
        try {
            const row = await db.erpAllocation.create({
                data: {
                    tenantId: ctx.tenantId, bookId, debitItemId: debit.id, creditItemId: credit.id, accountId: debit.accountId,
                    amountMinor, currency: debit.currency, allocationDay: dayAsDate(allocationDay), allocationSource: 'MANUAL',
                    createdByUserId: ctx.userId ?? null, commandId, commandHash,
                },
                select: ALLOCATION_SELECT,
            });
            await logEvent(db, ctx, {
                action: 'ERP_ALLOCATION_RECORDED', entityType: 'ErpAllocation', entityId: row.id,
                detailsJson: audit('erp_allocation_recorded', {
                    bookId, debitItemId: debit.id, creditItemId: credit.id, amountMinor, currency: debit.currency, allocationDay,
                }),
            });
            return { row: row as AllocationRow, replayed: false };
        } catch (err) {
            rethrowGuard(err);
        }
    });
    return { allocation: allocationView(result.row), replayed: result.replayed };
}

/** Reverse an allocation with a closed code; both items open again. */
export async function reverseErpAllocation(
    ctx: RequestContext,
    allocationId: string,
    input: { expectedVersion: number; reversalCode: string },
) {
    if (!isErpRecordId(allocationId)) throw notFound('Allocation not found.');
    await assertErpPerson(ctx, 'accounting_manage', 'ErpAllocation', allocationId);
    if (!(ERP_ALLOCATION_REVERSAL_CODES as readonly string[]).includes(input.reversalCode)) {
        invalid('reversalCode', 'Unknown reversal code.');
    }
    const row = await runInTenantContext(ctx, async (db) => {
        const a = await db.erpAllocation.findFirst({ where: { id: allocationId, tenantId: ctx.tenantId }, select: ALLOCATION_SELECT });
        if (!a) throw notFound('Allocation not found.');
        await lockBook(db, a.bookId);
        if (a.reversedAt) {
            if (a.reversalCode === input.reversalCode) return a as AllocationRow;
            throw new ConflictError('This allocation was already reversed.', { reason: 'ERP_ALLOCATION_REVERSED' });
        }
        // Undone with the match that made it, which also reverses its journal (P20.3).
        if (a.allocationSource === ERP_BANK_ALLOCATION_SOURCE) {
            throw new ConflictError('A bank match made this. Unmatch it instead, which reverses it and reopens what it settled.', { reason: 'ERP_ALLOCATION_BANK' });
        }
        if (a.version !== input.expectedVersion) throw erpStaleVersion('allocation', allocationView(a as AllocationRow));
        try {
            const moved = await db.erpAllocation.updateMany({
                where: { id: a.id, tenantId: ctx.tenantId, reversedAt: null, version: a.version },
                data: { reversedAt: new Date(), reversedByUserId: ctx.userId ?? null, reversalCode: input.reversalCode, version: a.version + 1 },
            });
            if (moved.count !== 1) throw erpStaleVersion('allocation', allocationView(a as AllocationRow));
        } catch (err) {
            rethrowGuard(err);
        }
        await logEvent(db, ctx, {
            action: 'ERP_ALLOCATION_REVERSED', entityType: 'ErpAllocation', entityId: a.id,
            detailsJson: audit('erp_allocation_reversed', { bookId: a.bookId, reversalCode: input.reversalCode, amountMinor: a.amountMinor }),
        });
        return (await db.erpAllocation.findFirst({ where: { id: a.id, tenantId: ctx.tenantId }, select: ALLOCATION_SELECT })) as AllocationRow;
    });
    return { allocation: allocationView(row) };
}

// ─── Disputes ─────────────────────────────────────────────────────────────

const DISPUTE_SELECT = {
    id: true, bookId: true, openItemId: true, amountMinor: true, disputeCode: true, disputeStatus: true, raisedByUserId: true,
    raisedAt: true, resolutionCode: true, resolvedByUserId: true, resolvedAt: true, version: true, commandHash: true,
} as const;

type DisputeRow = {
    id: string; bookId: string; openItemId: string; amountMinor: number; disputeCode: string; disputeStatus: string;
    raisedByUserId: string | null; raisedAt: Date; resolutionCode: string | null; resolvedByUserId: string | null;
    resolvedAt: Date | null; version: number; commandHash: string;
};

function disputeView(d: DisputeRow) {
    return {
        id: d.id, bookId: d.bookId, openItemId: d.openItemId, amount: minorAsText(d.amountMinor), disputeCode: d.disputeCode,
        status: d.disputeStatus, raisedByUserId: d.raisedByUserId, raisedAt: d.raisedAt.toISOString(), resolutionCode: d.resolutionCode,
        resolvedByUserId: d.resolvedByUserId, resolvedAt: d.resolvedAt?.toISOString() ?? null, version: d.version,
    };
}

/** Record an amount of an item the counterparty disputes; one open per item. */
export async function raiseErpOpenItemDispute(
    ctx: RequestContext,
    openItemId: string,
    input: { amount: string; disputeCode: string; commandId: string },
) {
    if (!isErpRecordId(openItemId)) throw notFound('Open item not found.');
    await assertErpPerson(ctx, 'accounting_manage', 'ErpOpenItem', openItemId);
    const commandId = assertErpCommandId(input.commandId);
    if (!(ERP_DISPUTE_CODES as readonly string[]).includes(input.disputeCode)) invalid('disputeCode', 'Unknown dispute code.');
    const amountMinor = cleanAmount(input.amount);
    const commandHash = erpFingerprint({ openItemId, amountMinor, disputeCode: input.disputeCode });
    const row = await runInTenantContext(ctx, async (db) => {
        const item = await db.erpOpenItem.findFirst({ where: { id: openItemId, tenantId: ctx.tenantId }, select: { id: true, bookId: true } });
        if (!item) throw notFound('Open item not found.');
        await lockBook(db, item.bookId);
        const prior = await db.erpOpenItemDispute.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: DISPUTE_SELECT });
        if (prior) {
            if (prior.commandHash !== commandHash) {
                throw new ConflictError('This command id was used for another dispute.', { reason: 'ERP_COMMAND_REUSED' });
            }
            return prior as DisputeRow;
        }
        const open = await db.erpOpenItemDispute.findFirst({
            where: { tenantId: ctx.tenantId, openItemId, disputeStatus: 'OPEN' }, select: DISPUTE_SELECT,
        });
        if (open) {
            throw new ConflictError('This item already has an open dispute.', { reason: 'ERP_DISPUTE_OPEN', dispute: disputeView(open as DisputeRow) });
        }
        try {
            const d = await db.erpOpenItemDispute.create({
                data: {
                    tenantId: ctx.tenantId, bookId: item.bookId, openItemId, amountMinor, disputeCode: input.disputeCode,
                    raisedByUserId: ctx.userId ?? null, commandId, commandHash,
                },
                select: DISPUTE_SELECT,
            });
            await logEvent(db, ctx, {
                action: 'ERP_DISPUTE_RAISED', entityType: 'ErpOpenItemDispute', entityId: d.id,
                detailsJson: audit('erp_dispute_raised', { bookId: item.bookId, openItemId, amountMinor, disputeCode: input.disputeCode }),
            });
            return d as DisputeRow;
        } catch (err) {
            rethrowGuard(err);
        }
    });
    return { dispute: disputeView(row) };
}

/** Resolve an open dispute once, with a closed code. */
export async function resolveErpOpenItemDispute(
    ctx: RequestContext,
    disputeId: string,
    input: { expectedVersion: number; resolutionCode: string },
) {
    if (!isErpRecordId(disputeId)) throw notFound('Dispute not found.');
    await assertErpPerson(ctx, 'accounting_manage', 'ErpOpenItemDispute', disputeId);
    if (!(ERP_DISPUTE_RESOLUTIONS as readonly string[]).includes(input.resolutionCode)) {
        invalid('resolutionCode', 'Unknown resolution code.');
    }
    const row = await runInTenantContext(ctx, async (db) => {
        const d = await db.erpOpenItemDispute.findFirst({ where: { id: disputeId, tenantId: ctx.tenantId }, select: DISPUTE_SELECT });
        if (!d) throw notFound('Dispute not found.');
        await lockBook(db, d.bookId);
        if (d.disputeStatus !== 'OPEN') {
            if (d.resolutionCode === input.resolutionCode) return d as DisputeRow;
            throw new ConflictError('This dispute was already resolved.', { reason: 'ERP_DISPUTE_RESOLVED' });
        }
        if (d.version !== input.expectedVersion) throw erpStaleVersion('dispute', disputeView(d as DisputeRow));
        try {
            const moved = await db.erpOpenItemDispute.updateMany({
                where: { id: d.id, tenantId: ctx.tenantId, disputeStatus: 'OPEN', version: d.version },
                data: {
                    disputeStatus: 'RESOLVED', resolutionCode: input.resolutionCode, resolvedByUserId: ctx.userId ?? null,
                    resolvedAt: new Date(), version: d.version + 1,
                },
            });
            if (moved.count !== 1) throw erpStaleVersion('dispute', disputeView(d as DisputeRow));
        } catch (err) {
            rethrowGuard(err);
        }
        await logEvent(db, ctx, {
            action: 'ERP_DISPUTE_RESOLVED', entityType: 'ErpOpenItemDispute', entityId: d.id,
            detailsJson: audit('erp_dispute_resolved', { bookId: d.bookId, openItemId: d.openItemId, resolutionCode: input.resolutionCode }),
        });
        return (await db.erpOpenItemDispute.findFirst({ where: { id: d.id, tenantId: ctx.tenantId }, select: DISPUTE_SELECT })) as DisputeRow;
    });
    return { dispute: disputeView(row) };
}

// ─── Due reminders ────────────────────────────────────────────────────────

/** Delivery passes in one run: the queued reminders, then the ones that replaced a changed amount. */
const REMINDER_DELIVERY_PASSES = 3;

/**
 * Deliver a book's queued reminders under the book lock, re-reading each
 * item first: an allocation or a dispute recorded since one was queued
 * withdraws it, so a customer is never told an amount they no longer owe.
 * Where only the amount changed, a new reminder stating what is owed now is
 * queued in its place, at the same stage (owner decision, 2026-12-22). A run
 * that dies before its commit leaves every row QUEUED; the next run hands
 * each on under the same id, the channel's idempotency key.
 */
async function deliverQueuedReminders(ctx: RequestContext, bookId: string, asOfDay: string) {
    return runInTenantContext(ctx, async (db) => {
        await lockBook(db, bookId);
        const queued = await db.erpDueReminder.findMany({
            where: { tenantId: ctx.tenantId, bookId, deliveryStatus: 'QUEUED' },
            select: {
                id: true, openItemId: true, reminderStage: true, dueDay: true, outstandingMinor: true, currency: true, customerId: true,
                channel: true, asOfDay: true,
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: ERP_REMINDERS_PER_RUN,
        });
        if (queued.length === 0) return { sent: 0, withdrawn: 0, replaced: 0 };
        await assertErpEffectsOpenInTx(db, ctx, { bookId, domain: 'SALES', act: 'SEND' });
        // Read as of the latest day any of them was queued for, so a run dated
        // earlier never mistakes an item it cannot see for a settled one.
        const checkDay = queued.map((q) => dateAsDay(q.asOfDay)).reduce((a, b) => (b > a ? b : a), asOfDay);
        const current = await keptItems(db, ctx, bookId, 'CUSTOMER', checkDay, { ids: [...new Set(queued.map((q) => q.openItemId))] });
        const itemOf = new Map(current.map((i) => [i.id, i]));
        let sent = 0;
        let withdrawn = 0;
        let replaced = 0;
        for (const q of queued) {
            const item = itemOf.get(q.openItemId);
            const reason = reminderWithdrawalReason(q.outstandingMinor, item ? { owedMinor: item.owedMinor, disputed: item.openDisputeId !== null } : null);
            if (reason) {
                const moved = await db.erpDueReminder.updateMany({
                    where: { id: q.id, tenantId: ctx.tenantId, deliveryStatus: 'QUEUED' },
                    data: { deliveryStatus: 'WITHDRAWN', withdrawnReason: reason, withdrawnAt: new Date() },
                });
                withdrawn += moved.count;
                if (moved.count === 1 && reason === 'AMOUNT_CHANGED' && item) {
                    await db.erpDueReminder.create({
                        data: {
                            tenantId: ctx.tenantId, bookId, openItemId: q.openItemId, reminderStage: q.reminderStage, dueDay: q.dueDay,
                            outstandingMinor: item.owedMinor, currency: q.currency, customerId: q.customerId, channel: q.channel,
                            asOfDay: dayAsDate(checkDay), createdByUserId: ctx.userId ?? null,
                        },
                    });
                    replaced += 1;
                }
                continue;
            }
            const deliveryRef = deliverToTestSink({
                reminderId: q.id, tenantId: ctx.tenantId, customerId: q.customerId, stage: q.reminderStage, dueDay: dateAsDay(q.dueDay),
                outstandingMinor: q.outstandingMinor, currency: q.currency, documentRef: item?.documentRef ?? null,
            });
            const moved = await db.erpDueReminder.updateMany({
                where: { id: q.id, tenantId: ctx.tenantId, deliveryStatus: 'QUEUED' },
                data: { deliveryStatus: 'SENT', deliveryRef, deliveredAt: new Date() },
            });
            sent += moved.count;
        }
        if (withdrawn > 0) {
            await logEvent(db, ctx, {
                action: 'ERP_DUE_REMINDERS_WITHDRAWN', entityType: 'ErpBook', entityId: bookId,
                detailsJson: audit('erp_due_reminders_withdrawn', { bookId, asOfDay, count: withdrawn, replaced }),
            });
        }
        return { sent, withdrawn, replaced };
    });
}

/**
 * Write the reminders due on a day for the book's customer receivables and
 * deliver every queued one to the test sink. An item gets each stage once,
 * sent anew only where the amount changed before it was delivered;
 * an item with an open dispute, nothing owed, or no due day gets none. A run
 * interrupted after writing is completed by the next: queued reminders are
 * delivered again, and the sink takes each reminder once.
 */
export async function runErpDueReminders(ctx: RequestContext, bookId: string, input: { asOfDay: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const asOfDay = cleanDay('asOfDay', input.asOfDay);
    const written = await runInTenantContext(ctx, async (db) => {
        await readBook(db, ctx, bookId);
        await lockBook(db, bookId);
        const items = await keptItems(db, ctx, bookId, 'CUSTOMER', asOfDay);
        const due = items
            .map((i) => ({ i, stage: i.dueDay && i.owedMinor > 0 && !i.openDisputeId ? reminderStageFor(i.dueDay, asOfDay) : null }))
            .filter((x): x is { i: KeptItem; stage: NonNullable<ReturnType<typeof reminderStageFor>> } => x.stage !== null)
            .slice(0, ERP_REMINDERS_PER_RUN);
        if (due.length === 0) return 0;
        await assertErpEffectsOpenInTx(db, ctx, { bookId, domain: 'SALES', act: 'SEND' });
        const made = await db.erpDueReminder.createMany({
            data: due.map(({ i, stage }) => ({
                tenantId: ctx.tenantId, bookId, openItemId: i.id, reminderStage: stage, dueDay: dayAsDate(i.dueDay as string),
                outstandingMinor: i.owedMinor, currency: i.currency, customerId: i.counterpartyId, channel: 'TEST_SINK',
                asOfDay: dayAsDate(asOfDay), createdByUserId: ctx.userId ?? null,
            })),
            skipDuplicates: true,
        });
        if (made.count > 0) {
            await logEvent(db, ctx, {
                action: 'ERP_DUE_REMINDERS_QUEUED', entityType: 'ErpBook', entityId: bookId,
                detailsJson: audit('erp_due_reminders_queued', { bookId, asOfDay, count: made.count }),
            });
        }
        return made.count;
    });

    // A replacement is committed before it is handed on, so its id is the
    // channel's idempotency key like any other; each pass re-reads what is
    // owed. An amount still moving after the last pass waits for the next run.
    const total = { sent: 0, withdrawn: 0, replaced: 0 };
    for (let pass = 0; pass < REMINDER_DELIVERY_PASSES; pass++) {
        const done = await deliverQueuedReminders(ctx, bookId, asOfDay);
        total.sent += done.sent;
        total.withdrawn += done.withdrawn;
        total.replaced += done.replaced;
        if (done.replaced === 0) break;
    }
    return { bookId, asOfDay, written, ...total, channel: 'TEST_SINK' as const };
}
