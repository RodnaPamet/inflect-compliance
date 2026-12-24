/**
 * What a bank or a provider said about one payment (Inflect Business P21.3).
 *
 * A notice is a fact written once under its own key: the same key again
 * changes nothing, and the same key with other content is recorded nowhere
 * and audited. What it does to the payment is `noticeDecision`'s. It never
 * settles one: cash does, through an approved bank match
 * (`payment-settlement.ts`).
 *
 * A payment said to be rejected and then accepted is HELD. Its item may
 * already be in a new batch, and that retry stops with it, because a retry is
 * released only while what it retries still stands rejected.
 *
 * @module usecases/erp/payment-notices
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, badRequest, forbidden, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { minorAsText } from '@/lib/erp/ledger';
import { ERP_LINE_REJECT_CODES, auditMoney, noticeDecision, type ErpLineState, type ErpNoticeOutcome, type ErpNoticeState } from '@/lib/erp/payments';
import { lockErpBook } from './bank-accounts';
import { appendErpEffectUnconfirmedInTx } from './cutover/events';
import { paymentAudit, refuseOwnPayment, rethrowPaymentGuard } from './payment-guards';
import {
    assertErpCommandId,
    assertErpTreasury,
    assertErpTreasuryPerson,
    erpFingerprint,
    erpStaleVersion,
    isErpRecordId,
    mayReadPayrollPayments,
    recordErpDenial,
} from './policy';

/** The most payments of one batch, with room for what an answer repeats. */
export const ERP_PAYMENT_TX_TIMEOUT_MS = 30_000;
/** How far ahead of ERP's clock a bank's may be. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;
/** The most notices read back for one payment. */
const NOTICES_MAX = 200;
export const ERP_NOTICE_BY_PERSON = 'PERSON';

const lineSelect = {
    id: true, bookId: true, batchId: true, position: true, itemKind: true, openItemId: true, obligationId: true, payeeId: true, amountMinor: true,
    currency: true, endToEndRef: true, lineState: true, stateCode: true, providerLineRef: true, lastNoticeAt: true, holdOwnerUserId: true,
    settledMatchId: true, settledAt: true, retryOfInstructionId: true, version: true,
    batch: { select: { id: true, bookId: true, bankAccountId: true, batchKind: true, batchStatus: true, batchNumber: true, releasedByUserId: true, releasedAt: true } },
} satisfies Prisma.ErpPaymentInstructionSelect;
export type ErpPaymentLineRow = Prisma.ErpPaymentInstructionGetPayload<{ select: typeof lineSelect }>;

/** One payment as the API returns it: never the payee's name or account. */
export function paymentLineView(l: ErpPaymentLineRow) {
    return {
        id: l.id, batchId: l.batchId, batchNumber: l.batch.batchNumber, position: l.position, itemKind: l.itemKind, openItemId: l.openItemId, obligationId: l.obligationId,
        payeeId: l.payeeId, amount: minorAsText(l.amountMinor), currency: l.currency, endToEndRef: l.endToEndRef, state: l.lineState as ErpLineState, stateCode: l.stateCode,
        providerLineRef: l.providerLineRef, lastNoticeAt: l.lastNoticeAt, holdOwnerUserId: l.holdOwnerUserId, settledMatchId: l.settledMatchId, settledAt: l.settledAt,
        retryOfInstructionId: l.retryOfInstructionId, version: l.version,
    };
}
export type ErpPaymentLineView = ReturnType<typeof paymentLineView>;

export async function readPaymentLineInTx(db: PrismaTx, ctx: RequestContext, instructionId: string): Promise<ErpPaymentLineRow> {
    if (!isErpRecordId(instructionId)) throw notFound('Payment not found.');
    const row = await db.erpPaymentInstruction.findFirst({ where: { id: instructionId, tenantId: ctx.tenantId }, select: lineSelect });
    if (!row) throw notFound('Payment not found.');
    return row;
}

/** Refuse a salary payment to somebody who may not read salaries, recorded. */
export async function assertPaymentKindReadable(ctx: RequestContext, batchKind: string, entity: string, entityId: string): Promise<void> {
    if (batchKind !== 'PAYROLL' || mayReadPayrollPayments(ctx)) return;
    await recordErpDenial(ctx, entity, entityId, 'ERP_PAYROLL_VIEW_REQUIRED');
    throw forbidden('Salary payments are read and changed only by somebody who may see payroll.', { reason: 'ERP_PAYROLL_VIEW_REQUIRED' });
}

