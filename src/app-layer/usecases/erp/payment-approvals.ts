/**
 * Submitting and deciding a payment batch, and the check before it leaves
 * (Inflect Business P21.2).
 *
 * An approval is about exact content: every recipient with its whole account,
 * each amount, the currency and the day, hashed. The approver names the hash
 * they read, and their decision is sealed with a key the database does not
 * hold, so neither a row changed afterwards nor an approval written beside the
 * product releases anything.
 *
 * What is true at submission may not be true later. Approving and releasing
 * each ask everything again: accounts still verified, items still owed, limits
 * as they are now with the day's other batches, and at release whether each
 * approver still holds what approving takes.
 *
 * @module usecases/erp/payment-approvals
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { canonicalJson } from '@/lib/canonical-json';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { minorAsText } from '@/lib/erp/ledger';
import { ERP_BATCH_RETURN_CODES, ERP_LINE_RESERVING, ERP_LINE_RETRYABLE, auditMoney, limitDecision } from '@/lib/erp/payments';
import { permissionsForMembership } from '@/lib/permissions';
import { deriveSubkey } from '@/lib/security/encryption';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import { assertBankAccountActive, isUnique, readBankAccount, readBankBook } from './bank-accounts';
import {
    bookTodayInTx, contentHashOfBatchInTx, disputedItemsInTx, invalidPayment, itemDisputed, moveBatchInTx, onPaymentBatch, paymentBatchView, paymentRoomInTx,
    type ErpPaymentBatchLineRow, type ErpPaymentBatchRow,
} from './payment-batches';
import { paymentAudit } from './payment-guards';
import { limitInForceInTx, type ErpPaymentLimitRow } from './payment-limits';
import { assertSourcesPayableInTx } from './payment-sources';
import { closeApprovalTasksInTx, openApprovalTaskInTx, paymentTasksChanged } from './payment-tasks';
import { assertErpTreasuryPerson, erpStaleVersion, isErpRecordId } from './policy';
import { assertErpEffectsOpenInTx } from './cutover/authority';

export const ERP_PAYMENT_APPROVAL_CONTRACT = 'erp-payment-approval/1';
const DAY_MS = 86_400_000;

const conflict = (reason: string, message: string, more: Record<string, unknown> = {}) => new ConflictError(message, { reason, ...more });
const changed = () => conflict('ERP_PAYMENT_CONTENT_CHANGED', 'This batch is not what was read. Read it again before deciding.');
const ownBatch = () => forbidden('This is decided by somebody who did not prepare it.', { reason: 'ERP_PAYMENT_SELF_APPROVAL' });

// ─── The seal ─────────────────────────────────────────────────────────────

interface SealedDecision {
    readonly tenantId: string;
    readonly batchId: string;
    readonly revision: number;
    readonly contentHash: string;
    readonly approverUserId: string;
    readonly decision: string;
    readonly decidedAt: Date;
}

function sealOf(d: SealedDecision): string {
    return createHmac('sha256', deriveSubkey('erp-payment-approval')).update(canonicalJson({
        contract: ERP_PAYMENT_APPROVAL_CONTRACT, tenantId: d.tenantId, batchId: d.batchId, revision: d.revision, contentHash: d.contentHash,
        approverUserId: d.approverUserId, decision: d.decision, decidedAt: d.decidedAt.toISOString(),
    })).digest('hex');
}

function sealHolds(d: SealedDecision & { approvalSeal: string }): boolean {
    const expected = Buffer.from(sealOf(d), 'utf8');
    const stored = Buffer.from(d.approvalSeal, 'utf8');
    return expected.length === stored.length && timingSafeEqual(expected, stored);
}

// ─── Who may approve ──────────────────────────────────────────────────────

/**
 * The people of `userIds` who are active here now and hold what approving a batch of this
 * kind takes. A seat is asked for where one is named to approve, never here: an approval
 * given with a seat stands when the seat is taken back.
 */
async function ableApproversInTx(db: PrismaTx, ctx: RequestContext, batchKind: string, userIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await db.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, userId: { in: [...userIds] }, status: 'ACTIVE' },
        select: { userId: true, role: true, restrictedAccess: true, customRole: { select: { permissionsJson: true, baseRole: true } } }, take: userIds.length,
    });
    return new Set(rows.filter((m) => {
        const keys = permissionsForMembership(m);
        return keys.erp_accounting.view && keys.erp.treasury_view && keys.erp_accounting.accounting_approve && (batchKind !== 'PAYROLL' || keys.erp.payroll_view);
    }).map((m) => m.userId));
}

