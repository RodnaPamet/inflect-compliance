/**
 * Payment batches (Inflect Business P21.2): what leaves together from one bank
 * account on one day, to accounts somebody verified.
 *
 * A batch is prepared, submitted, approved and released, each by a recorded
 * act. Whoever created, edited or submitted it stays named on it and never
 * approves or releases it. Editing one that is submitted or approved makes a
 * new revision, and no earlier approval counts for it. What a line pays is
 * held from the moment it is prepared, so an item is in payments once.
 *
 * Salary batches show who they pay only to somebody who may read payroll.
 *
 * @module usecases/erp/payment-batches
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { AppError, ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { minorAsText, parseAmountMinor } from '@/lib/erp/ledger';
import { toBankText } from '@/lib/erp/payment-file';
import { ERP_PAYMENT_RELEASE_ACTIVE } from '@/lib/erp/payment-brake';
import {
    ERP_BATCH_CANCEL_CODES, ERP_BATCH_KINDS, ERP_BATCH_LINES_MAX, ERP_LINE_RESERVING, ERP_LINE_RETRYABLE, ERP_LINE_SETTLEABLE, approvedContentOf,
    auditMoney, bankFileStands, endToEndRefOf, releaseChannelsOf,
    type ErpBatchKind, type ErpBatchStatus, type ErpLineState,
} from '@/lib/erp/payments';
import { localDateOf } from '@/lib/tasks/deadline';
import { assertBankAccountActive, isUnique, readBankAccount, readBankBook } from './bank-accounts';
import { paymentAudit, refuseOwnPayment, rethrowPaymentGuard } from './payment-guards';
import { lockForPaymentInTx } from './payment-obligations';
import { assertErpPayrollPayments } from './payment-payees';
import { doubtedAmountsInTx } from './payment-sources';
import { closeApprovalTasksInTx, paymentTasksChanged } from './payment-tasks';
import {
    assertErpCommandId, assertErpTreasury, assertErpTreasuryPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, mayReadPayrollPayments,
} from './policy';
import { erpIbanHash } from './supplier-bills';

/** How far ahead a batch may be dated. */
export const ERP_PAYMENT_DAYS_AHEAD_MAX = 366;
const TX = { timeout: 30_000 };
/** A withdrawn line an edit took out, and one that went with its batch. */
const EDITED_OUT = 'EDITED_OUT';
const BATCH_CANCELLED = 'BATCH_CANCELLED';

export const paymentBatchSelect = {
    id: true, tenantId: true, bookId: true, bankAccountId: true, batchNumber: true, batchKind: true, currency: true, executionDay: true, batchStatus: true, revision: true,
    contentHash: true, totalMinor: true, lineCount: true, preparedByUserIds: true, createdByUserId: true, limitId: true, requiredApprovals: true, submittedByUserId: true,
    submittedAt: true, approvedAt: true, approvalExpiresAt: true, releasedByUserId: true, releasedAt: true, cancelledByUserId: true, cancelledAt: true, cancelCode: true,
    commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpPaymentBatchSelect;
export type ErpPaymentBatchRow = Prisma.ErpPaymentBatchGetPayload<{ select: typeof paymentBatchSelect }>;

const lineSelect = {
    id: true, position: true, itemKind: true, openItemId: true, obligationId: true, payeeId: true, amountMinor: true, endToEndRef: true, remittanceText: true, lineState: true,
    stateCode: true, holdOwnerUserId: true, settledMatchId: true, settledAt: true, retryOfInstructionId: true, version: true,
} satisfies Prisma.ErpPaymentInstructionSelect;
export type ErpPaymentBatchLineRow = Prisma.ErpPaymentInstructionGetPayload<{ select: typeof lineSelect }>;

export function invalidPayment(field: string, message: string, reason = 'ERP_FIELD_INVALID'): never {
    throw badRequest(message, { reason, field });
}

export async function readPaymentBatchInTx(db: PrismaTx, ctx: RequestContext, batchId: string): Promise<ErpPaymentBatchRow> {
    const row = isErpRecordId(batchId) ? await db.erpPaymentBatch.findFirst({ where: { id: batchId, tenantId: ctx.tenantId }, select: paymentBatchSelect }) : null;
    if (!row) throw notFound('Payment batch not found.');
    return row;
}

/** The lines a batch pays: all but those taken out of it. A cancelled batch keeps the ones it was cancelled with. */
export async function batchLinesInTx(db: PrismaTx, ctx: RequestContext, batchId: string): Promise<ErpPaymentBatchLineRow[]> {
    return db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, batchId, OR: [{ lineState: { not: 'WITHDRAWN' } }, { stateCode: BATCH_CANCELLED }] },
        select: lineSelect, orderBy: { position: 'asc' }, take: ERP_BATCH_LINES_MAX,
    });
}

/** Today where the book is kept. */
export async function bookTodayInTx(db: PrismaTx, ctx: RequestContext, bookId: string, now: Date): Promise<string> {
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { timeZone: true } });
    if (!book) throw notFound('Book not found.');
    return localDateOf(now, book.timeZone);
}

/**
 * The payees of these lines with their whole accounts, each checked against
 * the hash recorded when it was entered: an account put in another payee's
 * place reads as a good account, and is paid nothing.
 */
