/**
 * The cash boxes of an ERP book (Inflect Business P21).
 *
 * A box is one drawer: a cash ledger account that no other open box uses, a
 * currency, and one custodian. What it holds is what the ledger says, never a
 * figure kept beside it. Its account and currency never change. The custodian
 * keeps the drawer and so never counts it or reviews a count (cash-counts),
 * nor hands it on: somebody who neither keeps it nor takes it over does, and
 * the box remembers who kept it before and since when that changed. A box is
 * closed only empty, with nothing waiting.
 *
 * A voucher keeps no exchange rate, so a box is kept in the book's own
 * currency.
 *
 * @module usecases/erp/cash-boxes
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { CONFINED_ROLES } from '@/lib/roles';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { dayInZone } from '@/lib/erp/cash-forecast';
import { CURRENCY_CODE, minorAsText } from '@/lib/erp/ledger';
import { isUnique, lockErpBook, readBankBook } from './bank-accounts';
import { paymentAudit, rethrowPaymentGuard } from './payment-guards';
import { assertErpTreasury, assertErpTreasuryPerson, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial } from './policy';

/** The most open cash boxes one book keeps. */
export const ERP_CASH_BOXES_MAX = 50;

const LABEL_MAX = 80;

const boxSelect = {
    id: true, bookId: true, boxLabel: true, currency: true, ledgerAccountId: true, custodianUserId: true,
    previousCustodianUserId: true, custodianSince: true, boxStatus: true,
    closedAt: true, closedByUserId: true, version: true, createdAt: true,
} satisfies Prisma.ErpCashBoxSelect;
export type ErpCashBoxRow = Prisma.ErpCashBoxGetPayload<{ select: typeof boxSelect }>;

export function cashInvalid(field: string, message: string, reason = 'ERP_FIELD_INVALID'): never {
    throw badRequest(message, { reason, field });
}

/** Typed text as kept: plain, on one line, held to a length. */
export function cashText(raw: unknown): string {
    return typeof raw === 'string' ? sanitizePlainText(raw).replace(/\s+/g, ' ').trim() : '';
}

/** An open book, or the refusal. */
export async function readOpenCashBook(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<void> {
    const book = await readBankBook(db, ctx, bookId);
    if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
}

/** The zone the book's dates are read in. */
export async function bookZone(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<string> {
    return (await db.erpBook.findFirstOrThrow({ where: { id: bookId, tenantId: ctx.tenantId }, select: { timeZone: true } })).timeZone;
}

/** Today in the zone the book's dates are read in. */
export async function bookToday(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<string> {
    return dayInZone(new Date(), await bookZone(db, ctx, bookId));
}

/**
 * Whether somebody keeps a drawer, or kept it on that day or since: who
 * handed it on answers for that day's cash too.
 */
export function keptCashBox(
    box: { custodianUserId: string; previousCustodianUserId: string | null; custodianSince: Date | null }, userId: string | null | undefined, day: string, zone: string,
): boolean {
    if (!userId) return false;
    return box.custodianUserId === userId
        || (box.previousCustodianUserId === userId && box.custodianSince !== null && dayInZone(box.custodianSince, zone) >= day);
}

/** A day cash moved or was counted: a real day, today or before, in a period of the box's currency that is open. */
export async function assertCashDay(db: PrismaTx, ctx: RequestContext, box: { bookId: string; currency: string }, field: string, day: string): Promise<void> {
    if (!isCalendarDay(day)) cashInvalid(field, 'A day is YYYY-MM-DD.');
    if (day > (await bookToday(db, ctx, box.bookId))) cashInvalid(field, 'Cash is recorded on the day it moved, never ahead.', 'ERP_CASH_DAY_FUTURE');
    const period = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId: box.bookId, startsOn: { lte: dayAsDate(day) }, endsOn: { gte: dayAsDate(day) } }, select: { status: true, currency: true, periodCode: true },
    });
    if (!period) throw new ConflictError('No period is open for that day.', { reason: 'ERP_PERIOD_NOT_OPEN' });
    if (period.status !== 'OPEN') throw new ConflictError('The period is closed.', { reason: 'ERP_PERIOD_CLOSED', periodCode: period.periodCode });
    if (period.currency !== box.currency) {
        throw new ConflictError('A cash box is kept in the currency of the book.', { reason: 'ERP_CASH_BOX_CURRENCY', currency: period.currency });
    }
}

