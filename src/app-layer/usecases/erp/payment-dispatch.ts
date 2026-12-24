/**
 * Releasing an approved payment batch, once (Inflect Business P21.3).
 *
 * Release is a person's act, by somebody who prepared none of it. One
 * transaction under the book's lock checks the batch again, marks it
 * released, records the ONE dispatch it will ever have and marks its payments
 * sent. Only then is a provider asked, outside any transaction, so whatever
 * becomes of the process the attempt is on record and nothing sends again: a
 * second release returns the batch as it stands.
 *
 *   refused by the provider   every payment is rejected and may be paid anew
 *   answered                  each payment as the answer says; one it leaves
 *                             out is UNKNOWN
 *   anything else             UNKNOWN, held for a person, never sent again
 *
 * A bank file is built from the released rows and only its checksum is kept,
 * so downloading it again gives the same bytes and dispatches nothing. Once
 * one of its payments failed, went quiet, was paid or is paid again elsewhere
 * the file is closed: a bank pays every line of what it is given. Every file
 * and every request is a TEST one (`payment-brake.ts`).
 *
 * @module usecases/erp/payment-dispatch
 */
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { logger } from '@/lib/observability';
import { dateAsDay } from '@/lib/erp/books';
import { minorAsText } from '@/lib/erp/ledger';
import { ERP_LIVE_PAYMENTS_ACTIVE, ERP_PAYMENT_RELEASE_ACTIVE } from '@/lib/erp/payment-brake';
import { PAYMENT_FILE_FORMAT, TEST_DEBTOR_BIC, TEST_INITIATOR, paymentFile, testDebtorIban } from '@/lib/erp/payment-file';
import { PAYMENT_PROVIDERS, readProviderAnswer, type PaymentProviderName, type PaymentProviderResult, type PaymentRequest, type ProviderAnswer } from '@/lib/erp/payment-provider/contract';
import { paymentProviderFor } from '@/lib/erp/payment-provider/resolve';
import {
    ERP_HOLD_NO_ANSWER, ERP_PAYMENT_CHANNELS, auditMoney, bankFileStands, effectiveDispatchState, releaseChannelsOf,
    type ApprovedLine, type ErpBatchKind, type ErpDispatchState, type ErpLineState, type ErpPaymentChannel,
} from '@/lib/erp/payments';
import { lockErpBook } from './bank-accounts';
import { assertReleasableInTx } from './payment-approvals';
import { batchesPayingTaxInTx, contentHashOfBatchInTx, payeesOfLinesInTx, readErpPaymentBatch, readPaymentBatchInTx, type ErpPaymentBatchLineRow } from './payment-batches';
import { paymentAudit, refuseOwnPayment, rethrowPaymentGuard } from './payment-guards';
import { ERP_PAYMENT_TX_TIMEOUT_MS, applyNoticesInTx, assertPaymentKindReadable, retriesOfInTx } from './payment-notices';
import { lockForPaymentInTx } from './payment-obligations';
import { assertErpTreasuryPerson, erpStaleVersion, isErpRecordId } from './policy';
import { assertErpEffectsOpenInTx } from './cutover/authority';
import { appendErpEffectUnconfirmedInTx } from './cutover/events';

/** The state code of a payment in a batch its provider refused whole. */
export const ERP_PROVIDER_REFUSED = 'PROVIDER_REFUSED';

const headSelect = {
    id: true, bookId: true, batchKind: true, batchNumber: true, batchStatus: true, currency: true, executionDay: true, contentHash: true, totalMinor: true, lineCount: true,
    preparedByUserIds: true, releasedByUserId: true, releasedAt: true, version: true,
    dispatches: {
        select: {
            id: true, channel: true, provider: true, messageRef: true, contentHash: true, fileSha256: true, dispatchState: true, providerBatchRef: true, version: true, createdAt: true,
        },
    },
} satisfies Prisma.ErpPaymentBatchSelect;
type Head = Prisma.ErpPaymentBatchGetPayload<{ select: typeof headSelect }>;