export async function payeesOfLinesInTx(db: PrismaTx, ctx: RequestContext, lines: ReadonlyArray<{ payeeId: string }>) {
    const ids = [...new Set(lines.map((l) => l.payeeId))];
    const payees = ids.length === 0 ? [] : await db.erpPayee.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids } }, select: { id: true, payeeLegalName: true, payeeAccountNumber: true, payeeBic: true, payeeAccountHash: true }, take: ids.length,
    });
    const altered = payees.find((p) => erpIbanHash(p.payeeAccountNumber) !== p.payeeAccountHash);
    if (altered) throw new ConflictError('A payee account is not the one that was recorded. Nothing is paid to it.', { reason: 'ERP_PAYEE_ACCOUNT_ALTERED', payeeId: altered.id });
    return new Map(payees.map((p) => [p.id, p]));
}

/** The items of these somebody disputes: nothing is paid to them until it is settled. */
export async function disputedItemsInTx(db: PrismaTx, ctx: RequestContext, openItemIds: readonly string[]): Promise<ReadonlySet<string>> {
    const ids = [...new Set(openItemIds)];
    if (ids.length === 0) return new Set();
    const open = await db.erpOpenItemDispute.findMany({ where: { tenantId: ctx.tenantId, openItemId: { in: ids }, disputeStatus: 'OPEN' }, select: { openItemId: true }, distinct: ['openItemId'], take: ids.length });
    return new Set(open.map((d) => d.openItemId));
}
export function itemDisputed(more: Record<string, unknown>): ConflictError {
    return new ConflictError('This item has an open dispute. Settle the dispute before paying it.', { reason: 'ERP_PAYMENT_ITEM_DISPUTED', ...more });
}

/**
 * What an approver approves, hashed from the stored rows as they are now, with
 * the real accounts. Reads the database each time: the stored hash is what
 * this is compared with.
 */
export async function contentHashOfBatchInTx(
    db: PrismaTx, ctx: RequestContext, batch: Pick<ErpPaymentBatchRow, 'id' | 'revision' | 'batchKind' | 'bankAccountId' | 'currency' | 'executionDay'>,
): Promise<{ contentHash: string; lines: ErpPaymentBatchLineRow[] }> {
    const lines = await batchLinesInTx(db, ctx, batch.id);
    const payeeOf = await payeesOfLinesInTx(db, ctx, lines);
    const contentHash = erpFingerprint(approvedContentOf({
        batchId: batch.id, revision: batch.revision, kind: batch.batchKind as ErpBatchKind, bankAccountId: batch.bankAccountId, currency: batch.currency,
        executionDay: dateAsDay(batch.executionDay),
        lines: lines.map((l) => {
            const p = payeeOf.get(l.payeeId);
            return {
                position: l.position, itemKind: l.itemKind as 'OPEN_ITEM' | 'OBLIGATION', itemId: (l.openItemId ?? l.obligationId) as string, payeeId: l.payeeId,
                payeeName: p?.payeeLegalName ?? '', payeeAccount: p?.payeeAccountNumber ?? '', payeeBic: p?.payeeBic ?? '',
                amountMinor: l.amountMinor, endToEndRef: l.endToEndRef, remittance: l.remittanceText,
            };
        }),
    }));
    return { contentHash, lines };
}

// ─── What an item still has room for ──────────────────────────────────────

/**
 * What each open payable and approved amount has left once every payment of it
 * that is prepared, sent, unknown or accepted is taken off, in minor units.
 * Below zero means more is in payments than is owed. Settled payments of an
 * open item are already in what it still owes.
 */
export async function paymentRoomInTx(
    db: PrismaTx, ctx: RequestContext, ids: { openItemIds: readonly string[]; obligationIds: readonly string[] },
): Promise<{ dueMinor: Map<string, number>; heldMinor: Map<string, number>; roomMinor: Map<string, number> }> {
    const items = [...new Set(ids.openItemIds)];
    const amounts = [...new Set(ids.obligationIds)];
    const due = new Map<string, number>();
    const held = new Map<string, number>();
    if (items.length > 0) {
        const rows = await db.erpOpenItem.findMany({ where: { tenantId: ctx.tenantId, id: { in: items } }, select: { id: true, signedMinor: true }, take: items.length });
        const paid = await db.erpAllocation.groupBy({
            by: ['creditItemId'], where: { tenantId: ctx.tenantId, creditItemId: { in: items }, reversedAt: null }, _sum: { amountMinor: true }, orderBy: { creditItemId: 'asc' },
        });
        const inPayments = await db.erpPaymentInstruction.groupBy({
            by: ['openItemId'], where: { tenantId: ctx.tenantId, openItemId: { in: items }, lineState: { in: [...ERP_LINE_RESERVING] } }, _sum: { amountMinor: true }, orderBy: { openItemId: 'asc' },
        });
        const paidOf = new Map(paid.map((p) => [p.creditItemId, p._sum.amountMinor ?? 0]));
        for (const r of rows) due.set(r.id, -r.signedMinor - (paidOf.get(r.id) ?? 0));
        for (const p of inPayments) if (p.openItemId) held.set(p.openItemId, p._sum.amountMinor ?? 0);
    }
    if (amounts.length > 0) {
        const rows = await db.erpPaymentObligation.findMany({
            where: { tenantId: ctx.tenantId, id: { in: amounts }, obligationStatus: 'APPROVED' }, select: { id: true, amountMinor: true }, take: amounts.length,
        });
        const inPayments = await db.erpPaymentInstruction.groupBy({
            by: ['obligationId'], where: { tenantId: ctx.tenantId, obligationId: { in: amounts }, lineState: { in: [...ERP_LINE_RESERVING, 'SETTLED'] } }, _sum: { amountMinor: true }, orderBy: { obligationId: 'asc' },
        });
        for (const r of rows) due.set(r.id, r.amountMinor);
        for (const p of inPayments) if (p.obligationId) held.set(p.obligationId, p._sum.amountMinor ?? 0);
    }
    return { dueMinor: due, heldMinor: held, roomMinor: new Map([...due].map(([id, minor]) => [id, minor - (held.get(id) ?? 0)])) };
}

