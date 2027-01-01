/**
 * Cash vouchers of an ERP book (Inflect Business P21): money put into or
 * taken out of a drawer.
 *
 * A voucher is proposed by one person and decided by another. Approval posts
 * its journal and stamps it in ONE transaction under the book's lock, where
 * what the drawer holds is read again: a payment never takes it below zero on
 * its day or on a later one. A decided voucher never changes; a mistake is
 * put right by recording the opposite voucher, since a cash journal is never
 * reversed on its own.
 *
 * A voucher is NOT a fiscal receipt and nothing here issues one: a sale paid
 * in cash is registered on the fiscal device, and `fiscalReceiptRef` is only
 * the number somebody typed from it.
 *
 * @module usecases/erp/cash-vouchers
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { ERP_CASH_VOUCHER_KINDS, ERP_CASH_VOUCHER_REJECT_CODES, type ErpCashVoucherKind, type ErpCashVoucherStatus } from '@/lib/erp/cash';
import { minorAsText, parseAmountMinor } from '@/lib/erp/ledger';
import { isUnique, lockErpBook, readBankBook } from './bank-accounts';
import {
    accountNames, assertCashBoxActive, assertCashCovers, assertCashDay, cashInvalid, cashText, postedBalance, readCashBox,
    readCounterAccount, readOpenCashBook,
} from './cash-boxes';
import { ERP_CASH_SOURCE_SYSTEM, postErpSourceEvent } from './journals';
import { paymentAudit, refuseOwnPayment, rethrowPaymentGuard } from './payment-guards';
import {
    assertErpCommandId, assertErpTreasury, assertErpTreasuryPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId,
} from './policy';
import { assertErpEffectsOpenInTx } from './cutover/authority';

const MEMO_MAX = 500;
const REF_MAX = 60;

const voucherSelect = {
    id: true, bookId: true, cashBoxId: true, voucherNumber: true, voucherKind: true, amountMinor: true, currency: true, voucherDay: true, counterAccountId: true,
    documentRef: true, fiscalReceiptRef: true, voucherMemo: true, voucherStatus: true, voucherRejectCode: true, journalId: true, createdByUserId: true,
    decidedByUserId: true, decidedAt: true, commandHash: true, version: true, createdAt: true, box: { select: { boxLabel: true, ledgerAccountId: true } },
} satisfies Prisma.ErpCashVoucherSelect;
type VoucherRow = Prisma.ErpCashVoucherGetPayload<{ select: typeof voucherSelect }>;

async function voucherViews(db: PrismaTx, ctx: RequestContext, rows: readonly VoucherRow[]) {
    const names = await accountNames(db, ctx, rows.map((r) => r.counterAccountId));
    const person = isErpPerson(ctx);
    return rows.map((v) => {
        const proposed = v.voucherStatus === 'PROPOSED';
        return {
            id: v.id, bookId: v.bookId, cashBoxId: v.cashBoxId, cashBoxLabel: v.box.boxLabel, number: v.voucherNumber, kind: v.voucherKind as ErpCashVoucherKind,
            amount: minorAsText(v.amountMinor), currency: v.currency, day: dateAsDay(v.voucherDay),
            counterAccountId: v.counterAccountId, counterAccountCode: names.get(v.counterAccountId)?.code ?? null, counterAccountLabel: names.get(v.counterAccountId)?.label ?? null,
            documentRef: v.documentRef, memo: v.voucherMemo,
            /** A voucher is not a fiscal receipt; this is only the number somebody typed. */
            fiscalReceipt: { isFiscalReceipt: false as const, typedReference: v.fiscalReceiptRef },
            status: v.voucherStatus as ErpCashVoucherStatus, rejectCode: v.voucherRejectCode, journalId: v.journalId,
            createdByUserId: v.createdByUserId, decidedByUserId: v.decidedByUserId, decidedAt: v.decidedAt, version: v.version, createdAt: v.createdAt,
            can: { decide: proposed && person && holdsErpKey(ctx, 'accounting_approve') && v.createdByUserId !== ctx.userId },
        };
    });
}
export type ErpCashVoucherView = Awaited<ReturnType<typeof voucherViews>>[number];

