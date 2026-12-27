/**
 * Independent counts of a cash box (Inflect Business P21).
 *
 * Somebody other than the custodian counts the drawer by its notes and coins;
 * the count keeps who kept the drawer and what the books held on that day,
 * read then. Whoever kept it on that day or since, but handed it on, neither
 * counts nor reviews it. A count that
 * agrees is accepted and posts nothing. A difference is never a proof of
 * anything: a third person, neither the counter nor the custodian, accepts it
 * with a reason and an account, and only then its journal brings the books to
 * what was in the drawer. Asking for a recount posts nothing and leaves the
 * count as it was.
 *
 * Accepting reads the books again. When they moved since the count, the
 * difference is no longer the one that was counted, so the drawer is counted
 * again.
 *
 * @module usecases/erp/cash-counts
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { countDenominations, ERP_CASH_VARIANCE_CODES, type CashDenomination, type DenominationsRefusal, type ErpCashCountStatus } from '@/lib/erp/cash';
import { minorAsText } from '@/lib/erp/ledger';
import { isUnique, lockErpBook, readBankBook } from './bank-accounts';
import {
    accountNames, assertCashBoxActive, assertCashCovers, assertCashDay, bookZone, cashInvalid, cashText, keptCashBox, postedBalance, readCashBox,
    readCounterAccount, readOpenCashBook,
} from './cash-boxes';
import { ERP_CASH_SOURCE_SYSTEM, postErpSourceEvent } from './journals';
import { paymentAudit, refuseOwnPayment, rethrowPaymentGuard } from './payment-guards';
import {
    assertErpCommandId, assertErpTreasury, assertErpTreasuryPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId,
} from './policy';

const NOTE_MAX = 1000;
const NOT_INDEPENDENT = 'ERP_CASH_COUNT_NOT_INDEPENDENT';

const DENOMINATION_MESSAGES: Record<DenominationsRefusal, string> = {
    EMPTY: 'Say how many of each note and coin there are. An empty drawer is stated with zero pieces.',
    TOO_MANY: 'Name at most 30 kinds of note and coin.',
    VALUE: 'A note or coin is positive decimal text with at most two decimals.',
    NOT_A_EURO_VALUE: 'There is no such euro note or coin.',
    REPEATED: 'Name each kind of note and coin once.',
    PIECES: 'A number of pieces is whole, from 0 to 1,000,000.',
    TOO_LARGE: 'A count is at most 20,000,000.00.',
};

const countSelect = {
    id: true, bookId: true, cashBoxId: true, countDay: true, denominationsJson: true, countedMinor: true, expectedMinor: true, varianceMinor: true, currency: true,
    countNote: true, countedByUserId: true, countStatus: true, varianceCode: true, varianceAccountId: true, journalId: true, reviewedByUserId: true, reviewedAt: true,
    keeperUserId: true, commandHash: true, version: true, createdAt: true,
    box: { select: { boxLabel: true, custodianUserId: true, previousCustodianUserId: true, custodianSince: true, ledgerAccountId: true } },
} satisfies Prisma.ErpCashCountSelect;
type CountRow = Prisma.ErpCashCountGetPayload<{ select: typeof countSelect }>;

/** Whether somebody kept the counted drawer: as it was counted, on that day or since. */
const keptCounted = (c: CountRow, userId: string | null | undefined, zone: string): boolean =>
    (c.keeperUserId !== null && c.keeperUserId === userId) || keptCashBox(c.box, userId, dateAsDay(c.countDay), zone);