// ─── Views ────────────────────────────────────────────────────────────────

/** Whether somebody holds what approving a batch of this kind takes. */
export function holdsApprovalKeys(ctx: RequestContext, batchKind: string): boolean {
    return isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve') && ctx.appPermissions?.erp?.treasury_view === true && (batchKind !== 'PAYROLL' || mayReadPayrollPayments(ctx));
}

/**
 * Which of these payroll batches pay the tax authority. Such an amount is
 * payroll's because it would tell what one or two people earn, and so would
 * the batch's total.
 */
export async function batchesPayingTaxInTx(db: PrismaTx, ctx: RequestContext, batches: ReadonlyArray<{ readonly id: string; readonly batchKind: string }>): Promise<ReadonlySet<string>> {
    const ids = batches.filter((b) => b.batchKind === 'PAYROLL').map((b) => b.id);
    if (ids.length === 0) return new Set();
    const lines = await db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, batchId: { in: ids } }, select: { batchId: true, payeeId: true }, distinct: ['batchId', 'payeeId'], take: ids.length * ERP_BATCH_LINES_MAX,
    });
    const payeeIds = [...new Set(lines.map((l) => l.payeeId))];
    const tax = payeeIds.length === 0 ? [] : await db.erpPayee.findMany({ where: { tenantId: ctx.tenantId, id: { in: payeeIds }, payeeKind: 'TAX_AUTHORITY' }, select: { id: true }, take: payeeIds.length });
    const taxIds = new Set(tax.map((p) => p.id));
    return new Set(lines.filter((l) => taxIds.has(l.payeeId)).map((l) => l.batchId));
}

function headerView(b: ErpPaymentBatchRow, account: { accountLabel: string; bankIdentifierTail: string | null } | undefined, totalShown: boolean) {
    return {
        id: b.id, bookId: b.bookId, batchNumber: b.batchNumber, kind: b.batchKind as ErpBatchKind, status: b.batchStatus as ErpBatchStatus, revision: b.revision,
        bankAccount: { id: b.bankAccountId, label: account?.accountLabel ?? null, tail: account?.bankIdentifierTail ?? null },
        currency: b.currency, executionDay: dateAsDay(b.executionDay), total: totalShown ? minorAsText(b.totalMinor) : null, lineCount: b.lineCount,
        createdByUserId: b.createdByUserId, submittedByUserId: b.submittedByUserId, submittedAt: b.submittedAt, requiredApprovals: b.requiredApprovals,
        approvedAt: b.approvedAt, approvalExpiresAt: b.approvalExpiresAt, releasedByUserId: b.releasedByUserId, releasedAt: b.releasedAt,
        cancelledByUserId: b.cancelledByUserId, cancelledAt: b.cancelledAt, cancelCode: b.cancelCode, version: b.version, createdAt: b.createdAt,
    };
}

async function lineViews(db: PrismaTx, ctx: RequestContext, lines: readonly ErpPaymentBatchLineRow[]) {
    const pick = (of: (l: ErpPaymentBatchLineRow) => string | null) => [...new Set(lines.map(of).filter((v): v is string => v !== null))];
    const payeeIds = pick((l) => l.payeeId);
    const itemIds = pick((l) => l.openItemId);
    const amountIds = pick((l) => l.obligationId);
    const lineIds = lines.map((l) => l.id);
    const [payees, items, disputed, amounts, retries] = [
        payeeIds.length === 0 ? [] : await db.erpPayee.findMany({
            where: { tenantId: ctx.tenantId, id: { in: payeeIds } }, select: { id: true, payeeKind: true, payeeLegalName: true, payeeAccountTail: true, payeeStatus: true }, take: payeeIds.length,
        }),
        itemIds.length === 0 ? [] : await db.erpOpenItem.findMany({ where: { tenantId: ctx.tenantId, id: { in: itemIds } }, select: { id: true, documentRef: true }, take: itemIds.length }),
        await disputedItemsInTx(db, ctx, itemIds),
        amountIds.length === 0 ? [] : await db.erpPaymentObligation.findMany({ where: { tenantId: ctx.tenantId, id: { in: amountIds } }, select: { id: true, bookId: true, obligationLabel: true, obligationSource: true, sourceKey: true }, take: amountIds.length }),
        lineIds.length === 0 ? [] : await db.erpPaymentInstruction.findMany({
            where: { tenantId: ctx.tenantId, retryOfInstructionId: { in: lineIds }, lineState: { not: 'WITHDRAWN' } }, select: { id: true, retryOfInstructionId: true }, take: lineIds.length,
        }),
    ];
    const doubted = await doubtedAmountsInTx(db, ctx, amounts);
    const payeeOf = new Map(payees.map((p) => [p.id, p]));
    const labelOf = new Map<string, string | null>([...items.map((i) => [i.id, i.documentRef] as const), ...amounts.map((a) => [a.id, a.obligationLabel] as const)]);
    const retriedBy = new Map(retries.map((r) => [r.retryOfInstructionId as string, r.id]));
    return lines.map((l) => {
        const p = payeeOf.get(l.payeeId);
        return {
            id: l.id, position: l.position, itemKind: l.itemKind as 'OPEN_ITEM' | 'OBLIGATION', openItemId: l.openItemId, obligationId: l.obligationId,
            itemLabel: labelOf.get((l.openItemId ?? l.obligationId) as string) ?? null, 
            itemDisputed: (l.openItemId !== null && disputed.has(l.openItemId)) || (l.obligationId !== null && doubted.has(l.obligationId)),
            payee: { id: l.payeeId, kind: p?.payeeKind ?? null, name: p?.payeeLegalName ?? null, accountTail: p?.payeeAccountTail ?? null, status: p?.payeeStatus ?? null },
            amount: minorAsText(l.amountMinor), remittance: l.remittanceText, endToEndRef: l.endToEndRef, state: l.lineState as ErpLineState, stateCode: l.stateCode,
            holdOwnerUserId: l.holdOwnerUserId, settledMatchId: l.settledMatchId, settledAt: l.settledAt, retryOfInstructionId: l.retryOfInstructionId,
            retriedByInstructionId: retriedBy.get(l.id) ?? null, version: l.version,
        };
    });
}