async function readVoucher(db: PrismaTx, ctx: RequestContext, voucherId: string): Promise<VoucherRow> {
    if (!isErpRecordId(voucherId)) throw notFound('Cash voucher not found.');
    const row = await db.erpCashVoucher.findFirst({ where: { id: voucherId, tenantId: ctx.tenantId }, select: voucherSelect });
    if (!row) throw notFound('Cash voucher not found.');
    return row;
}

export interface ErpCashVouchersQuery {
    cashBoxId?: string;
    status?: ErpCashVoucherStatus;
    limit?: number;
    cursor?: string;
}

export async function listErpCashVouchers(ctx: RequestContext, bookId: string, query: ErpCashVouchersQuery = {}) {
    await assertErpTreasury(ctx, 'view', 'ErpBook', bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const rows = await db.erpCashVoucher.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(query.cashBoxId ? { cashBoxId: query.cashBoxId } : {}), ...(query.status ? { voucherStatus: query.status } : {}) },
            select: voucherSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        return { bookId, items: await voucherViews(db, ctx, page), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

/** One voucher, with what its drawer holds on its day while it waits. */
export async function getErpCashVoucher(ctx: RequestContext, voucherId: string) {
    await assertErpTreasury(ctx, 'view', 'ErpCashVoucher', voucherId);
    return runInTenantContext(ctx, async (db) => {
        const row = await readVoucher(db, ctx, voucherId);
        const [view] = await voucherViews(db, ctx, [row]);
        if (row.voucherStatus !== 'PROPOSED') return { ...view, drawer: null };
        const heldMinor = await postedBalance(db, ctx, await readCashBox(db, ctx, row.cashBoxId), dateAsDay(row.voucherDay));
        const after = row.voucherKind === 'RECEIPT' ? heldMinor + row.amountMinor : heldMinor - row.amountMinor;
        return { ...view, drawer: { heldOnDay: minorAsText(heldMinor), afterwards: minorAsText(after), short: after < 0 } };
    });
}

export interface ErpCashVoucherInput {
    commandId: string;
    cashBoxId: string;
    kind: ErpCashVoucherKind;
    /** Positive decimal text. */
    amount: string;
    /** The day the money moved, today or before. */
    day: string;
    counterAccountId: string;
    memo: string;
    documentRef?: string;
    /** The number of the fiscal receipt the device printed, if somebody has one. */
    fiscalReceiptRef?: string;
}

/** Record a voucher for somebody else to decide. Nothing is posted. */
export async function proposeErpCashVoucher(ctx: RequestContext, bookId: string, input: ErpCashVoucherInput) {
    try {
        return await proposeVoucher(ctx, bookId, input);
    } catch (err) {
        // The same command twice at once: the other one's voucher answers both.
        if (!isUnique(err)) return rethrowPaymentGuard(err);
        return proposeVoucher(ctx, bookId, input);
    }
}

async function proposeVoucher(ctx: RequestContext, bookId: string, input: ErpCashVoucherInput): Promise<{ voucher: ErpCashVoucherView; replayed: boolean }> {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const commandId = assertErpCommandId(input.commandId);
    if (!(ERP_CASH_VOUCHER_KINDS as readonly unknown[]).includes(input.kind)) cashInvalid('kind', 'A voucher is a receipt or a payment.');
    const amountMinor = parseAmountMinor(input.amount);
    if (amountMinor === null) cashInvalid('amount', 'An amount is positive decimal text with at most two decimals.', 'ERP_AMOUNT_PRECISION');
    const voucherMemo = cashText(input.memo);
    if (voucherMemo.length < 1 || voucherMemo.length > MEMO_MAX) cashInvalid('memo', 'Say what the money was for, in 1 to 500 characters.');
    const documentRef = cashText(input.documentRef).slice(0, REF_MAX) || null;
    const fiscalReceiptRef = cashText(input.fiscalReceiptRef).slice(0, REF_MAX) || null;
    const commandHash = erpFingerprint({
        by: ctx.userId ?? null, bookId, cashBoxId: input.cashBoxId, kind: input.kind, amountMinor, day: input.day, counterAccountId: input.counterAccountId,
        voucherMemo, documentRef, fiscalReceiptRef,
    });
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, bookId);
        const existing = await db.erpCashVoucher.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: voucherSelect });
        if (existing) {
            if (existing.commandHash !== commandHash) throw new ConflictError('That command id was used for another voucher.', { reason: 'ERP_COMMAND_REUSED' });
            return { voucher: (await voucherViews(db, ctx, [existing]))[0], replayed: true };
        }
        await readOpenCashBook(db, ctx, bookId);
        const box = await readCashBox(db, ctx, input.cashBoxId);
        if (box.bookId !== bookId) throw notFound('Cash box not found.');
        assertCashBoxActive(box);
        await assertCashDay(db, ctx, box, 'day', input.day);
        const counter = await readCounterAccount(db, ctx, box, 'counterAccountId', input.counterAccountId, input.day);
        const last = await db.erpCashVoucher.aggregate({ where: { tenantId: ctx.tenantId, cashBoxId: box.id }, _max: { voucherNumber: true } });
        const row = await db.erpCashVoucher.create({
            data: {
                tenantId: ctx.tenantId, bookId, cashBoxId: box.id, voucherNumber: (last._max.voucherNumber ?? 0) + 1, voucherKind: input.kind, amountMinor,
                currency: box.currency, voucherDay: dayAsDate(input.day), counterAccountId: counter.id, documentRef, fiscalReceiptRef, voucherMemo,
                createdByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: voucherSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_CASH_VOUCHER_PROPOSED', entityType: 'ErpCashVoucher', entityId: row.id,
            detailsJson: paymentAudit('erp_cash_voucher_proposed', {
                bookId, cashBoxId: box.id, number: row.voucherNumber, kind: input.kind, amount: minorAsText(amountMinor), currency: box.currency, day: input.day, counterAccountCode: counter.code,
            }),
        });
        return { voucher: (await voucherViews(db, ctx, [row]))[0], replayed: false };
    });
}