async function readHead(db: PrismaTx, ctx: RequestContext, batchId: string): Promise<Head> {
    if (!isErpRecordId(batchId)) throw notFound('Payment batch not found.');
    const b = await db.erpPaymentBatch.findFirst({ where: { id: batchId, tenantId: ctx.tenantId }, select: headSelect });
    if (!b) throw notFound('Payment batch not found.');
    return b;
}

/** The key a provider knows the batch by, and the file's message id: one per batch, for good. */
function messageRefOf(b: { id: string; batchNumber: number }): string {
    return `B${b.batchNumber}-${b.id.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(-14)}`;
}

/** The payments as a bank reads them: each line with its payee's name and whole account. */
async function payableLinesInTx(db: PrismaTx, ctx: RequestContext, lines: readonly ErpPaymentBatchLineRow[]): Promise<ApprovedLine[]> {
    const payeeOf = await payeesOfLinesInTx(db, ctx, lines);
    return lines.map((l) => {
        const payee = payeeOf.get(l.payeeId);
        if (!payee) throw notFound('Payee not found.');
        return {
            position: l.position, itemKind: l.itemKind as ApprovedLine['itemKind'], itemId: (l.openItemId ?? l.obligationId) as string, payeeId: l.payeeId,
            payeeName: payee.payeeLegalName, payeeAccount: payee.payeeAccountNumber, payeeBic: payee.payeeBic, amountMinor: l.amountMinor, endToEndRef: l.endToEndRef, remittance: l.remittanceText,
        };
    });
}

/** The bank file of a released batch, from its stored rows. */
function fileOf(b: { currency: string; executionDay: Date }, messageRef: string, releasedAt: Date, lines: readonly ApprovedLine[]) {
    const made = paymentFile({
        messageRef, releasedAt, executionDay: dateAsDay(b.executionDay), currency: b.currency, debtorName: TEST_INITIATOR, debtorIban: testDebtorIban(), debtorBic: TEST_DEBTOR_BIC,
        live: ERP_LIVE_PAYMENTS_ACTIVE,
        lines: [...lines].sort((x, y) => x.position - y.position).map((l) => ({
            endToEndRef: l.endToEndRef, amountMinor: l.amountMinor, payeeName: l.payeeName, payeeAccount: l.payeeAccount, payeeBic: l.payeeBic, remittance: l.remittance,
        })),
    });
    if (!made.ok) throw new ConflictError('The bank file cannot say this batch.', { reason: 'ERP_PAYMENT_FILE_INVALID', problem: made.problem, line: made.line });
    return { name: made.name, body: made.body, sha256: createHash('sha256').update(made.body, 'utf8').digest('hex') };
}

function requestOf(b: { currency: string; executionDay: Date }, idempotencyKey: string, lines: readonly ApprovedLine[]): PaymentRequest {
    return {
        idempotencyKey, environment: 'TEST', executionDay: dateAsDay(b.executionDay), currency: b.currency,
        lines: lines.map((l) => ({ endToEndRef: l.endToEndRef, amountMinor: l.amountMinor, payeeName: l.payeeName, payeeAccount: l.payeeAccount, payeeBic: l.payeeBic, remittance: l.remittance })),
    };
}

// ─── Release ──────────────────────────────────────────────────────────────

export interface ErpPaymentReleaseInput {
    readonly expectedVersion: number;
    readonly channel: ErpPaymentChannel;
    readonly provider?: PaymentProviderName | null;
}

/** Whether this batch already left this way; a refusal when it left another. */
function leftAlready(b: Head, channel: ErpPaymentChannel, provider: string | null): boolean {
    if (b.batchStatus !== 'RELEASED') return false;
    const d = b.dispatches[0];
    if (d?.channel !== channel || d.provider !== provider) {
        throw new ConflictError('This batch was already released another way.', { reason: 'ERP_PAYMENT_ALREADY_RELEASED', channel: d?.channel ?? null });
    }
    return true;
}