/** One batch as the API returns it, for this reader, with what they may do to it. */
export async function paymentBatchView(db: PrismaTx, ctx: RequestContext, b: ErpPaymentBatchRow, now: Date = new Date()) {
    const readable = b.batchKind !== 'PAYROLL' || mayReadPayrollPayments(ctx);
    const account = await db.erpBankAccount.findFirst({ where: { tenantId: ctx.tenantId, id: b.bankAccountId }, select: { accountLabel: true, bankIdentifierTail: true } });
    const approvals = await db.erpPaymentApproval.findMany({
        where: { tenantId: ctx.tenantId, batchId: b.id }, select: { id: true, revision: true, decision: true, returnCode: true, approverUserId: true, decidedAt: true },
        orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }], take: 100,
    });
    const dispatch = await db.erpPaymentDispatch.findFirst({
        where: { tenantId: ctx.tenantId, batchId: b.id },
        select: { channel: true, provider: true, fileFormat: true, environment: true, messageRef: true, dispatchState: true, refusalCode: true, sentByUserId: true, answeredAt: true, createdAt: true },
    });
    const paysTax = (await batchesPayingTaxInTx(db, ctx, [b])).has(b.id);
    const lines = readable ? await lineViews(db, ctx, await batchLinesInTx(db, ctx, b.id)) : null;

    const status = b.batchStatus as ErpBatchStatus;
    const person = isErpPerson(ctx) && ctx.appPermissions?.erp?.treasury_view === true && readable;
    const manages = person && holdsErpKey(ctx, 'accounting_manage');
    const approves = holdsApprovalKeys(ctx, b.batchKind) && !b.preparedByUserIds.includes(ctx.userId as string);
    const decided = approvals.some((a) => a.revision === b.revision && a.approverUserId === ctx.userId);
    const approvalExpired = status === 'APPROVED' && b.approvalExpiresAt !== null && b.approvalExpiresAt.getTime() <= now.getTime();
    const release = approves && status === 'APPROVED' && !approvalExpired && ERP_PAYMENT_RELEASE_ACTIVE;
    const left = manages && status === 'RELEASED';
    return {
        ...headerView(b, account ?? undefined, readable || !paysTax),
        // The approver names what they saw; it is over real accounts, so a
        // reader the lines are withheld from does not get it either.
        contentHash: readable ? b.contentHash : null,
        preparedByUserIds: b.preparedByUserIds, approvalExpired, lines, linesWithheld: !readable,
        approvals: approvals.map((a) => ({
            id: a.id, revision: a.revision, current: a.revision === b.revision, decision: a.decision as 'APPROVE' | 'RETURN', returnCode: a.returnCode, approverUserId: a.approverUserId, decidedAt: a.decidedAt,
        })),
        dispatch: dispatch ? {
            channel: dispatch.channel, provider: dispatch.provider, fileFormat: dispatch.fileFormat, environment: dispatch.environment, messageRef: dispatch.messageRef,
            state: dispatch.dispatchState, refusalCode: dispatch.refusalCode, sentByUserId: dispatch.sentByUserId, sentAt: dispatch.createdAt, answeredAt: dispatch.answeredAt,
        } : null,
        can: {
            edit: manages && ['PREPARED', 'SUBMITTED', 'APPROVED'].includes(status),
            submit: manages && status === 'PREPARED' && b.lineCount > 0,
            cancel: manages && ['PREPARED', 'SUBMITTED', 'APPROVED'].includes(status),
            approve: approves && status === 'SUBMITTED' && !decided,
            return: approves && status === 'SUBMITTED' && !decided,
            release,
            /** The ways it may leave: none while it may not. */
            channels: release ? releaseChannelsOf(b.batchKind as ErpBatchKind, paysTax) : [],
            export: left && dispatch?.channel === 'BANK_FILE' && bankFileStands((lines ?? []).map((l) => ({ state: l.state, retried: l.retriedByInstructionId !== null }))),
            recordNotice: left && b.releasedByUserId !== ctx.userId,
            settle: left && (lines ?? []).some((l) => ERP_LINE_SETTLEABLE.includes(l.state)),
            /** Ask the provider again; a batch it refused has nothing to ask about. */
            refresh: left && dispatch !== null && dispatch.provider !== null && dispatch.dispatchState !== 'REFUSED',
        },
    };
}
export type ErpPaymentBatchView = Awaited<ReturnType<typeof paymentBatchView>>;

export async function readErpPaymentBatch(ctx: RequestContext, batchId: string) {
    await assertErpTreasury(ctx, 'view', 'ErpPaymentBatch', batchId);
    return runInTenantContext(ctx, async (db) => paymentBatchView(db, ctx, await readPaymentBatchInTx(db, ctx, batchId)));
}