export interface ErpPaymentNoticeFacts {
    readonly key: string;
    readonly endToEndRef: string;
    readonly state: ErpNoticeState;
    readonly code: string | null;
    readonly at: Date;
    readonly providerLineRef?: string | null;
    /** What a person read it in. */
    readonly evidenceRef?: string | null;
}
export interface ErpNoticesApplied {
    readonly recorded: number;
    readonly replayed: number;
    /** Keys that came back with other content: nothing was recorded for them. */
    readonly keysReused: number;
    /** Notices about no payment of this batch. */
    readonly unplaced: number;
    readonly outcomes: Readonly<Record<string, ErpNoticeOutcome>>;
}

function noticeHash(lineId: string, n: ErpPaymentNoticeFacts): string {
    return erpFingerprint({ lineId, state: n.state, code: n.code, at: n.at.toISOString(), evidenceRef: n.evidenceRef ?? null });
}

/** The payment already made or prepared instead of each of these. */
export async function retriesOfInTx(db: PrismaTx, ctx: RequestContext, lineIds: readonly string[]): Promise<Map<string, { id: string; lineState: string }>> {
    if (lineIds.length === 0) return new Map();
    const rows = await db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, retryOfInstructionId: { in: [...lineIds] }, lineState: { not: 'WITHDRAWN' } },
        select: { id: true, lineState: true, retryOfInstructionId: true }, take: lineIds.length,
    });
    return new Map(rows.map((r) => [r.retryOfInstructionId as string, { id: r.id, lineState: r.lineState }]));
}

/**
 * Record what was said about a released batch's payments, oldest first, and
 * move each as `noticeDecision` says. The caller holds the book's lock.
 */