export async function releaseErpPaymentBatch(ctx: RequestContext, batchId: string, input: ErpPaymentReleaseInput) {
    await assertErpTreasuryPerson(ctx, 'accounting_approve', 'ErpPaymentBatch', batchId);
    if (!(ERP_PAYMENT_CHANNELS as readonly unknown[]).includes(input.channel)) throw badRequest('Unknown payment channel.', { reason: 'ERP_FIELD_INVALID', field: 'channel' });
    const provider = input.provider ?? null;
    if (input.channel === 'PROVIDER' ? !(PAYMENT_PROVIDERS as readonly unknown[]).includes(provider) : provider !== null) {
        throw badRequest('A provider is named only when a provider sends the batch.', { reason: 'ERP_FIELD_INVALID', field: 'provider' });
    }
    const before = await runInTenantContext(ctx, (db) => readHead(db, ctx, batchId));
    await assertPaymentKindReadable(ctx, before.batchKind, 'ErpPaymentBatch', batchId);
    if (before.preparedByUserIds.includes(ctx.userId as string)) await refuseOwnPayment(ctx, 'ErpPaymentBatch', batchId);
    if (leftAlready(before, input.channel, provider)) return { batch: await readErpPaymentBatch(ctx, batchId), replayed: true };
    if (!ERP_PAYMENT_RELEASE_ACTIVE) {
        throw new ConflictError('Releasing payments is paused. What already left stays readable and reconcilable.', { reason: 'ERP_PAYMENT_RELEASE_PAUSED' });
    }

    const sent = await runInTenantContext(ctx, async (db) => {
        await lockForPaymentInTx(db, ctx, before.bookId, before.batchKind);
        const head = await readHead(db, ctx, batchId);
        if (leftAlready(head, input.channel, provider)) return null;
        if (head.version !== input.expectedVersion) throw erpStaleVersion('payment batch', { id: head.id, version: head.version, status: head.batchStatus });
        if (!releaseChannelsOf(head.batchKind as ErpBatchKind, (await batchesPayingTaxInTx(db, ctx, [head])).has(head.id)).includes(input.channel)) {
            throw new ConflictError('How a tax payment is written in a bank file is not confirmed. Pay it another way.', { reason: 'ERP_PAYMENT_FILE_TAX_UNCONFIRMED' });
        }
        const now = new Date();
        const lines = await payableLinesInTx(db, ctx, (await assertReleasableInTx(db, ctx, await readPaymentBatchInTx(db, ctx, batchId), now)).lines);
        const messageRef = messageRefOf(head);
        const file = input.channel === 'BANK_FILE' ? fileOf(head, messageRef, now, lines) : null;
        await assertErpEffectsOpenInTx(db, ctx, { bookId: head.bookId, domain: 'PAYMENTS', act: 'SEND' });
        const moved = await db.erpPaymentBatch.updateMany({
            where: { id: head.id, tenantId: ctx.tenantId, batchStatus: 'APPROVED', version: head.version },
            data: { batchStatus: 'RELEASED', releasedByUserId: ctx.userId as string, releasedAt: now, version: head.version + 1 },
        }).catch(rethrowPaymentGuard);
        if (moved.count !== 1) throw erpStaleVersion('payment batch', { id: head.id });
        await db.erpPaymentDispatch.create({
            data: {
                tenantId: ctx.tenantId, batchId: head.id, channel: input.channel, provider, messageRef, contentHash: head.contentHash as string, sentByUserId: ctx.userId as string,
                ...(file ? { fileFormat: PAYMENT_FILE_FORMAT, fileSha256: file.sha256, dispatchState: 'SENT', answeredAt: now } : {}),
            },
        }).catch(rethrowPaymentGuard);
        const left = await db.erpPaymentInstruction.updateMany({
            where: { tenantId: ctx.tenantId, batchId: head.id, lineState: 'PREPARED' }, data: { lineState: 'DISPATCHED', version: { increment: 1 } },
        }).catch(rethrowPaymentGuard);
        if (left.count !== head.lineCount || left.count !== lines.length) throw new ConflictError('The batch does not hold the payments that were approved.', { reason: 'ERP_PAYMENT_BATCH_TOTALS' });
        await logEvent(db, ctx, {
            action: 'ERP_PAYMENT_BATCH_RELEASED', entityType: 'ErpPaymentBatch', entityId: head.id,
            detailsJson: paymentAudit('erp_payment_batch_released', {
                bookId: head.bookId, kind: head.batchKind, channel: input.channel, provider, payments: left.count, currency: head.currency, ...auditMoney(head.batchKind, { total: minorAsText(head.totalMinor) }),
                contentHash: head.contentHash, ...(file ? { fileSha256: file.sha256 } : {}),
            }),
        });
        return { request: requestOf(head, messageRef, lines) };
    }, { timeout: ERP_PAYMENT_TX_TIMEOUT_MS });

    if (sent && provider !== null) {
        await settleAnswer(ctx, batchId, await ask(provider as PaymentProviderName, 'submit', sent.request), 'SUBMIT');
    }
    return { batch: await readErpPaymentBatch(ctx, batchId), replayed: sent === null };
}