export async function listErpPaymentBatches(ctx: RequestContext, bookId: string, q: { status?: ErpBatchStatus; kind?: ErpBatchKind; bankAccountId?: string; limit?: number; cursor?: string } = {}) {
    await assertErpTreasury(ctx, 'view', 'ErpBook', bookId);
    const take = erpPageSize(q.limit);
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const rows = await db.erpPaymentBatch.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(q.status ? { batchStatus: q.status } : {}), ...(q.kind ? { batchKind: q.kind } : {}), ...(q.bankAccountId ? { bankAccountId: q.bankAccountId } : {}) },
            select: paymentBatchSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
            ...(q.cursor && isErpRecordId(q.cursor) ? { cursor: { id: q.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        const accountIds = [...new Set(page.map((b) => b.bankAccountId))];
        const accounts = accountIds.length === 0 ? [] : await db.erpBankAccount.findMany({
            where: { tenantId: ctx.tenantId, id: { in: accountIds } }, select: { id: true, accountLabel: true, bankIdentifierTail: true }, take: accountIds.length,
        });
        const accountOf = new Map(accounts.map((a) => [a.id, a]));
        const hidden = mayReadPayrollPayments(ctx) ? new Set<string>() : await batchesPayingTaxInTx(db, ctx, page);
        return { bookId, items: page.map((b) => headerView(b, accountOf.get(b.bankAccountId), !hidden.has(b.id))), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

// ─── Acting on a batch ────────────────────────────────────────────────────

/**
 * One act on one batch: under the book's lock, and payroll's before it for a
 * salary batch, on the batch as it is then. A
 * salary batch asks for the payroll key first, and a person deciding what they
 * prepared is refused on the record whichever layer noticed.
 */
export async function onPaymentBatch<T>(
    ctx: RequestContext, batchId: string, work: (db: PrismaTx, batch: ErpPaymentBatchRow) => Promise<T>,
): Promise<T> {
    const first = await runInTenantContext(ctx, (db) => readPaymentBatchInTx(db, ctx, batchId));
    if (first.batchKind === 'PAYROLL') await assertErpPayrollPayments(ctx, 'ErpPaymentBatch', batchId);
    try {
        return await runInTenantContext(ctx, async (db) => {
            await lockForPaymentInTx(db, ctx, first.bookId, first.batchKind);
            return work(db, await readPaymentBatchInTx(db, ctx, batchId));
        }, TX).catch(rethrowPaymentGuard);
    } catch (err) {
        if (reasonOfError(err) === 'ERP_PAYMENT_SELF_APPROVAL') return refuseOwnPayment(ctx, 'ErpPaymentBatch', batchId);
        throw err;
    }
}

function reasonOfError(err: unknown): string | undefined {
    return err instanceof AppError ? (err.details as { reason?: string } | undefined)?.reason : undefined;
}

/** Move a batch from the version the caller read, or say what it is now. */
export async function moveBatchInTx(db: PrismaTx, ctx: RequestContext, batch: ErpPaymentBatchRow, expectedVersion: number, data: Prisma.ErpPaymentBatchUncheckedUpdateManyInput): Promise<ErpPaymentBatchRow> {
    const moved = batch.version !== expectedVersion ? { count: 0 } : await db.erpPaymentBatch.updateMany({
        where: { id: batch.id, tenantId: ctx.tenantId, version: expectedVersion }, data: { ...data, version: expectedVersion + 1 },
    });
    if (moved.count !== 1) throw erpStaleVersion('payment batch', await paymentBatchView(db, ctx, await readPaymentBatchInTx(db, ctx, batch.id)));
    return readPaymentBatchInTx(db, ctx, batch.id);
}

export interface ErpPaymentLineInput {
    openItemId?: string;
    obligationId?: string;
    payeeId: string;
    /** Decimal text in the bank account's currency; part of an item is allowed. */
    amount: string;
    /** The payment reason the payee reads. */
    remittance: string;
    retryOfInstructionId?: string;
}
interface CleanLine {
    itemKind: 'OPEN_ITEM' | 'OBLIGATION';
    openItemId: string | null;
    obligationId: string | null;
    payeeId: string;
    amountMinor: number;
    remittanceText: string;
    retryOfInstructionId: string | null;
}

function cleanLines(kind: ErpBatchKind, input: readonly ErpPaymentLineInput[]): CleanLine[] {
    if (!Array.isArray(input) || input.length < 1 || input.length > ERP_BATCH_LINES_MAX) invalidPayment('lines', 'A batch holds 1 to 200 payments.');
    return input.map((l, i) => {
        const itemKind = kind === 'SUPPLIER' ? 'OPEN_ITEM' as const : 'OBLIGATION' as const;
        const [named, other] = itemKind === 'OPEN_ITEM' ? [l.openItemId, l.obligationId] : [l.obligationId, l.openItemId];
        if (!isErpRecordId(named) || other !== undefined) invalidPayment(`lines.${i}`, 'A supplier payment names one open item, and a tax or salary payment one approved amount.', 'ERP_PAYMENT_ITEM_INVALID');
        if (!isErpRecordId(l.payeeId)) invalidPayment(`lines.${i}.payeeId`, 'Name the payee.');
        const amountMinor = parseAmountMinor(l.amount);
        if (amountMinor === null || amountMinor <= 0) invalidPayment(`lines.${i}.amount`, 'An amount is a positive decimal with at most two places.', 'ERP_AMOUNT_PRECISION');
        const remittanceText = toBankText(sanitizePlainText(l.remittance ?? ''), 140);
        if (!remittanceText) invalidPayment(`lines.${i}.remittance`, 'Give the payment reason in letters a bank file takes.');
        if (l.retryOfInstructionId !== undefined && !isErpRecordId(l.retryOfInstructionId)) invalidPayment(`lines.${i}.retryOfInstructionId`, 'Name the payment this one makes again.');
        return {
            itemKind, openItemId: itemKind === 'OPEN_ITEM' ? named : null, obligationId: itemKind === 'OBLIGATION' ? named : null, payeeId: l.payeeId, amountMinor, remittanceText,
            retryOfInstructionId: l.retryOfInstructionId ?? null,
        };
    });
}

/** Every new line pays a verified account what that account's holder is owed, and no more than is left. */
async function assertLinesFit(db: PrismaTx, ctx: RequestContext, batch: { bookId: string; batchKind: string; currency: string }, lines: readonly CleanLine[]): Promise<void> {
    if (lines.length === 0) return;
    const payeeIds = [...new Set(lines.map((l) => l.payeeId))];
    const payees = await db.erpPayee.findMany({
        where: { tenantId: ctx.tenantId, bookId: batch.bookId, id: { in: payeeIds } }, select: { id: true, supplierId: true, payeeStatus: true }, take: payeeIds.length,
    });
    const payeeOf = new Map(payees.map((p) => [p.id, p]));
    const itemIds = [...new Set(lines.map((l) => (l.openItemId ?? l.obligationId) as string))];
    const holderOf = new Map<string, string | null>();
    if (batch.batchKind === 'SUPPLIER') {
        const items = await db.erpOpenItem.findMany({
            where: { tenantId: ctx.tenantId, bookId: batch.bookId, id: { in: itemIds }, currency: batch.currency, signedMinor: { lt: 0 }, supplierId: { not: null } }, select: { id: true, supplierId: true }, take: itemIds.length,
        });
        for (const i of items) holderOf.set(i.id, i.supplierId);
    } else {
        const amounts = await db.erpPaymentObligation.findMany({
            where: { tenantId: ctx.tenantId, bookId: batch.bookId, id: { in: itemIds }, currency: batch.currency, obligationKind: batch.batchKind, obligationStatus: 'APPROVED' }, select: { id: true, payeeId: true }, take: itemIds.length,
        });
        for (const o of amounts) holderOf.set(o.id, o.payeeId);
    }
    const disputed = await disputedItemsInTx(db, ctx, lines.flatMap((l) => l.openItemId ?? []));
    const asked = new Map<string, number>();
    for (const [i, l] of lines.entries()) {
        const payee = payeeOf.get(l.payeeId);
        if (!payee) throw notFound('Payee not found.');
        if (payee.payeeStatus !== 'VERIFIED') throw new ConflictError('Only a verified account is paid.', { reason: 'ERP_PAYEE_NOT_VERIFIED', field: `lines.${i}.payeeId`, payeeId: payee.id });
        const itemId = (l.openItemId ?? l.obligationId) as string;
        const holder = holderOf.get(itemId);
        if (!holder || holder !== (batch.batchKind === 'SUPPLIER' ? payee.supplierId : payee.id)) {
            invalidPayment(`lines.${i}`, 'That is not something this book owes this payee in this currency.', 'ERP_PAYMENT_ITEM_INVALID');
        }
        if (disputed.has(itemId)) throw itemDisputed({ field: `lines.${i}`, itemId });
        asked.set(itemId, (asked.get(itemId) ?? 0) + l.amountMinor);
    }
    await assertRetriesFit(db, ctx, lines);
    const { roomMinor } = await paymentRoomInTx(db, ctx, { openItemIds: lines.flatMap((l) => l.openItemId ?? []), obligationIds: lines.flatMap((l) => l.obligationId ?? []) });
    for (const [itemId, minor] of asked) {
        const room = roomMinor.get(itemId) ?? 0;
        if (minor > room) {
            throw new ConflictError('That is more than is still to pay and not already in a payment.', { reason: 'ERP_PAYMENT_EXCEEDS', itemId, remaining: minorAsText(Math.max(0, room)) });
        }
    }
}

/** A payment made again names one that failed, of the same item, not already made again. */
async function assertRetriesFit(db: PrismaTx, ctx: RequestContext, lines: readonly CleanLine[]): Promise<void> {
    const named = lines.flatMap((l) => l.retryOfInstructionId ?? []);
    if (named.length === 0) return;
    const sources = await db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, id: { in: named }, lineState: { in: [...ERP_LINE_RETRYABLE] } }, select: { id: true, openItemId: true, obligationId: true }, take: named.length,
    });
    const again = await db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, retryOfInstructionId: { in: named }, lineState: { not: 'WITHDRAWN' } }, select: { retryOfInstructionId: true }, take: named.length,
    });
    const taken = new Set(again.map((r) => r.retryOfInstructionId));
    const sourceOf = new Map(sources.map((s) => [s.id, s]));
    for (const [i, l] of lines.entries()) {
        if (!l.retryOfInstructionId) continue;
        const source = sourceOf.get(l.retryOfInstructionId);
        if (!source || taken.has(source.id) || source.openItemId !== l.openItemId || source.obligationId !== l.obligationId) {
            throw new ConflictError('Only a rejected or returned payment of the same item is made again, once.', { reason: 'ERP_PAYMENT_RETRY_INVALID', field: `lines.${i}.retryOfInstructionId` });
        }
        taken.add(source.id);
    }
}