async function countViews(db: PrismaTx, ctx: RequestContext, rows: readonly CountRow[]) {
    const names = await accountNames(db, ctx, rows.map((r) => r.varianceAccountId));
    const reviews = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
    const approves = holdsErpKey(ctx, 'accounting_approve');
    const zone = rows.length === 0 ? '' : await bookZone(db, ctx, rows[0].bookId);
    return rows.map((c) => {
        const viewerKeptIt = keptCounted(c, ctx.userId, zone);
        const own = c.countedByUserId === ctx.userId;
        return {
            id: c.id, bookId: c.bookId, cashBoxId: c.cashBoxId, cashBoxLabel: c.box.boxLabel, day: dateAsDay(c.countDay), currency: c.currency,
            denominations: (c.denominationsJson as unknown as CashDenomination[]).map((d) => ({ value: minorAsText(d.valueMinor), pieces: d.pieces })),
            counted: minorAsText(c.countedMinor),
            /** What the books held at the end of the day, read when it was counted. */
            expected: minorAsText(c.expectedMinor),
            /** Counted less expected: negative when money is missing. */
            variance: minorAsText(c.varianceMinor), hasVariance: c.varianceMinor !== 0,
            note: c.countNote, countedByUserId: c.countedByUserId, status: c.countStatus as ErpCashCountStatus, varianceCode: c.varianceCode,
            varianceAccountId: c.varianceAccountId, varianceAccountCode: c.varianceAccountId ? names.get(c.varianceAccountId)?.code ?? null : null,
            journalId: c.journalId, reviewedByUserId: c.reviewedByUserId, reviewedAt: c.reviewedAt, version: c.version, createdAt: c.createdAt,
            /** They keep this drawer, or kept it on that day or since. */
            viewerKeptIt,
            can: { review: c.countStatus === 'COUNTED' && reviews && !viewerKeptIt && (own ? c.varianceMinor === 0 : approves) },
        };
    });
}
export type ErpCashCountView = Awaited<ReturnType<typeof countViews>>[number];

async function readCount(db: PrismaTx, ctx: RequestContext, countId: string): Promise<CountRow> {
    if (!isErpRecordId(countId)) throw notFound('Cash count not found.');
    const row = await db.erpCashCount.findFirst({ where: { id: countId, tenantId: ctx.tenantId }, select: countSelect });
    if (!row) throw notFound('Cash count not found.');
    return row;
}

export interface ErpCashCountsQuery {
    cashBoxId?: string;
    status?: ErpCashCountStatus;
    limit?: number;
    cursor?: string;
}

export async function listErpCashCounts(ctx: RequestContext, bookId: string, query: ErpCashCountsQuery = {}) {
    await assertErpTreasury(ctx, 'view', 'ErpBook', bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const rows = await db.erpCashCount.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(query.cashBoxId ? { cashBoxId: query.cashBoxId } : {}), ...(query.status ? { countStatus: query.status } : {}) },
            select: countSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        return { bookId, items: await countViews(db, ctx, page), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

export async function getErpCashCount(ctx: RequestContext, countId: string): Promise<ErpCashCountView> {
    await assertErpTreasury(ctx, 'view', 'ErpCashCount', countId);
    return runInTenantContext(ctx, async (db) => (await countViews(db, ctx, [await readCount(db, ctx, countId)]))[0]);
}

export interface ErpCashCountInput {
    commandId: string;
    cashBoxId: string;
    countDay: string;
    denominations: readonly { value: string; pieces: number }[];
    note?: string;
}

/** Record what was in a drawer, counted by somebody who does not keep it. */
export async function recordErpCashCount(ctx: RequestContext, bookId: string, input: ErpCashCountInput) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const { box, zone } = await runInTenantContext(ctx, async (db) => {
        const row = await readCashBox(db, ctx, input.cashBoxId);
        return { box: row, zone: await bookZone(db, ctx, row.bookId) };
    });
    if (box.bookId === bookId && keptCashBox(box, ctx.userId, input.countDay, zone)) await refuseKeeper(ctx, 'ErpCashBox', box.id);
    try {
        return await recordCount(ctx, bookId, input);
    } catch (err) {
        if (!isUnique(err)) return rethrowPaymentGuard(err);
        return recordCount(ctx, bookId, input);
    }
}

const refuseKeeper = (ctx: RequestContext, entity: string, id: string) => refuseOwnPayment(ctx, entity, id, NOT_INDEPENDENT);

async function recordCount(ctx: RequestContext, bookId: string, input: ErpCashCountInput): Promise<{ count: ErpCashCountView; replayed: boolean }> {
    const commandId = assertErpCommandId(input.commandId);
    const countNote = cashText(input.note).slice(0, NOTE_MAX) || null;
    const commandHash = erpFingerprint({ by: ctx.userId ?? null, bookId, cashBoxId: input.cashBoxId, countDay: input.countDay, denominations: input.denominations, countNote });
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, bookId);
        const existing = await db.erpCashCount.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: countSelect });
        if (existing) {
            if (existing.commandHash !== commandHash) throw new ConflictError('That command id was used for another count.', { reason: 'ERP_COMMAND_REUSED' });
            return { count: (await countViews(db, ctx, [existing]))[0], replayed: true };
        }
        await readOpenCashBook(db, ctx, bookId);
        const box = await readCashBox(db, ctx, input.cashBoxId);
        if (box.bookId !== bookId) throw notFound('Cash box not found.');
        assertCashBoxActive(box);
        await assertCashDay(db, ctx, box, 'countDay', input.countDay);
        const counted = countDenominations(input.denominations, box.currency);
        if ('refusal' in counted) cashInvalid(`denominations.${counted.index}`, DENOMINATION_MESSAGES[counted.refusal], `ERP_CASH_DENOMINATIONS_${counted.refusal}`);
        const waiting = await db.erpCashCount.findFirst({ where: { tenantId: ctx.tenantId, cashBoxId: box.id, countStatus: 'COUNTED' }, select: { id: true } });
        if (waiting) throw new ConflictError('A count of this cash box waits for its review.', { reason: 'ERP_CASH_COUNT_WAITING', countId: waiting.id });
        const expectedMinor = await postedBalance(db, ctx, box, input.countDay);
        const row = await db.erpCashCount.create({
            data: {
                tenantId: ctx.tenantId, bookId, cashBoxId: box.id, countDay: dayAsDate(input.countDay), denominationsJson: counted.rows as unknown as Prisma.InputJsonValue,
                countedMinor: counted.totalMinor, expectedMinor, varianceMinor: counted.totalMinor - expectedMinor, currency: box.currency, countNote,
                countedByUserId: ctx.userId as string, keeperUserId: box.custodianUserId, commandId, commandHash,
            },
            select: countSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_CASH_COUNTED', entityType: 'ErpCashCount', entityId: row.id,
            detailsJson: paymentAudit('erp_cash_counted', {
                bookId, cashBoxId: box.id, day: input.countDay, counted: minorAsText(row.countedMinor), expected: minorAsText(expectedMinor), variance: minorAsText(row.varianceMinor), currency: box.currency,
            }),
        });
        return { count: (await countViews(db, ctx, [row]))[0], replayed: false };
    });
}