// ─── A provider's answer ──────────────────────────────────────────────────

/** What one call to a provider came to. Only `REFUSED` says nothing was taken. */
type Asked =
    | { readonly kind: 'ANSWER'; readonly answer: ProviderAnswer }
    | { readonly kind: 'REFUSED'; readonly code: string }
    | { readonly kind: 'NONE'; readonly why: 'TIMEOUT' | 'UNAVAILABLE' | 'THREW' | 'UNREADABLE' | 'NOT_RECORDED' };

async function ask(provider: PaymentProviderName, verb: 'submit' | 'statusOf', request: PaymentRequest): Promise<Asked> {
    let result: PaymentProviderResult;
    try {
        result = await paymentProviderFor(provider)[verb](request);
    } catch (err) {
        logger.warn('erp: a payment provider call failed', { provider, verb, error: err instanceof Error ? err.name : 'unknown' });
        return { kind: 'NONE', why: 'THREW' };
    }
    if (!result.ok) {
        if (result.failure !== 'REFUSED') return { kind: 'NONE', why: result.failure };
        return { kind: 'REFUSED', code: /^[A-Z0-9_]{2,40}$/.test(result.code) ? result.code : 'OTHER' };
    }
    const answer = readProviderAnswer(result.value);
    return answer ? { kind: 'ANSWER', answer } : { kind: 'NONE', why: 'UNREADABLE' };
}

/** Hold every payment nothing was said about, in its releaser's name. */
async function holdUnanswered(db: PrismaTx, ctx: RequestContext, b: Head): Promise<number> {
    const held = await db.erpPaymentInstruction.updateMany({
        where: { tenantId: ctx.tenantId, batchId: b.id, lineState: 'DISPATCHED' },
        data: { lineState: 'UNKNOWN', stateCode: ERP_HOLD_NO_ANSWER, holdOwnerUserId: b.releasedByUserId, version: { increment: 1 } },
    }).catch(rethrowPaymentGuard);
    if (held.count > 0) {
        await logEvent(db, ctx, {
            action: 'ERP_PAYMENT_HELD', entityType: 'ErpPaymentBatch', entityId: b.id, detailsJson: paymentAudit('erp_payment_held', { payments: held.count, code: ERP_HOLD_NO_ANSWER, holdOwnerUserId: b.releasedByUserId }),
        });
        // One payment stands for the batch: its controllers get one task for all of them.
        const one = await db.erpPaymentInstruction.findFirst({ where: { tenantId: ctx.tenantId, batchId: b.id, lineState: 'UNKNOWN' }, orderBy: { id: 'asc' }, select: { id: true } });
        if (one) await appendErpEffectUnconfirmedInTx(db, ctx, { kind: 'PAYMENT_LINE', id: one.id });
    }
    return held.count;
}

/**
 * Record what a provider said. The dispatch is read again under the lock: an
 * answer that comes after somebody recorded it lost still fills in what it
 * knows, and one that arrives twice changes nothing.
 */