async function insertLines(db: PrismaTx, ctx: RequestContext, batch: { id: string; bookId: string; batchNumber: number; currency: string }, lines: readonly CleanLine[], after: number): Promise<void> {
    if (lines.length === 0) return;
    await db.erpPaymentInstruction.createMany({
        data: lines.map((l, i) => ({
            ...l, tenantId: ctx.tenantId, bookId: batch.bookId, batchId: batch.id, position: after + i + 1, currency: batch.currency, endToEndRef: endToEndRefOf(batch.batchNumber, after + i + 1, randomUUID()),
        })),
    });
}

/** The day a batch is paid on: a real one, from today where the book is kept to a year ahead. */
async function assertExecutionDay(db: PrismaTx, ctx: RequestContext, bookId: string, day: string): Promise<void> {
    const today = await bookTodayInTx(db, ctx, bookId, new Date());
    const last = dateAsDay(new Date(dayAsDate(today).getTime() + ERP_PAYMENT_DAYS_AHEAD_MAX * 86_400_000));
    if (day < today) throw new ConflictError('That payment day has passed.', { reason: 'ERP_PAYMENT_DAY_PAST', field: 'executionDay', today });
    if (day > last) invalidPayment('executionDay', 'A payment is dated at most a year ahead.');
}

const sumOf = (lines: ReadonlyArray<{ amountMinor: number }>) => lines.reduce((n, l) => n + l.amountMinor, 0);
function assertTotal(lines: ReadonlyArray<{ amountMinor: number }>): number {
    const total = sumOf(lines);
    if (total > 2_000_000_000) throw new ConflictError('A batch of that much cannot be recorded. Split it.', { reason: 'ERP_AMOUNT_PRECISION' });
    return total;
}