// ─── Whether it may be paid ───────────────────────────────────────────────

/** A batch somebody asked to have paid, or paid: a draft nobody submitted stops no other one. */
const ASKED_FOR = ['SUBMITTED', 'APPROVED', 'RELEASED'];

/**
 * What other batches from the account already pay on the day, so splitting a
 * payment moves nothing past the day's limit; and the part one approver alone
 * lets out, so splitting it does not avoid the second one either. A draft
 * counts only against a batch being submitted: it is checked itself when it
 * is, and must not hold up one that already was.
 */
async function otherBatchesThatDay(db: PrismaTx, ctx: RequestContext, b: ErpPaymentBatchRow, draftsToo: boolean): Promise<{ allMinor: number; onOneApprovalMinor: number }> {
    const sumOf = async (batch: Prisma.ErpPaymentBatchWhereInput): Promise<number> => {
        const sum = await db.erpPaymentInstruction.aggregate({
            where: {
                tenantId: ctx.tenantId, bookId: b.bookId, batchId: { not: b.id }, lineState: { in: [...ERP_LINE_RESERVING, 'SETTLED'] },
                batch: { is: { bankAccountId: b.bankAccountId, executionDay: b.executionDay, ...batch } },
            }, _sum: { amountMinor: true },
        });
        return sum._sum.amountMinor ?? 0;
    };
    return {
        allMinor: await sumOf(draftsToo ? {} : { batchStatus: { in: ASKED_FOR } }),
        onOneApprovalMinor: await sumOf({ requiredApprovals: 1, batchStatus: { in: ASKED_FOR } }),
    };
}

/** Everything a batch must still be to go on, or the one thing it is not. */
async function assertPayableInTx(
    db: PrismaTx, ctx: RequestContext, b: ErpPaymentBatchRow, lines: readonly ErpPaymentBatchLineRow[], now: Date, submitting = false,
): Promise<{ limit: ErpPaymentLimitRow; requiredApprovals: 1 | 2 }> {
    const total = lines.reduce((n, l) => n + l.amountMinor, 0);
    if (lines.length === 0 || lines.length !== b.lineCount || total !== b.totalMinor || lines.some((l) => l.lineState !== 'PREPARED')) {
        throw conflict('ERP_PAYMENT_BATCH_TOTALS', 'The payments in this batch do not add up to it. Edit it first.');
    }
    const book = await readBankBook(db, ctx, b.bookId);
    if (book.status !== 'OPEN') throw conflict('ERP_BOOK_ARCHIVED', 'This book is archived.');
    assertBankAccountActive(await readBankAccount(db, ctx, b.bankAccountId));
    const today = await bookTodayInTx(db, ctx, b.bookId, now);
    if (dateAsDay(b.executionDay) < today) throw conflict('ERP_PAYMENT_DAY_PAST', 'That payment day has passed.', { today });

    const payeeIds = [...new Set(lines.map((l) => l.payeeId))];
    const verified = await db.erpPayee.findMany({ where: { tenantId: ctx.tenantId, id: { in: payeeIds }, payeeStatus: 'VERIFIED' }, select: { id: true }, take: payeeIds.length });
    const known = new Set(verified.map((p) => p.id));
    const lost = lines.find((l) => !known.has(l.payeeId));
    if (lost) throw conflict('ERP_PAYEE_NOT_VERIFIED', 'Only a verified account is paid.', { payeeId: lost.payeeId, position: lost.position });

    const disputed = await disputedItemsInTx(db, ctx, lines.flatMap((l) => l.openItemId ?? []));
    const held = lines.find((l) => l.openItemId !== null && disputed.has(l.openItemId));
    if (held) throw itemDisputed({ itemId: held.openItemId, position: held.position });
    await assertSourcesPayableInTx(db, ctx, b.bookId, lines);

    const { roomMinor } = await paymentRoomInTx(db, ctx, { openItemIds: lines.flatMap((l) => l.openItemId ?? []), obligationIds: lines.flatMap((l) => l.obligationId ?? []) });
    for (const l of lines) {
        const itemId = (l.openItemId ?? l.obligationId) as string;
        if ((roomMinor.get(itemId) ?? -1) < 0) {
            throw conflict('ERP_PAYMENT_EXCEEDS', 'That is more than is still to pay and not already in a payment.', { itemId, position: l.position });
        }
    }
    const again = lines.flatMap((l) => l.retryOfInstructionId ?? []);
    if (again.length > 0) {
        const failed = await db.erpPaymentInstruction.count({ where: { tenantId: ctx.tenantId, id: { in: again }, lineState: { in: [...ERP_LINE_RETRYABLE] } } });
        if (failed !== new Set(again).size) {
            throw conflict('ERP_PAYMENT_RETRY_INVALID', 'A payment this batch makes again may have gone through after all. Settle that one first.');
        }
    }

    const limit = await limitInForceInTx(db, ctx, b.bankAccountId);
    if (!limit) throw conflict('ERP_PAYMENT_LIMIT_MISSING', 'This bank account has no payment limit in force.', { bankAccountId: b.bankAccountId });
    const others = await otherBatchesThatDay(db, ctx, b, submitting);
    const verdict = limitDecision(limit, lines.map((l) => l.amountMinor), others.allMinor, others.onOneApprovalMinor);
    if (!verdict.ok) throw conflict(verdict.reason, 'That is over the limit of this bank account.', { bankAccountId: b.bankAccountId });
    return { limit, requiredApprovals: verdict.requiredApprovals };
}