async function settleAnswer(ctx: RequestContext, batchId: string, asked: Asked, verb: 'SUBMIT' | 'STATUS'): Promise<void> {
    await runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, (await readHead(db, ctx, batchId)).bookId);
        const b = await readHead(db, ctx, batchId);
        const d = b.dispatches[0];
        if (!d || d.provider === null) return;
        const moveTo = async (dispatchState: ErpDispatchState, more: { refusalCode?: string; providerBatchRef?: string | null; answeredAt?: Date } = {}): Promise<void> => {
            const moved = await db.erpPaymentDispatch.updateMany({ where: { id: d.id, tenantId: ctx.tenantId, version: d.version }, data: { dispatchState, ...more, version: d.version + 1 } }).catch(rethrowPaymentGuard);
            if (moved.count !== 1) throw erpStaleVersion('payment dispatch', { id: d.id });
        };
        const said = (outcome: string, more: Record<string, unknown> = {}) => logEvent(db, ctx, {
            action: 'ERP_PAYMENT_PROVIDER_ANSWERED', entityType: 'ErpPaymentBatch', entityId: b.id, detailsJson: paymentAudit('erp_payment_provider_answered', { provider: d.provider, verb, outcome, dispatchState: d.dispatchState, ...more }),
        });
        if (asked.kind === 'ANSWER' && asked.answer.known) {
            if (d.dispatchState === 'SENDING' || d.dispatchState === 'UNKNOWN') await moveTo('SENT', { providerBatchRef: asked.answer.batchRef, answeredAt: new Date() });
            const applied = await applyNoticesInTx(db, ctx, b, d.provider, asked.answer.notices.map((n) => ({ key: n.noticeId, endToEndRef: n.endToEndRef, state: n.state, code: n.code, at: n.at, providerLineRef: n.providerLineRef })), false);
            await holdUnanswered(db, ctx, b);
            await said('ANSWERED', { recorded: applied.recorded, replayed: applied.replayed, keysReused: applied.keysReused, unplaced: applied.unplaced });
            return;
        }
        if (asked.kind === 'REFUSED' && verb === 'SUBMIT' && d.dispatchState === 'SENDING') {
            await moveTo('REFUSED', { refusalCode: asked.code, answeredAt: new Date() });
            const refused = await db.erpPaymentInstruction.updateMany({
                where: { tenantId: ctx.tenantId, batchId: b.id, lineState: 'DISPATCHED' }, data: { lineState: 'REJECTED', stateCode: ERP_PROVIDER_REFUSED, version: { increment: 1 } },
            }).catch(rethrowPaymentGuard);
            await said('REFUSED', { code: asked.code, payments: refused.count });
            return;
        }
        // Silence, an unreadable answer, "no such batch", or a refusal that
        // came after the batch was held: none of them says what became of it.
        if (d.dispatchState === 'SENDING') {
            await moveTo('UNKNOWN');
            await holdUnanswered(db, ctx, b);
        }
        await said(asked.kind === 'ANSWER' ? 'NOT_KNOWN' : asked.kind === 'REFUSED' ? 'REFUSED_LATE' : asked.why);
    }, { timeout: ERP_PAYMENT_TX_TIMEOUT_MS });
}

/**
 * Ask a provider what became of a batch, by the key it was sent under. It
 * sends nothing. A release whose process died before an answer is recorded
 * as unknown here first; one still being answered is left to it.
 */
export async function refreshErpPaymentStatus(ctx: RequestContext, batchId: string) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentBatch', batchId);
    const found = await runInTenantContext(ctx, async (db) => {
        const b = await readHead(db, ctx, batchId);
        const d = b.dispatches[0];
        if (b.batchStatus !== 'RELEASED' || !d) throw new ConflictError('This batch has not left yet.', { reason: 'ERP_PAYMENT_NOT_RELEASED', status: b.batchStatus });
        if (d.provider === null) throw new ConflictError('This batch left in a bank file. Record what the bank says on each payment.', { reason: 'ERP_PAYMENT_NO_PROVIDER' });
        const state = effectiveDispatchState(d.dispatchState as ErpDispatchState, d.createdAt, new Date());
        const { lines } = await contentHashOfBatchInTx(db, ctx, await readPaymentBatchInTx(db, ctx, batchId));
        return { b, d, state, lines: await payableLinesInTx(db, ctx, lines) };
    });
    await assertPaymentKindReadable(ctx, found.b.batchKind, 'ErpPaymentBatch', batchId);
    if (found.state === 'SENDING' || found.state === 'REFUSED') return { batch: await readErpPaymentBatch(ctx, batchId), asked: false };
    if (found.d.dispatchState === 'SENDING') await settleAnswer(ctx, batchId, { kind: 'NONE', why: 'NOT_RECORDED' }, 'SUBMIT');
    const asked = await ask(found.d.provider as PaymentProviderName, 'statusOf', requestOf(found.b, found.d.messageRef, found.lines));
    await settleAnswer(ctx, batchId, asked, 'STATUS');
    return { batch: await readErpPaymentBatch(ctx, batchId), asked: true };
}