export interface ErpPaymentBatchInput {
    batchKind: ErpBatchKind;
    bankAccountId: string;
    executionDay: string;
    lines: readonly ErpPaymentLineInput[];
    commandId: string;
}

/** Prepare a batch. Its lines hold what they pay from now on; nothing leaves. */
export async function createErpPaymentBatch(ctx: RequestContext, bookId: string, input: ErpPaymentBatchInput) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const commandId = assertErpCommandId(input.commandId);
    if (!(ERP_BATCH_KINDS as readonly string[]).includes(input.batchKind)) invalidPayment('batchKind', 'Unknown batch kind.');
    if (input.batchKind === 'PAYROLL') await assertErpPayrollPayments(ctx, 'ErpBook', bookId);
    if (!isCalendarDay(input.executionDay)) invalidPayment('executionDay', 'A day is YYYY-MM-DD.');
    const lines = cleanLines(input.batchKind, input.lines);
    const commandHash = erpFingerprint({ by: ctx.userId, bookId, batchKind: input.batchKind, bankAccountId: input.bankAccountId, executionDay: input.executionDay, lines });

    const attempt = () => runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        await lockForPaymentInTx(db, ctx, bookId, input.batchKind);
        const existing = await db.erpPaymentBatch.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: paymentBatchSelect });
        if (existing) {
            if (existing.commandHash !== commandHash) throw new ConflictError('That command id was used for another payment batch.', { reason: 'ERP_PAYMENT_COMMAND_REUSED' });
            return { batch: await paymentBatchView(db, ctx, existing), replayed: true };
        }
        const book = await readBankBook(db, ctx, bookId);
        if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        const account = await readBankAccount(db, ctx, input.bankAccountId);
        if (account.bookId !== bookId) throw notFound('Bank account not found.');
        assertBankAccountActive(account);
        await assertExecutionDay(db, ctx, bookId, input.executionDay);
        const batch = { bookId, batchKind: input.batchKind, currency: account.currency };
        await assertLinesFit(db, ctx, batch, lines);
        const totalMinor = assertTotal(lines);
        const last = await db.erpPaymentBatch.aggregate({ where: { tenantId: ctx.tenantId, bookId }, _max: { batchNumber: true } });
        const batchNumber = (last._max.batchNumber ?? 0) + 1;
        const { id } = await db.erpPaymentBatch.create({
            data: {
                ...batch, tenantId: ctx.tenantId, bankAccountId: account.id, batchNumber, executionDay: dayAsDate(input.executionDay), totalMinor, lineCount: lines.length,
                preparedByUserIds: [ctx.userId as string], createdByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: { id: true },
        });
        await insertLines(db, ctx, { ...batch, id, batchNumber }, lines, 0);
        await logEvent(db, ctx, {
            action: 'ERP_PAYMENT_BATCH_PREPARED', entityType: 'ErpPaymentBatch', entityId: id,
            detailsJson: paymentAudit('erp_payment_batch_prepared', { bookId, batchNumber, batchKind: input.batchKind, bankAccountId: account.id, currency: account.currency, executionDay: input.executionDay, lineCount: lines.length, ...auditMoney(input.batchKind, { total: minorAsText(totalMinor) }) }),
        });
        return { batch: await paymentBatchView(db, ctx, await readPaymentBatchInTx(db, ctx, id)), replayed: false };
    }, TX).catch(rethrowPaymentGuard);
    // The same command id in another book's lock: the other one answers.
    return attempt().catch((err: unknown) => { if (!isUnique(err)) throw err; return attempt(); });
}

const lineKey = (l: CleanLine | ErpPaymentBatchLineRow) => JSON.stringify([l.openItemId, l.obligationId, l.payeeId, l.amountMinor, l.remittanceText, l.retryOfInstructionId]);

/**
 * Replace what a batch pays. Lines asked for again stay as they are; the rest
 * are withdrawn and new ones added. It is a new revision whatever changed: an
 * approval already given counts for nothing, and whoever edits it has prepared
 * it.
 */