export async function applyNoticesInTx(
    db: PrismaTx,
    ctx: RequestContext,
    batch: { id: string; bookId: string; releasedByUserId: string | null },
    source: string,
    notices: readonly ErpPaymentNoticeFacts[],
    byPerson: boolean,
): Promise<ErpNoticesApplied> {
    const refs = [...new Set(notices.map((n) => n.endToEndRef))];
    const keys = [...new Set(notices.map((n) => n.key))];
    const rows = refs.length === 0 ? [] : await db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, batchId: batch.id, endToEndRef: { in: refs } }, select: lineSelect, take: refs.length,
    });
    const before = keys.length === 0 ? [] : await db.erpPaymentNotice.findMany({
        where: { tenantId: ctx.tenantId, noticeSource: source, noticeKey: { in: keys } }, select: { noticeKey: true, payloadHash: true }, take: keys.length,
    });
    const lineOf = new Map(rows.map((r) => [r.endToEndRef, r]));
    const hashOf = new Map(before.map((n) => [n.noticeKey, n.payloadHash]));
    const retries = await retriesOfInTx(db, ctx, rows.map((r) => r.id));
    const outcomes: Record<string, ErpNoticeOutcome> = {};
    let recorded = 0;
    let replayed = 0;
    let keysReused = 0;
    let unplaced = 0;
    let held: string | undefined;
    for (const n of [...notices].sort((a, b) => a.at.getTime() - b.at.getTime())) {
        const line = lineOf.get(n.endToEndRef);
        if (!line) { unplaced += 1; continue; }
        const payloadHash = noticeHash(line.id, n);
        const seen = hashOf.get(n.key);
        if (seen === payloadHash) { replayed += 1; continue; }
        if (seen !== undefined) {
            keysReused += 1;
            await logEvent(db, ctx, {
                action: 'ERP_PAYMENT_NOTICE_REFUSED', entityType: 'ErpPaymentInstruction', entityId: line.id,
                detailsJson: paymentAudit('erp_payment_notice_refused', { batchId: batch.id, source, state: n.state, reason: 'KEY_REUSED' }),
            });
            continue;
        }
        hashOf.set(n.key, payloadHash);
        const said = noticeDecision(
            { state: line.lineState as ErpLineState, stateCode: line.stateCode, lastNoticeAt: line.lastNoticeAt },
            { state: n.state, code: n.code, at: n.at, byPerson },
        );
        await db.erpPaymentNotice.create({
            data: {
                tenantId: ctx.tenantId, instructionId: line.id, noticeSource: source, noticeKey: n.key, noticeState: n.state, noticeCode: n.code, noticeAt: n.at,
                noticeEvidenceRef: n.evidenceRef ?? null, outcome: said.outcome, payloadHash, recordedByUserId: byPerson ? ctx.userId as string : null,
            },
        });
        recorded += 1;
        outcomes[line.id] = said.outcome;
        const newer = line.lastNoticeAt === null || n.at.getTime() > line.lastNoticeAt.getTime();
        const moves = said.state !== line.lineState || said.stateCode !== line.stateCode;
        // A later repeat still moves the clock on, so an older rejection
        // arriving after it stays late and does not free the item.
        if (!moves && !(said.outcome === 'NO_CHANGE' && line.lineState === 'ACCEPTED' && newer)) continue;
        const data = {
            lineState: said.state, stateCode: said.stateCode, holdOwnerUserId: said.state === 'UNKNOWN' ? line.holdOwnerUserId ?? batch.releasedByUserId : null,
            providerLineRef: n.providerLineRef ?? line.providerLineRef, lastNoticeAt: newer ? n.at : line.lastNoticeAt, version: line.version + 1,
        };
        const moved = await db.erpPaymentInstruction.updateMany({ where: { id: line.id, tenantId: ctx.tenantId, version: line.version }, data }).catch(rethrowPaymentGuard);
        if (moved.count !== 1) throw erpStaleVersion('payment', { id: line.id });
        const from = line.lineState;
        Object.assign(line, data);
        if (!moves) continue;
        const retry = retries.get(line.id);
        await logEvent(db, ctx, {
            action: said.state === 'UNKNOWN' ? 'ERP_PAYMENT_HELD' : `ERP_PAYMENT_${said.state}`, entityType: 'ErpPaymentInstruction', entityId: line.id,
            detailsJson: paymentAudit('erp_payment_notice', {
                batchId: batch.id, source, from, to: said.state, code: said.stateCode, currency: line.currency,
                ...auditMoney(line.batch.batchKind, { amount: minorAsText(line.amountMinor) }),
                ...(retry ? { retryInstructionId: retry.id, retryState: retry.lineState } : {}),
            }),
        });
        if (said.state === 'UNKNOWN') held ??= line.id;
    }
    // The batch is one task, so one of its held payments asks for the look.
    if (held) await appendErpEffectUnconfirmedInTx(db, ctx, { kind: 'PAYMENT_LINE', id: held });
    if (unplaced > 0) {
        await logEvent(db, ctx, {
            action: 'ERP_PAYMENT_NOTICE_REFUSED', entityType: 'ErpPaymentBatch', entityId: batch.id, detailsJson: paymentAudit('erp_payment_notice_refused', { source, reason: 'NO_SUCH_PAYMENT', count: unplaced }),
        });
    }
    return { recorded, replayed, keysReused, unplaced, outcomes };
}

export interface ErpPaymentNoticeInput {
    readonly expectedVersion: number;
    readonly state: 'ACCEPTED' | 'REJECTED';
    readonly code?: string | null;
    /** When the bank said it. */
    readonly at: string;
    /** Where it can be read again: a bank message's number, a file's name. */
    readonly evidenceRef: string;
    readonly commandId: string;
}

/**
 * Record what a person read at the bank: for a payment that left in a file,
 * or one a provider left held. Never whoever released the batch.
 */