// ─── The bank file ────────────────────────────────────────────────────────

/** What exporting came to: the file, or why it is not given out. */
type Exported = { readonly file: ReturnType<typeof fileOf> } | { readonly refused: 'OUT_OF_DATE' | 'ALTERED' };

/**
 * A released batch's bank file, the same bytes every time, while it still says
 * what is to be paid. Sends nothing and moves nothing. The payments are read
 * under the book's lock, so a rejection or a new batch that pays one again is
 * either seen here or waits.
 */
export async function exportErpPaymentFile(ctx: RequestContext, batchId: string): Promise<{ filename: string; body: string; sha256: string }> {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentBatch', batchId);
    const before = await runInTenantContext(ctx, (db) => readHead(db, ctx, batchId));
    await assertPaymentKindReadable(ctx, before.batchKind, 'ErpPaymentBatch', batchId);
    const done = await runInTenantContext(ctx, async (db): Promise<Exported> => {
        await lockErpBook(db, before.bookId);
        const head = await readHead(db, ctx, batchId);
        const d = head.dispatches[0];
        if (head.batchStatus !== 'RELEASED' || !head.releasedAt || !d) throw new ConflictError('This batch has not left yet.', { reason: 'ERP_PAYMENT_NOT_RELEASED', status: head.batchStatus });
        if (d.channel !== 'BANK_FILE') throw new ConflictError('This batch was sent by a provider and has no bank file.', { reason: 'ERP_PAYMENT_NO_FILE' });
        await assertErpEffectsOpenInTx(db, ctx, { bookId: before.bookId, domain: 'PAYMENTS', act: 'SEND' });
        const { contentHash, lines } = await contentHashOfBatchInTx(db, ctx, await readPaymentBatchInTx(db, ctx, batchId));
        const retries = await retriesOfInTx(db, ctx, lines.map((l) => l.id));
        const stands = bankFileStands(lines.map((l) => ({ state: l.lineState as ErpLineState, retried: retries.has(l.id) })));
        const made = stands ? fileOf(head, d.messageRef, head.releasedAt, await payableLinesInTx(db, ctx, lines)) : null;
        const refused = made === null ? 'OUT_OF_DATE' as const : contentHash !== d.contentHash || made.sha256 !== d.fileSha256 ? 'ALTERED' as const : null;
        await logEvent(db, ctx, {
            action: refused ? 'ERP_PAYMENT_FILE_REFUSED' : 'ERP_PAYMENT_FILE_EXPORTED', entityType: 'ErpPaymentBatch', entityId: batchId,
            detailsJson: paymentAudit(refused ? 'erp_payment_file_refused' : 'erp_payment_file_exported', {
                format: PAYMENT_FILE_FORMAT, sha256: made?.sha256 ?? d.fileSha256, payments: lines.length, currency: head.currency,
                ...auditMoney(head.batchKind, { total: minorAsText(head.totalMinor) }), ...(refused ? { reason: refused } : {}),
            }),
        });
        return made === null ? { refused: 'OUT_OF_DATE' } : refused ? { refused } : { file: made };
    }, { timeout: ERP_PAYMENT_TX_TIMEOUT_MS });
    if ('refused' in done) {
        throw done.refused === 'OUT_OF_DATE'
            ? new ConflictError('Some payments in this file were already answered, paid or made again. Do not send it again.', { reason: 'ERP_PAYMENT_FILE_OUT_OF_DATE' })
            : new ConflictError('The file no longer matches the one released. Do not send it.', { reason: 'ERP_PAYMENT_FILE_ALTERED' });
    }
    return { filename: done.file.name, body: done.file.body, sha256: done.file.sha256 };
}