/** A cash box of the workspace, or 404. */
export async function readCashBox(db: PrismaTx, ctx: RequestContext, cashBoxId: string): Promise<ErpCashBoxRow> {
    if (!isErpRecordId(cashBoxId)) throw notFound('Cash box not found.');
    const row = await db.erpCashBox.findFirst({ where: { id: cashBoxId, tenantId: ctx.tenantId }, select: boxSelect });
    if (!row) throw notFound('Cash box not found.');
    return row;
}

export function assertCashBoxActive(box: { boxStatus: string }): void {
    if (box.boxStatus !== 'ACTIVE') throw new ConflictError('This cash box is closed.', { reason: 'ERP_CASH_BOX_CLOSED' });
}

const HELD = `CASE WHEN l."debitMinor" > 0 THEN l."amountMinor" ELSE -l."amountMinor" END`;

/**
 * What the posted journals hold on each account in its own currency, through
 * a day or altogether.
 */
export async function postedBalances(
    db: PrismaTx,
    ctx: RequestContext,
    bookId: string,
    accounts: readonly { ledgerAccountId: string; currency: string }[],
    throughDay: string | null,
): Promise<Map<string, number>> {
    if (accounts.length === 0) return new Map();
    const rows = await db.$queryRawUnsafe<Array<{ accountId: string; held: bigint }>>(
        `SELECT l."accountId", coalesce(sum(${HELD}), 0)::bigint AS "held"
           FROM unnest($3::text[], $4::text[]) AS w("accountId", "currency")
           JOIN "ErpJournalLine" l ON l."accountId" = w."accountId" AND l."lineCurrency" = w."currency" AND l."tenantId" = $1
           JOIN "ErpJournal" j ON j."id" = l."journalId" AND j."tenantId" = $1 AND j."bookId" = $2 AND j."status" = 'POSTED'
            AND ($5::date IS NULL OR j."entryDate" <= $5::date)
          GROUP BY l."accountId"`,
        ctx.tenantId, bookId, accounts.map((a) => a.ledgerAccountId), accounts.map((a) => a.currency), throughDay,
    );
    return new Map(rows.map((r) => [r.accountId, Number(r.held)]));
}

export async function postedBalance(db: PrismaTx, ctx: RequestContext, box: ErpCashBoxRow, throughDay: string | null): Promise<number> {
    return (await postedBalances(db, ctx, box.bookId, [box], throughDay)).get(box.ledgerAccountId) ?? 0;
}

/**
 * Refuse taking more out of a box than it holds on the day or at the end of
 * any later day with postings. The caller holds the book's lock.
 */
export async function assertCashCovers(db: PrismaTx, ctx: RequestContext, box: ErpCashBoxRow, day: string, amountMinor: number): Promise<void> {
    let short = { day, held: await postedBalance(db, ctx, box, day) };
    const later = await db.$queryRawUnsafe<Array<{ day: Date; held: bigint }>>(
        `SELECT t."day", t."held" FROM (
            SELECT j."entryDate" AS "day", (sum(sum(${HELD})) OVER (ORDER BY j."entryDate"))::bigint AS "held"
              FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId" AND j."tenantId" = $1
             WHERE l."tenantId" = $1 AND l."accountId" = $3 AND l."lineCurrency" = $4 AND j."bookId" = $2 AND j."status" = 'POSTED'
             GROUP BY j."entryDate") t
          WHERE t."day" > $5::date ORDER BY t."held", t."day" LIMIT 1`,
        ctx.tenantId, box.bookId, box.ledgerAccountId, box.currency, day,
    );
    if (later[0] && Number(later[0].held) < short.held) short = { day: dateAsDay(later[0].day), held: Number(later[0].held) };
    if (amountMinor > short.held) {
        throw new ConflictError('The cash box does not hold that much.', {
            reason: 'ERP_CASH_BOX_SHORT', cashBoxId: box.id, day: short.day, held: minorAsText(short.held),
        });
    }
}

/**
 * The other side of a cash posting: an ordinary posting account of the book,
 * never one its subledger keeps, a restricted one, or another drawer's.
 */