/** A limit tightened since submission asks for more people than the batch does. */
function assertEnoughAsked(b: ErpPaymentBatchRow, requiredNow: number): void {
    if (requiredNow > b.requiredApprovals) throw conflict('ERP_PAYMENT_LIMIT_CHANGED', 'The limit now asks for another approver. Edit the batch and submit it again.');
}

// ─── Submit ───────────────────────────────────────────────────────────────

/**
 * Ask for a batch's approval. Its content is fixed from here: any change is a
 * new revision. Naming an approver opens one task for them; anybody else who
 * may approve still can.
 */
export async function submitErpPaymentBatch(ctx: RequestContext, batchId: string, input: { expectedVersion: number; approverUserId?: string }) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentBatch', batchId);
    if (input.approverUserId !== undefined && !isErpRecordId(input.approverUserId)) invalidPayment('approverUserId', 'Name a person.');
    const me = ctx.userId as string;
    const done = await onPaymentBatch(ctx, batchId, async (db, b) => {
        if (b.batchStatus === 'SUBMITTED' && b.submittedByUserId === me && b.version === input.expectedVersion + 1) {
            return { batch: await paymentBatchView(db, ctx, b), replayed: true, tasks: 0 };
        }
        if (b.version !== input.expectedVersion) throw erpStaleVersion('payment batch', await paymentBatchView(db, ctx, b));
        if (b.batchStatus !== 'PREPARED') throw conflict('ERP_PAYMENT_BATCH_STATE', 'Only a prepared batch is submitted.', { status: b.batchStatus });
        const now = new Date();
        const { contentHash, lines } = await contentHashOfBatchInTx(db, ctx, b);
        const { limit, requiredApprovals } = await assertPayableInTx(db, ctx, b, lines, now, true);
        const preparedByUserIds = [...new Set([...b.preparedByUserIds, me])];
        const approver = input.approverUserId;
        if (approver !== undefined) {
            const invalid = conflict('ERP_PAYMENT_APPROVER_INVALID', 'Name somebody who may approve payments and did not prepare this batch.', { field: 'approverUserId' });
            if (preparedByUserIds.includes(approver) || !(await ableApproversInTx(db, ctx, b.batchKind, [approver])).has(approver)) throw invalid;
            await assertSeatsInTx(db, ctx, 'ERP', [approver], invalid);
        }
        const after = await moveBatchInTx(db, ctx, b, input.expectedVersion, {
            batchStatus: 'SUBMITTED', contentHash, limitId: limit.id, requiredApprovals, submittedByUserId: me, submittedAt: now, preparedByUserIds,
        });
        const taskId = approver === undefined ? null : await openApprovalTaskInTx(db, ctx, after, approver);
        await logEvent(db, ctx, {
            action: 'ERP_PAYMENT_BATCH_SUBMITTED', entityType: 'ErpPaymentBatch', entityId: b.id,
            detailsJson: paymentAudit('erp_payment_batch_submitted', {
                bookId: b.bookId, revision: b.revision, contentHash, limitId: limit.id, requiredApprovals, lineCount: b.lineCount, ...auditMoney(b.batchKind, { total: minorAsText(b.totalMinor) }), approverUserId: approver ?? null, taskId,
            }),
        });
        return { batch: await paymentBatchView(db, ctx, after), replayed: false, tasks: taskId ? 1 : 0 };
    });
    await paymentTasksChanged(ctx, done.tasks);
    return { batch: done.batch, replayed: done.replayed };
}