export type ErpCashVoucherDecision =
    | { expectedVersion: number; decision: 'APPROVE' }
    | { expectedVersion: number; decision: 'REJECT'; rejectCode: string };

/** Approve and post a voucher, or reject it: never by whoever recorded it. */
export async function decideErpCashVoucher(ctx: RequestContext, voucherId: string, input: ErpCashVoucherDecision): Promise<{ voucher: ErpCashVoucherView; replayed: boolean }> {
    await assertErpTreasuryPerson(ctx, 'accounting_approve', 'ErpCashVoucher', voucherId);
    const approve = input.decision === 'APPROVE';
    if (!approve && input.decision !== 'REJECT') cashInvalid('decision', 'Approve the voucher or reject it.');
    const rejectCode = input.decision === 'REJECT' ? input.rejectCode : null;
    if (rejectCode !== null && !(ERP_CASH_VOUCHER_REJECT_CODES as readonly string[]).includes(rejectCode)) cashInvalid('rejectCode', 'Say why, from the list.');
    const { v, box, counter, stale } = await runInTenantContext(ctx, async (db) => {
        const row = await readVoucher(db, ctx, voucherId);
        return {
            v: row, box: await readCashBox(db, ctx, row.cashBoxId), counter: await accountNames(db, ctx, [row.counterAccountId, row.box.ledgerAccountId]),
            stale: (await voucherViews(db, ctx, [row]))[0],
        };
    });
    if (v.createdByUserId === ctx.userId) await refuseOwnPayment(ctx, 'ErpCashVoucher', voucherId);
    const status = approve ? 'APPROVED' : 'REJECTED';
    const mine = v.voucherStatus === status && v.voucherRejectCode === rejectCode && v.decidedByUserId === ctx.userId && v.version === input.expectedVersion + 1;
    if (mine) return { voucher: stale, replayed: true };
    assertUndecided(v);
    if (v.version !== input.expectedVersion) throw erpStaleVersion('cash voucher', stale);

    const stamp = async (db: PrismaTx, journalId: string | null) => {
        const done = await db.erpCashVoucher.updateMany({
            where: { id: v.id, tenantId: ctx.tenantId, version: v.version, voucherStatus: 'PROPOSED' },
            data: { voucherStatus: status, voucherRejectCode: rejectCode, journalId, decidedByUserId: ctx.userId as string, decidedAt: new Date(), version: v.version + 1 },
        });
        if (done.count !== 1) assertUndecided(await readVoucher(db, ctx, v.id), true);
        await logEvent(db, ctx, {
            action: approve ? 'ERP_CASH_VOUCHER_APPROVED' : 'ERP_CASH_VOUCHER_REJECTED', entityType: 'ErpCashVoucher', entityId: v.id,
            detailsJson: paymentAudit(approve ? 'erp_cash_voucher_approved' : 'erp_cash_voucher_rejected', {
                bookId: v.bookId, cashBoxId: v.cashBoxId, number: v.voucherNumber, amount: minorAsText(v.amountMinor), currency: v.currency, journalId, rejectCode,
            }),
        });
    };
    let replayed = false;
    try {
        if (approve) {
            const day = dateAsDay(v.voucherDay);
            const [into, outOf] = v.voucherKind === 'RECEIPT' ? [v.box.ledgerAccountId, v.counterAccountId] : [v.counterAccountId, v.box.ledgerAccountId];
            const line = (accountId: string, side: 'DEBIT' | 'CREDIT') => ({
                accountCode: counter.get(accountId)?.code ?? '', side, amount: minorAsText(v.amountMinor), currency: v.currency, ...(v.documentRef ? { documentRef: v.documentRef } : {}),
            });
            const journal = await postErpSourceEvent(ctx, v.bookId, {
                eventId: `erp_cash:${v.id}:settlement`, sourceSystem: ERP_CASH_SOURCE_SYSTEM, documentType: 'CASH_VOUCHER', sourceId: v.id, revision: 1, effectType: 'SETTLEMENT',
                entryDate: day, memo: `Cash voucher ${v.voucherNumber}`, lines: [line(into, 'DEBIT'), line(outOf, 'CREDIT')],
                precondition: async (db) => {
                    assertUndecided(await readVoucher(db, ctx, v.id));
                    const now = await readCashBox(db, ctx, box.id);
                    assertCashBoxActive(now);
                    await assertCashDay(db, ctx, now, 'day', day);
                    await readCounterAccount(db, ctx, now, 'counterAccountId', v.counterAccountId, day);
                    if (v.voucherKind === 'PAYMENT') await assertCashCovers(db, ctx, now, day, v.amountMinor);
                    await assertErpEffectsOpenInTx(db, ctx, { bookId: v.bookId, domain: 'PAYMENTS', act: 'ISSUE' });
                },
                settle: (db, journalId) => stamp(db, journalId),
            });
            replayed = journal.replayed;
        } else {
            await runInTenantContext(ctx, async (db) => {
                await lockErpBook(db, v.bookId);
                await stamp(db, null);
            });
        }
    } catch (err) {
        return rethrowPaymentGuard(err);
    }
    return runInTenantContext(ctx, async (db) => {
        const now = await readVoucher(db, ctx, v.id);
        // Another approver's journal answers the same event: say whose decision stands.
        if (now.decidedByUserId !== ctx.userId) assertUndecided(now);
        return { voucher: (await voucherViews(db, ctx, [now]))[0], replayed };
    });
}

function assertUndecided(v: { voucherStatus: string }, always = false): void {
    if (always || v.voucherStatus !== 'PROPOSED') throw new ConflictError('This voucher was already decided.', { reason: 'ERP_CASH_VOUCHER_DECIDED', status: v.voucherStatus });
}