export async function recordErpPaymentNotice(ctx: RequestContext, instructionId: string, input: ErpPaymentNoticeInput) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentInstruction', instructionId);
    const commandId = assertErpCommandId(input.commandId);
    if (input.state !== 'ACCEPTED' && input.state !== 'REJECTED') throw badRequest('Say ACCEPTED or REJECTED.', { reason: 'ERP_FIELD_INVALID', field: 'state' });
    const code = input.code ?? null;
    if (input.state === 'REJECTED' ? !(ERP_LINE_REJECT_CODES as readonly unknown[]).includes(code) : code !== null) {
        throw badRequest('A rejection names why, and an acceptance does not.', { reason: 'ERP_FIELD_INVALID', field: 'code' });
    }
    const evidenceRef = typeof input.evidenceRef === 'string' ? sanitizePlainText(input.evidenceRef).trim() : '';
    if (evidenceRef.length < 3 || evidenceRef.length > 200) throw badRequest('Say where the bank\'s word can be read, in 3 to 200 characters.', { reason: 'ERP_FIELD_INVALID', field: 'evidenceRef' });
    const at = new Date(input.at);
    if (typeof input.at !== 'string' || Number.isNaN(at.getTime()) || at.getTime() > Date.now() + CLOCK_SKEW_MS) {
        throw badRequest('Say when the bank said it, not later than now.', { reason: 'ERP_FIELD_INVALID', field: 'at' });
    }
    const before = await runInTenantContext(ctx, (db) => readPaymentLineInTx(db, ctx, instructionId));
    await assertPaymentKindReadable(ctx, before.batch.batchKind, 'ErpPaymentInstruction', instructionId);
    if (before.batch.releasedByUserId === ctx.userId) await refuseOwnPayment(ctx, 'ErpPaymentInstruction', instructionId);
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, before.bookId);
        const line = await readPaymentLineInTx(db, ctx, instructionId);
        const facts: ErpPaymentNoticeFacts = { key: commandId, endToEndRef: line.endToEndRef, state: input.state, code, at, evidenceRef };
        const known = await db.erpPaymentNotice.findFirst({
            where: { tenantId: ctx.tenantId, noticeSource: ERP_NOTICE_BY_PERSON, noticeKey: commandId }, select: { payloadHash: true, recordedByUserId: true, outcome: true },
        });
        if (known) {
            if (known.payloadHash !== noticeHash(line.id, facts) || known.recordedByUserId !== ctx.userId) {
                throw new ConflictError('That command id was used for another notice.', { reason: 'ERP_PAYMENT_NOTICE_COMMAND_REUSED' });
            }
            return { payment: paymentLineView(line), outcome: known.outcome as ErpNoticeOutcome, replayed: true };
        }
        if (line.version !== input.expectedVersion) throw erpStaleVersion('payment', paymentLineView(line));
        if (line.batch.batchStatus !== 'RELEASED' || !line.batch.releasedAt) throw new ConflictError('This payment has not left yet.', { reason: 'ERP_PAYMENT_NOT_RELEASED', state: line.lineState });
        if (at.getTime() < line.batch.releasedAt.getTime() - CLOCK_SKEW_MS) throw badRequest('The bank cannot have said it before the batch was released.', { reason: 'ERP_PAYMENT_NOTICE_TOO_EARLY', field: 'at' });
        if (line.lineState === 'SETTLED' || line.lineState === 'RETURNED') {
            throw new ConflictError('The bank statement already decided this payment.', { reason: 'ERP_PAYMENT_CASH_DECIDED', state: line.lineState });
        }
        const dispatch = await db.erpPaymentDispatch.findFirst({ where: { tenantId: ctx.tenantId, batchId: line.batchId }, select: { channel: true } });
        if (dispatch?.channel !== 'BANK_FILE' && line.lineState !== 'UNKNOWN') {
            throw new ConflictError('The provider speaks for this payment. A person decides it only while it is held.', { reason: 'ERP_PAYMENT_NOT_HELD', state: line.lineState });
        }
        const applied = await applyNoticesInTx(db, ctx, line.batch, ERP_NOTICE_BY_PERSON, [facts], true);
        return { payment: paymentLineView(await readPaymentLineInTx(db, ctx, instructionId)), outcome: applied.outcomes[line.id], replayed: false };
    });
}

/** One payment with everything said about it, newest first. */
export async function getErpPaymentInstruction(ctx: RequestContext, instructionId: string) {
    await assertErpTreasury(ctx, 'view', 'ErpPaymentInstruction', instructionId);
    const found = await runInTenantContext(ctx, async (db) => {
        const line = await readPaymentLineInTx(db, ctx, instructionId);
        const notices = await db.erpPaymentNotice.findMany({
            where: { tenantId: ctx.tenantId, instructionId: line.id },
            select: { id: true, noticeSource: true, noticeState: true, noticeCode: true, noticeAt: true, noticeEvidenceRef: true, outcome: true, recordedByUserId: true, createdAt: true },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: NOTICES_MAX,
        });
        return { line, notices };
    });
    await assertPaymentKindReadable(ctx, found.line.batch.batchKind, 'ErpPaymentInstruction', instructionId);
    return {
        payment: paymentLineView(found.line),
        notices: found.notices.map((n) => ({
            id: n.id, source: n.noticeSource, state: n.noticeState, code: n.noticeCode, at: n.noticeAt, evidenceRef: n.noticeEvidenceRef, outcome: n.outcome,
            recordedByUserId: n.recordedByUserId, recordedAt: n.createdAt,
        })),
    };
}