export async function readCounterAccount(db: PrismaTx, ctx: RequestContext, box: { bookId: string; currency: string }, field: string, accountId: string, day: string) {
    const account = isErpRecordId(accountId) ? await db.erpAccount.findFirst({
        where: { id: accountId, tenantId: ctx.tenantId, bookId: box.bookId },
        select: { id: true, code: true, label: true, kind: true, controlKind: true, restricted: true, currency: true, requiredDimensions: true, effectiveFrom: true, effectiveTo: true },
    }) : null;
    if (!account) cashInvalid(field, 'That account is not in this book.', 'ERP_ACCOUNT_UNKNOWN');
    const drawer = await db.erpCashBox.findFirst({ where: { tenantId: ctx.tenantId, ledgerAccountId: account.id, boxStatus: 'ACTIVE' }, select: { id: true } });
    if (drawer || account.kind !== 'POSTING' || account.controlKind !== 'NONE' || account.restricted || account.requiredDimensions.length > 0
        || (account.currency !== null && account.currency !== box.currency)
        || dateAsDay(account.effectiveFrom) > day || (account.effectiveTo !== null && dateAsDay(account.effectiveTo) < day)) {
        throw new ConflictError('Name an ordinary posting account, open on that day. Money between drawers goes through a transit account, and an invoice is paid through a payment batch.', {
            reason: 'ERP_CASH_COUNTER_ACCOUNT', field,
        });
    }
    return { id: account.id, code: account.code, label: account.label };
}

export interface CashAccountName { code: string; label: string }

export async function accountNames(db: PrismaTx, ctx: RequestContext, ids: readonly (string | null)[]): Promise<Map<string, CashAccountName>> {
    const wanted = [...new Set(ids.filter((v): v is string => v !== null))];
    const rows = wanted.length === 0 ? [] : await db.erpAccount.findMany({
        where: { tenantId: ctx.tenantId, id: { in: wanted } }, select: { id: true, code: true, label: true }, take: wanted.length,
    });
    return new Map(rows.map((r) => [r.id, { code: r.code, label: r.label }]));
}

async function boxViews(db: PrismaTx, ctx: RequestContext, rows: readonly ErpCashBoxRow[]) {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const balances = await postedBalances(db, ctx, rows[0].bookId, rows, null);
    const names = await accountNames(db, ctx, rows.map((r) => r.ledgerAccountId));
    const waiting = await db.erpCashVoucher.groupBy({
        by: ['cashBoxId'], where: { tenantId: ctx.tenantId, cashBoxId: { in: ids }, voucherStatus: 'PROPOSED' }, _count: { _all: true }, orderBy: { cashBoxId: 'asc' },
    });
    const counts = await db.erpCashCount.findMany({
        where: { tenantId: ctx.tenantId, cashBoxId: { in: ids }, countStatus: 'COUNTED' }, select: { id: true, cashBoxId: true }, take: ids.length,
    });
    const waitingOf = new Map(waiting.map((v) => [v.cashBoxId, v._count._all]));
    const countOf = new Map(counts.map((c) => [c.cashBoxId, c.id]));
    const manages = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
    const zone = await bookZone(db, ctx, rows[0].bookId);
    const today = dayInZone(new Date(), zone);
    return rows.map((r) => {
        const heldMinor = balances.get(r.ledgerAccountId) ?? 0;
        const vouchersWaiting = waitingOf.get(r.id) ?? 0;
        const openCountId = countOf.get(r.id) ?? null;
        const live = r.boxStatus === 'ACTIVE';
        return {
            id: r.id, bookId: r.bookId, label: r.boxLabel, currency: r.currency, ledgerAccountId: r.ledgerAccountId,
            ledgerAccountCode: names.get(r.ledgerAccountId)?.code ?? null, ledgerAccountLabel: names.get(r.ledgerAccountId)?.label ?? null,
            custodianUserId: r.custodianUserId, status: r.boxStatus,
            /** What the posted journals hold, every day included. */
            balance: minorAsText(heldMinor), vouchersWaiting, openCountId,
            closedAt: r.closedAt, closedByUserId: r.closedByUserId, version: r.version, createdAt: r.createdAt,
            can: {
                /** Handed on by somebody who does not keep it. */
                changeCustodian: live && manages && openCountId === null && r.custodianUserId !== ctx.userId,
                close: live && manages && openCountId === null && vouchersWaiting === 0 && heldMinor === 0,
                recordVoucher: live && manages,
                /** Whoever keeps the drawer, or kept it today, never counts it, and one count waits at a time. */
                count: live && manages && openCountId === null && !keptCashBox(r, ctx.userId, today, zone),
            },
        };
    });
}
export type ErpCashBoxView = Awaited<ReturnType<typeof boxViews>>[number];

/** The cash boxes of a book, the open ones unless asked for all. */
export async function listErpCashBoxes(ctx: RequestContext, bookId: string, query: { includeClosed?: boolean } = {}) {
    await assertErpTreasury(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const rows = await db.erpCashBox.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(query.includeClosed ? {} : { boxStatus: 'ACTIVE' }) },
            select: boxSelect, orderBy: [{ boxStatus: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], take: 200,
        });
        return { bookId, items: await boxViews(db, ctx, rows) };
    });
}