export interface ErpCashCountReview {
    expectedVersion: number;
    decision: 'ACCEPT' | 'RECOUNT';
    /** Why the drawer held another amount: only with a difference that is accepted. */
    varianceCode?: string;
    varianceAccountId?: string;
}

/**
 * Accept a count or ask for another. The custodian never reviews, nor whoever
 * kept the drawer on the day of the count or since; whoever counted may
 * accept only a count that agrees with the books.
 */
export async function reviewErpCashCount(ctx: RequestContext, countId: string, input: ErpCashCountReview): Promise<{ count: ErpCashCountView; replayed: boolean }> {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpCashCount', countId);
    const accept = input.decision === 'ACCEPT';
    if (!accept && input.decision !== 'RECOUNT') cashInvalid('decision', 'Accept the count or ask for another.');
    const { c, view, names } = await runInTenantContext(ctx, async (db) => {
        const row = await readCount(db, ctx, countId);
        return { c: row, view: (await countViews(db, ctx, [row]))[0], names: await accountNames(db, ctx, [row.box.ledgerAccountId]) };
    });
    if (view.viewerKeptIt) await refuseKeeper(ctx, 'ErpCashCount', countId);
    const own = c.countedByUserId === ctx.userId;
    if (own && c.varianceMinor !== 0) await refuseKeeper(ctx, 'ErpCashCount', countId);
    if (!own) await assertErpTreasuryPerson(ctx, 'accounting_approve', 'ErpCashCount', countId);
    const posts = accept && c.varianceMinor !== 0;
    if (!posts && (input.varianceCode !== undefined || input.varianceAccountId !== undefined)) {
        cashInvalid('varianceCode', 'A reason and an account go only with an accepted difference.');
    }
    if (posts && !(ERP_CASH_VARIANCE_CODES as readonly unknown[]).includes(input.varianceCode)) cashInvalid('varianceCode', 'Say why the amounts differ, from the list.');
    if (posts && !isErpRecordId(input.varianceAccountId)) cashInvalid('varianceAccountId', 'Name the account that takes the difference.');

    const status = accept ? 'ACCEPTED' : 'RECOUNT';
    const varianceCode = posts ? (input.varianceCode as string) : null;
    const varianceAccountId = posts ? (input.varianceAccountId as string) : null;
    const mine = c.countStatus === status && c.reviewedByUserId === ctx.userId && c.version === input.expectedVersion + 1
        && c.varianceCode === varianceCode && c.varianceAccountId === varianceAccountId;
    if (mine) return { count: view, replayed: true };
    assertWaiting(c);
    if (c.version !== input.expectedVersion) throw erpStaleVersion('cash count', view);

    const day = dateAsDay(c.countDay);
    /** Under the book's lock: the box, its keeper and its books as they stand now. */
    const recheck = async (db: PrismaTx) => {
        assertWaiting(await readCount(db, ctx, c.id));
        const box = await readCashBox(db, ctx, c.cashBoxId);
        if (!accept) return box;
        const heldMinor = await postedBalance(db, ctx, box, day);
        if (heldMinor !== c.expectedMinor) {
            throw new ConflictError('The books moved on that day since the drawer was counted. Ask for another count.', {
                reason: 'ERP_CASH_COUNT_MOVED', expected: minorAsText(c.expectedMinor), now: minorAsText(heldMinor),
            });
        }
        return box;
    };
    const stamp = async (db: PrismaTx, journalId: string | null) => {
        const done = await db.erpCashCount.updateMany({
            where: { id: c.id, tenantId: ctx.tenantId, version: c.version, countStatus: 'COUNTED' },
            data: { countStatus: status, varianceCode, varianceAccountId, journalId, reviewedByUserId: ctx.userId as string, reviewedAt: new Date(), version: c.version + 1 },
        });
        if (done.count !== 1) assertWaiting(await readCount(db, ctx, c.id), true);
        await logEvent(db, ctx, {
            action: accept ? 'ERP_CASH_COUNT_ACCEPTED' : 'ERP_CASH_RECOUNT_ASKED', entityType: 'ErpCashCount', entityId: c.id,
            detailsJson: paymentAudit(accept ? 'erp_cash_count_accepted' : 'erp_cash_recount_asked', {
                bookId: c.bookId, cashBoxId: c.cashBoxId, day, variance: minorAsText(c.varianceMinor), currency: c.currency, varianceCode, journalId,
            }),
        });
    };
    let replayed = false;
    try {
        if (posts) {
            const variance = await runInTenantContext(ctx, (db) => readCounterAccount(db, ctx, c, 'varianceAccountId', varianceAccountId as string, day));
            const shortMinor = -c.varianceMinor;
            const amount = minorAsText(Math.abs(c.varianceMinor));
            const drawer = names.get(c.box.ledgerAccountId)?.code ?? '';
            const [debit, credit] = shortMinor > 0 ? [variance.code, drawer] : [drawer, variance.code];
            const journal = await postErpSourceEvent(ctx, c.bookId, {
                eventId: `erp_cash:${c.id}:settlement`, sourceSystem: ERP_CASH_SOURCE_SYSTEM, documentType: 'CASH_COUNT', sourceId: c.id, revision: 1, effectType: 'SETTLEMENT',
                entryDate: day, memo: 'Cash count difference',
                lines: [{ accountCode: debit, side: 'DEBIT', amount, currency: c.currency }, { accountCode: credit, side: 'CREDIT', amount, currency: c.currency }],
                precondition: async (db) => {
                    const box = await recheck(db);
                    await readCounterAccount(db, ctx, c, 'varianceAccountId', varianceAccountId as string, day);
                    if (shortMinor > 0) await assertCashCovers(db, ctx, box, day, shortMinor);
                },
                settle: (db, journalId) => stamp(db, journalId),
            });
            replayed = journal.replayed;
        } else {
            await runInTenantContext(ctx, async (db) => {
                await lockErpBook(db, c.bookId);
                await recheck(db);
                await stamp(db, null);
            });
        }
    } catch (err) {
        return rethrowPaymentGuard(err);
    }
    return runInTenantContext(ctx, async (db) => {
        const now = await readCount(db, ctx, c.id);
        if (now.reviewedByUserId !== ctx.userId) assertWaiting(now);
        return { count: (await countViews(db, ctx, [now]))[0], replayed };
    });
}

function assertWaiting(c: { countStatus: string }, always = false): void {
    if (always || c.countStatus !== 'COUNTED') throw new ConflictError('This count was already reviewed.', { reason: 'ERP_CASH_COUNT_REVIEWED', status: c.countStatus });
}