export async function editErpPaymentBatch(ctx: RequestContext, batchId: string, input: { expectedVersion: number; executionDay?: string; lines: readonly ErpPaymentLineInput[] }) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentBatch', batchId);
    if (input.executionDay !== undefined && !isCalendarDay(input.executionDay)) invalidPayment('executionDay', 'A day is YYYY-MM-DD.');
    const done = await onPaymentBatch(ctx, batchId, async (db, b) => {
        const lines = cleanLines(b.batchKind as ErpBatchKind, input.lines);
        if (b.version !== input.expectedVersion) throw erpStaleVersion('payment batch', await paymentBatchView(db, ctx, b));
        if (!['PREPARED', 'SUBMITTED', 'APPROVED'].includes(b.batchStatus)) throw new ConflictError('A released or cancelled batch is not changed.', { reason: 'ERP_PAYMENT_BATCH_STATE', status: b.batchStatus });
        const executionDay = input.executionDay ?? dateAsDay(b.executionDay);
        await assertExecutionDay(db, ctx, b.bookId, executionDay);

        const keep = new Map<string, ErpPaymentBatchLineRow[]>();
        for (const l of await batchLinesInTx(db, ctx, b.id)) keep.set(lineKey(l), [...(keep.get(lineKey(l)) ?? []), l]);
        const added = lines.filter((l) => !keep.get(lineKey(l))?.shift());
        const removed = [...keep.values()].flat();
        const totalMinor = assertTotal(lines);
        const now = await moveBatchInTx(db, ctx, b, input.expectedVersion, {
            batchStatus: 'PREPARED', revision: b.revision + 1, executionDay: dayAsDate(executionDay), totalMinor, lineCount: lines.length, contentHash: null, submittedAt: null, submittedByUserId: null,
            approvedAt: null, approvalExpiresAt: null, limitId: null, requiredApprovals: 1, preparedByUserIds: [...new Set([...b.preparedByUserIds, ctx.userId as string])],
        });
        await withdrawLines(db, ctx, removed, EDITED_OUT);
        await assertLinesFit(db, ctx, now, added);
        const top = await db.erpPaymentInstruction.aggregate({ where: { tenantId: ctx.tenantId, batchId: b.id }, _max: { position: true } });
        await insertLines(db, ctx, now, added, top._max.position ?? 0);
        const tasks = await closeApprovalTasksInTx(db, ctx, b.id, 'CANCELED');
        await logEvent(db, ctx, {
            action: 'ERP_PAYMENT_BATCH_EDITED', entityType: 'ErpPaymentBatch', entityId: b.id,
            detailsJson: paymentAudit('erp_payment_batch_edited', { from: b.batchStatus, revision: now.revision, executionDay, added: added.length, withdrawn: removed.length, lineCount: lines.length, ...auditMoney(b.batchKind, { total: minorAsText(totalMinor) }) }),
        });
        return { batch: await paymentBatchView(db, ctx, now), tasks };
    });
    await paymentTasksChanged(ctx, done.tasks);
    return { batch: done.batch };
}

async function withdrawLines(db: PrismaTx, ctx: RequestContext, lines: readonly ErpPaymentBatchLineRow[], stateCode: string): Promise<void> {
    if (lines.length === 0) return;
    await db.erpPaymentInstruction.updateMany({
        where: { tenantId: ctx.tenantId, id: { in: lines.map((l) => l.id) }, lineState: 'PREPARED' }, data: { lineState: 'WITHDRAWN', stateCode, version: { increment: 1 } },
    });
}

/** Give a batch up before it leaves. What its lines held is free again. */
export async function cancelErpPaymentBatch(ctx: RequestContext, batchId: string, input: { expectedVersion: number; cancelCode: string }) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentBatch', batchId);
    if (!(ERP_BATCH_CANCEL_CODES as readonly string[]).includes(input.cancelCode)) invalidPayment('cancelCode', 'Say why from the list.');
    const done = await onPaymentBatch(ctx, batchId, async (db, b) => {
        if (b.batchStatus === 'CANCELLED' && b.cancelledByUserId === ctx.userId && b.cancelCode === input.cancelCode && b.version === input.expectedVersion + 1) {
            return { batch: await paymentBatchView(db, ctx, b), replayed: true, tasks: 0 };
        }
        if (b.version !== input.expectedVersion) throw erpStaleVersion('payment batch', await paymentBatchView(db, ctx, b));
        if (!['PREPARED', 'SUBMITTED', 'APPROVED'].includes(b.batchStatus)) throw new ConflictError('A released batch cannot be cancelled. Ask the bank.', { reason: 'ERP_PAYMENT_BATCH_STATE', status: b.batchStatus });
        const lines = await batchLinesInTx(db, ctx, b.id);
        const now = await moveBatchInTx(db, ctx, b, input.expectedVersion, { batchStatus: 'CANCELLED', cancelledByUserId: ctx.userId as string, cancelledAt: new Date(), cancelCode: input.cancelCode });
        await withdrawLines(db, ctx, lines, BATCH_CANCELLED);
        const tasks = await closeApprovalTasksInTx(db, ctx, b.id, 'CANCELED');
        await logEvent(db, ctx, {
            action: 'ERP_PAYMENT_BATCH_CANCELLED', entityType: 'ErpPaymentBatch', entityId: b.id,
            detailsJson: paymentAudit('erp_payment_batch_cancelled', { from: b.batchStatus, code: input.cancelCode, revision: b.revision, lineCount: lines.length, ...auditMoney(b.batchKind, { total: minorAsText(b.totalMinor) }) }),
        });
        return { batch: await paymentBatchView(db, ctx, now), replayed: false, tasks };
    });
    await paymentTasksChanged(ctx, done.tasks);
    return { batch: done.batch, replayed: done.replayed };
}