export async function getErpCashBox(ctx: RequestContext, cashBoxId: string): Promise<ErpCashBoxView> {
    await assertErpTreasury(ctx, 'view', 'ErpCashBox', cashBoxId);
    return runInTenantContext(ctx, async (db) => (await boxViews(db, ctx, [await readCashBox(db, ctx, cashBoxId)]))[0]);
}

/** A custodian holds the money and does nothing in ERP, so no seat is asked for (#6939). */
async function assertCustodian(db: PrismaTx, ctx: RequestContext, userId: string): Promise<void> {
    const member = isErpRecordId(userId) ? await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } }, select: { id: true },
    }) : null;
    if (!member) cashInvalid('custodianUserId', 'A custodian is an active member of this workspace.', 'ERP_CASH_CUSTODIAN');
}

export interface ErpCashBoxInput {
    boxLabel: string;
    currency: string;
    /** A cash asset account of the book that takes postings and that no subledger keeps. */
    ledgerAccountId: string;
    custodianUserId: string;
}

export async function createErpCashBox(ctx: RequestContext, bookId: string, input: ErpCashBoxInput): Promise<ErpCashBoxView> {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const boxLabel = cashText(input.boxLabel);
    if (boxLabel.length < 1 || boxLabel.length > LABEL_MAX) cashInvalid('boxLabel', 'A label is 1 to 80 characters.');
    const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : '';
    if (!CURRENCY_CODE.test(currency)) cashInvalid('currency', 'A currency is a three-letter code.');
    try {
        return await runInTenantContext(ctx, async (db) => {
            await lockErpBook(db, bookId);
            await readOpenCashBook(db, ctx, bookId);
            const newest = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId }, select: { currency: true }, orderBy: { startsOn: 'desc' } });
            if (newest?.currency !== currency) {
                throw new ConflictError('A cash box is kept in the currency of the book.', { reason: 'ERP_CASH_BOX_CURRENCY', currency: newest?.currency ?? null });
            }
            const account = isErpRecordId(input.ledgerAccountId) ? await db.erpAccount.findFirst({
                where: { id: input.ledgerAccountId, tenantId: ctx.tenantId, bookId },
                select: { id: true, code: true, kind: true, nature: true, controlKind: true, restricted: true, currency: true, requiredDimensions: true, effectiveTo: true },
            }) : null;
            if (!account) cashInvalid('ledgerAccountId', 'That account is not in this book.', 'ERP_ACCOUNT_UNKNOWN');
            if (account.kind !== 'POSTING' || account.nature !== 'DEBIT' || account.controlKind !== 'NONE' || account.restricted
                || account.requiredDimensions.length > 0 || account.effectiveTo !== null || (account.currency !== null && account.currency !== currency)) {
                throw new ConflictError('Name a cash account of this book: one that takes postings, is increased by a debit, and that no subledger keeps.', {
                    reason: 'ERP_CASH_LEDGER_ACCOUNT', field: 'ledgerAccountId',
                });
            }
            await assertCustodian(db, ctx, input.custodianUserId);
            const live = await db.erpCashBox.count({ where: { tenantId: ctx.tenantId, bookId, boxStatus: 'ACTIVE' } });
            if (live >= ERP_CASH_BOXES_MAX) throw new ConflictError('This book keeps no more cash boxes.', { reason: 'ERP_CASH_BOXES_FULL' });
            const row = await db.erpCashBox.create({
                data: { tenantId: ctx.tenantId, bookId, boxLabel, currency, ledgerAccountId: account.id, custodianUserId: input.custodianUserId, custodianSince: new Date(), createdByUserId: ctx.userId as string },
                select: boxSelect,
            });
            await logEvent(db, ctx, {
                action: 'ERP_CASH_BOX_OPENED', entityType: 'ErpCashBox', entityId: row.id,
                detailsJson: paymentAudit('erp_cash_box_opened', { bookId, currency, ledgerAccountCode: account.code, custodianUserId: row.custodianUserId }),
            });
            return (await boxViews(db, ctx, [row]))[0];
        });
    } catch (err) {
        if (isUnique(err)) throw new ConflictError('Another cash box already uses that account.', { reason: 'ERP_CASH_BOX_EXISTS', field: 'ledgerAccountId' });
        throw err;
    }
}