// ─── Decide ───────────────────────────────────────────────────────────────

export interface ErpPaymentDecisionInput {
    readonly expectedVersion: number;
    readonly decision: 'APPROVE' | 'RETURN';
    /** The hash of the content the approver read. */
    readonly contentHash: string;
    readonly returnCode?: string;
}

/**
 * One approver's decision on what they read. Approving needs the content to be
 * exactly that, in the row and rebuilt from the payments; sending it back does
 * not, so a batch somebody tampered with can still be stopped.
 */
export async function decideErpPaymentBatch(ctx: RequestContext, batchId: string, input: ErpPaymentDecisionInput) {
    await assertErpTreasuryPerson(ctx, 'accounting_approve', 'ErpPaymentBatch', batchId);
    if (input.decision !== 'APPROVE' && input.decision !== 'RETURN') invalidPayment('decision', 'Approve it or send it back.');
    if (input.decision === 'RETURN' ? !(ERP_BATCH_RETURN_CODES as readonly unknown[]).includes(input.returnCode) : input.returnCode !== undefined) {
        invalidPayment('returnCode', 'Say why from the list when you send it back, and only then.');
    }
    const me = ctx.userId as string;
    const done = await onPaymentBatch(ctx, batchId, async (db, b) => {
        if (b.preparedByUserIds.includes(me)) throw ownBatch();
        const mine = await db.erpPaymentApproval.findFirst({
            where: { tenantId: ctx.tenantId, batchId: b.id, approverUserId: me }, orderBy: { revision: 'desc' }, select: { revision: true, decision: true, contentHash: true, returnCode: true },
        });
        if (mine && b.version === input.expectedVersion + 1 && mine.decision === input.decision && mine.contentHash === input.contentHash && mine.returnCode === (input.returnCode ?? null)
            && mine.revision === (input.decision === 'APPROVE' ? b.revision : b.revision - 1)) {
            return { batch: await paymentBatchView(db, ctx, b), replayed: true, tasks: 0 };
        }
        if (mine?.revision === b.revision) throw conflict('ERP_PAYMENT_ALREADY_DECIDED', 'You already decided this batch. Another approver decides next.');
        if (b.version !== input.expectedVersion) throw erpStaleVersion('payment batch', await paymentBatchView(db, ctx, b));
        if (b.batchStatus !== 'SUBMITTED') throw conflict('ERP_PAYMENT_BATCH_STATE', 'Only a submitted batch is decided.', { status: b.batchStatus });
        if (b.contentHash === null || input.contentHash !== b.contentHash) throw changed();

        const decidedAt = new Date();
        let approvalDays = 0;
        if (input.decision === 'APPROVE') {
            const { contentHash, lines } = await contentHashOfBatchInTx(db, ctx, b);
            if (contentHash !== b.contentHash) throw changed();
            const { limit, requiredApprovals } = await assertPayableInTx(db, ctx, b, lines, decidedAt);
            assertEnoughAsked(b, requiredApprovals);
            approvalDays = limit.approvalDays;
            await assertErpEffectsOpenInTx(db, ctx, { bookId: b.bookId, domain: 'PAYMENTS', act: 'ISSUE' });
        }
        const row = { tenantId: ctx.tenantId, batchId: b.id, revision: b.revision, decision: input.decision, contentHash: b.contentHash, approverUserId: me, decidedAt };
        await db.erpPaymentApproval.create({ data: { ...row, returnCode: input.returnCode ?? null, approvalSeal: sealOf(row) } });
        const approvals = input.decision === 'RETURN' ? 0 : await db.erpPaymentApproval.count({
            where: { tenantId: ctx.tenantId, batchId: b.id, revision: b.revision, contentHash: b.contentHash, decision: 'APPROVE', approverUserId: { notIn: b.preparedByUserIds } },
        });
        const approved = approvals >= b.requiredApprovals;
        const after = await moveBatchInTx(db, ctx, b, input.expectedVersion, input.decision === 'RETURN'
            ? { batchStatus: 'PREPARED', revision: b.revision + 1, contentHash: null, submittedAt: null, submittedByUserId: null, limitId: null, requiredApprovals: 1 }
            : approved ? { batchStatus: 'APPROVED', approvedAt: decidedAt, approvalExpiresAt: new Date(decidedAt.getTime() + approvalDays * DAY_MS) } : {});
        // The first of two approvals ends only the approver's own task.
        const settled = input.decision === 'RETURN' || approved;
        const tasks = await closeApprovalTasksInTx(db, ctx, b.id, 'CLOSED', settled ? undefined : me);
        await logEvent(db, ctx, {
            action: input.decision === 'RETURN' ? 'ERP_PAYMENT_BATCH_RETURNED' : approved ? 'ERP_PAYMENT_BATCH_APPROVED' : 'ERP_PAYMENT_BATCH_APPROVAL_GIVEN', entityType: 'ErpPaymentBatch', entityId: b.id,
            detailsJson: paymentAudit('erp_payment_batch_decided', {
                decision: input.decision, revision: b.revision, contentHash: b.contentHash, approvals, requiredApprovals: b.requiredApprovals, code: input.returnCode ?? null, ...auditMoney(b.batchKind, { total: minorAsText(b.totalMinor) }),
            }),
        });
        return { batch: await paymentBatchView(db, ctx, after), replayed: false, tasks };
    }).catch((err: unknown) => {
        if (isUnique(err)) throw conflict('ERP_PAYMENT_ALREADY_DECIDED', 'You already decided this batch. Another approver decides next.');
        throw err;
    });
    await paymentTasksChanged(ctx, done.tasks);
    return { batch: done.batch, replayed: done.replayed };
}

// ─── Before it leaves ─────────────────────────────────────────────────────

/**
 * Whether an approved batch may leave now. Call it under the book's lock, on
 * the batch as read there. Nothing is taken from the row's own word: the
 * content is hashed again, every approval's seal recomputed and every approver
 * looked up.
 */
export async function assertReleasableInTx(db: PrismaTx, ctx: RequestContext, batch: ErpPaymentBatchRow, now: Date) {
    if (batch.batchStatus !== 'APPROVED' || batch.contentHash === null) throw conflict('ERP_PAYMENT_BATCH_STATE', 'Only an approved batch is released.', { status: batch.batchStatus });
    if (batch.approvalExpiresAt === null || batch.approvalExpiresAt.getTime() <= now.getTime()) {
        throw conflict('ERP_PAYMENT_APPROVAL_EXPIRED', 'The approval has expired. Edit the batch and submit it again.');
    }
    const { contentHash, lines } = await contentHashOfBatchInTx(db, ctx, batch);
    if (contentHash !== batch.contentHash) throw conflict('ERP_PAYMENT_CONTENT_CHANGED', 'This batch is not what was approved. It cannot leave.');

    const rows = await db.erpPaymentApproval.findMany({
        where: { tenantId: ctx.tenantId, batchId: batch.id, revision: batch.revision, decision: 'APPROVE' }, orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }], take: 20,
    });
    if (rows.some((a) => a.contentHash !== contentHash || !sealHolds(a))) {
        throw conflict('ERP_PAYMENT_SEAL_INVALID', 'An approval of this batch was not given here. It cannot leave.');
    }
    const approvals = rows.filter((a) => !batch.preparedByUserIds.includes(a.approverUserId));
    const { limit, requiredApprovals } = await assertPayableInTx(db, ctx, batch, lines, now);
    assertEnoughAsked(batch, requiredApprovals);
    const able = await ableApproversInTx(db, ctx, batch.batchKind, approvals.map((a) => a.approverUserId));
    const standing = approvals.filter((a) => able.has(a.approverUserId));
    if (standing.length < batch.requiredApprovals) {
        throw standing.length < approvals.length
            ? conflict('ERP_PAYMENT_APPROVER_STANDING', 'Somebody who approved this batch may no longer approve payments. Edit it and submit it again.')
            : conflict('ERP_PAYMENT_NOT_APPROVED', 'This batch does not have the approvals it needs.');
    }
    return { limit, lines, approvals: standing.map((a) => ({ approverUserId: a.approverUserId, decidedAt: a.decidedAt })) };
}