async function changeBox(
    ctx: RequestContext,
    cashBoxId: string,
    expectedVersion: number,
    change: (db: PrismaTx, box: ErpCashBoxRow) => Promise<{ data: Prisma.ErpCashBoxUpdateManyMutationInput; action: string; details: Record<string, unknown> } | null>,
): Promise<{ cashBox: ErpCashBoxView; replayed: boolean }> {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpCashBox', cashBoxId);
    try {
        return await runInTenantContext(ctx, async (db) => {
            const { bookId } = await readCashBox(db, ctx, cashBoxId);
            await lockErpBook(db, bookId);
            const box = await readCashBox(db, ctx, cashBoxId);
            const view = async () => (await boxViews(db, ctx, [await readCashBox(db, ctx, cashBoxId)]))[0];
            const next = await change(db, box);
            if (!next) return { cashBox: await view(), replayed: true };
            if (box.version !== expectedVersion) throw erpStaleVersion('cash box', await view());
            const done = await db.erpCashBox.updateMany({
                where: { id: box.id, tenantId: ctx.tenantId, version: expectedVersion }, data: { ...next.data, version: expectedVersion + 1 },
            });
            if (done.count !== 1) throw erpStaleVersion('cash box', await view());
            await logEvent(db, ctx, { action: next.action, entityType: 'ErpCashBox', entityId: box.id, detailsJson: paymentAudit(next.action.toLowerCase(), { bookId, ...next.details }) });
            return { cashBox: await view(), replayed: false };
        });
    } catch (err) {
        return rethrowPaymentGuard(err);
    }
}

function countWaits(): never {
    throw new ConflictError('A count of this cash box waits for its review.', { reason: 'ERP_CASH_BOX_BUSY' });
}

const openCountOf = (db: PrismaTx, ctx: RequestContext, cashBoxId: string) =>
    db.erpCashCount.findFirst({ where: { tenantId: ctx.tenantId, cashBoxId, countStatus: 'COUNTED' }, select: { id: true } });

/**
 * Hand a drawer to somebody else. Refused while a count waits, or whoever kept
 * it could review its count, and to either keeper: one person could otherwise
 * hand the drawer over, count it and take it back. The database refuses it too.
 */
export async function changeErpCashBoxCustodian(ctx: RequestContext, cashBoxId: string, input: { expectedVersion: number; custodianUserId: string }) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpCashBox', cashBoxId);
    const now = await runInTenantContext(ctx, (db) => readCashBox(db, ctx, cashBoxId));
    if (now.custodianUserId === ctx.userId || input.custodianUserId === ctx.userId) {
        await recordErpDenial(ctx, 'ErpCashBox', cashBoxId, 'ERP_CASH_HANDOVER_OWN');
        throw forbidden('A cash box is handed on by somebody who neither keeps it nor takes it over.', { reason: 'ERP_CASH_HANDOVER_OWN' });
    }
    return changeBox(ctx, cashBoxId, input.expectedVersion, async (db, box) => {
        assertCashBoxActive(box);
        if (box.custodianUserId === input.custodianUserId) return null;
        if (await openCountOf(db, ctx, box.id)) countWaits();
        await assertCustodian(db, ctx, input.custodianUserId);
        return {
            data: {
                custodianUserId: input.custodianUserId, previousCustodianUserId: box.custodianUserId,
                custodianSince: new Date(), custodianChangedByUserId: ctx.userId as string,
            },
            action: 'ERP_CASH_BOX_CUSTODIAN_CHANGED',
            details: { fromUserId: box.custodianUserId, toUserId: input.custodianUserId },
        };
    });
}

/** Close an empty drawer with nothing waiting. */
export async function closeErpCashBox(ctx: RequestContext, cashBoxId: string, input: { expectedVersion: number }) {
    return changeBox(ctx, cashBoxId, input.expectedVersion, async (db, box) => {
        if (box.boxStatus === 'CLOSED') return null;
        if (await openCountOf(db, ctx, box.id)) countWaits();
        if (await db.erpCashVoucher.findFirst({ where: { tenantId: ctx.tenantId, cashBoxId: box.id, voucherStatus: 'PROPOSED' }, select: { id: true } })) {
            throw new ConflictError('A voucher of this cash box waits for its decision.', { reason: 'ERP_CASH_BOX_BUSY' });
        }
        const heldMinor = await postedBalance(db, ctx, box, null);
        if (heldMinor !== 0) {
            throw new ConflictError('A cash box is closed only when it is empty.', { reason: 'ERP_CASH_BOX_NOT_EMPTY', held: minorAsText(heldMinor) });
        }
        return { data: { boxStatus: 'CLOSED', closedAt: new Date(), closedByUserId: ctx.userId as string }, action: 'ERP_CASH_BOX_CLOSED', details: {} };
    });
}
