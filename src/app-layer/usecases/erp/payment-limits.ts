/**
 * How much may leave a bank account (Inflect Business P21): the most one
 * payment, one batch and one day may carry, from what amount a second approver
 * is needed, how long an approval holds, and the BIC of the bank that is paid
 * from.
 *
 * A limit is never edited. One person proposes the next revision, another
 * decides it, and putting it in force supersedes the one before it in the same
 * transaction. An account with no limit in force pays nothing.
 *
 * @module usecases/erp/payment-limits
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { minorAsText, parseAmountMinor } from '@/lib/erp/ledger';
import { checkedBic } from '@/lib/erp/payment-file';
import { assertBankAccountActive, isUnique, lockErpBook, readBankAccount, readBankBook } from './bank-accounts';
import { paymentAudit, refuseOwnPayment, rethrowPaymentGuard } from './payment-guards';
import {
    assertErpCommandId, assertErpTreasury, assertErpTreasuryPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId,
} from './policy';

export const ERP_PAYMENT_APPROVAL_DAYS_MAX = 30;
type LimitStatus = 'PROPOSED' | 'IN_FORCE' | 'SUPERSEDED' | 'REJECTED';

const limitSelect = {
    id: true, bookId: true, bankAccountId: true, limitRevision: true, debtorBic: true, instructionMaxMinor: true, batchMaxMinor: true, dayMaxMinor: true,
    secondApproverFromMinor: true, approvalDays: true, limitStatus: true, proposedByUserId: true, decidedByUserId: true, decidedAt: true, commandHash: true,
    version: true, createdAt: true,
} satisfies Prisma.ErpPaymentLimitSelect;
export type ErpPaymentLimitRow = Prisma.ErpPaymentLimitGetPayload<{ select: typeof limitSelect }>;

export interface ErpPaymentLimitInput {
    bankAccountId: string;
    debtorBic: string;
    instructionMax: string;
    batchMax: string;
    dayMax: string;
    /** From this amount a batch needs two approvers; absent or null, one is enough. */
    secondApproverFrom?: string | null;
    approvalDays: number;
    commandId: string;
}

function invalid(field: string, message: string, reason = 'ERP_FIELD_INVALID'): never {
    throw badRequest(message, { reason, field });
}

/** The limit a bank account pays under, or null when none is in force. */
export async function limitInForceInTx(db: PrismaTx, ctx: RequestContext, bankAccountId: string): Promise<ErpPaymentLimitRow | null> {
    return db.erpPaymentLimit.findFirst({ where: { tenantId: ctx.tenantId, bankAccountId, limitStatus: 'IN_FORCE' }, select: limitSelect });
}

async function readLimit(db: PrismaTx, ctx: RequestContext, limitId: string): Promise<ErpPaymentLimitRow> {
    const row = isErpRecordId(limitId) ? await db.erpPaymentLimit.findFirst({ where: { tenantId: ctx.tenantId, id: limitId }, select: limitSelect }) : null;
    if (!row) throw notFound('Payment limit not found.');
    return row;
}

export async function limitViews(db: PrismaTx, ctx: RequestContext, rows: readonly ErpPaymentLimitRow[]) {
    if (rows.length === 0) return [];
    const ids = [...new Set(rows.map((r) => r.bankAccountId))];
    const accounts = await db.erpBankAccount.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids } }, select: { id: true, accountLabel: true, bankIdentifierTail: true, currency: true }, take: ids.length,
    });
    const accountOf = new Map(accounts.map((a) => [a.id, a]));
    const approver = isErpPerson(ctx) && ctx.appPermissions?.erp?.treasury_view === true && holdsErpKey(ctx, 'accounting_approve');
    return rows.map((l) => {
        const account = accountOf.get(l.bankAccountId);
        return {
            id: l.id, bookId: l.bookId, revision: l.limitRevision, status: l.limitStatus as LimitStatus,
            bankAccount: { id: l.bankAccountId, label: account?.accountLabel ?? null, tail: account?.bankIdentifierTail ?? null, currency: account?.currency ?? null },
            debtorBic: l.debtorBic, instructionMax: minorAsText(l.instructionMaxMinor), batchMax: minorAsText(l.batchMaxMinor), dayMax: minorAsText(l.dayMaxMinor),
            secondApproverFrom: l.secondApproverFromMinor === null ? null : minorAsText(l.secondApproverFromMinor), approvalDays: l.approvalDays,
            proposedByUserId: l.proposedByUserId, createdAt: l.createdAt.toISOString(), decidedByUserId: l.decidedByUserId, decidedAt: l.decidedAt?.toISOString() ?? null,
            version: l.version, can: { decide: approver && l.limitStatus === 'PROPOSED' && l.proposedByUserId !== ctx.userId },
        };
    });
}

export async function limitView(db: PrismaTx, ctx: RequestContext, row: ErpPaymentLimitRow) {
    return (await limitViews(db, ctx, [row]))[0];
}
export type ErpPaymentLimitView = Awaited<ReturnType<typeof limitView>>;

/** A book's payment limits, newest first. */
export async function listErpPaymentLimits(ctx: RequestContext, bookId: string, q: { bankAccountId?: string; status?: LimitStatus; limit?: number; cursor?: string } = {}) {
    await assertErpTreasury(ctx, 'view', 'ErpPaymentLimit');
    const take = erpPageSize(q.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = await readBankBook(db, ctx, bookId);
        const rows = await db.erpPaymentLimit.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, ...(q.bankAccountId ? { bankAccountId: q.bankAccountId } : {}), ...(q.status ? { limitStatus: q.status } : {}) },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}), select: limitSelect,
        });
        const page = rows.slice(0, take);
        return { bookId: book.id, items: await limitViews(db, ctx, page), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

export async function getErpPaymentLimit(ctx: RequestContext, limitId: string) {
    await assertErpTreasury(ctx, 'view', 'ErpPaymentLimit', limitId);
    return runInTenantContext(ctx, async (db) => limitView(db, ctx, await readLimit(db, ctx, limitId)));
}

/** Propose what a bank account may pay. Nothing changes until somebody else puts it in force. */
export async function proposeErpPaymentLimit(ctx: RequestContext, bookId: string, input: ErpPaymentLimitInput) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentLimit');
    const commandId = assertErpCommandId(input.commandId);
    const amount = (field: 'instructionMax' | 'batchMax' | 'dayMax' | 'secondApproverFrom', text: string): number =>
        parseAmountMinor(text) ?? invalid(field, 'An amount is a positive number with at most two decimals.');
    const instructionMaxMinor = amount('instructionMax', input.instructionMax);
    const batchMaxMinor = amount('batchMax', input.batchMax);
    const dayMaxMinor = amount('dayMax', input.dayMax);
    const secondApproverFromMinor = input.secondApproverFrom == null ? null : amount('secondApproverFrom', input.secondApproverFrom);
    if (batchMaxMinor < instructionMaxMinor) invalid('batchMax', 'A batch may carry at least what one payment may.', 'ERP_PAYMENT_LIMIT_ORDER');
    if (dayMaxMinor < batchMaxMinor) invalid('dayMax', 'A day may carry at least what one batch may.', 'ERP_PAYMENT_LIMIT_ORDER');
    if (!Number.isInteger(input.approvalDays) || input.approvalDays < 1 || input.approvalDays > ERP_PAYMENT_APPROVAL_DAYS_MAX) {
        invalid('approvalDays', 'An approval holds for 1 to 30 days.');
    }
    const debtorBic = checkedBic(input.debtorBic ?? '');
    if (!debtorBic) invalid('debtorBic', 'This is not a valid BIC.', 'ERP_BIC_INVALID');
    const terms = { debtorBic, instructionMaxMinor, batchMaxMinor, dayMaxMinor, secondApproverFromMinor, approvalDays: input.approvalDays };
    const commandHash = erpFingerprint({ by: ctx.userId ?? null, bookId, bankAccountId: input.bankAccountId, ...terms });
    const write = () => runInTenantContext(ctx, async (db) => {
        const book = await readBankBook(db, ctx, bookId);
        await lockErpBook(db, book.id);
        const before = await db.erpPaymentLimit.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: limitSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('That command id was used for another payment limit.', { reason: 'ERP_PAYMENT_LIMIT_COMMAND_REUSED' });
            return { limit: await limitView(db, ctx, before), replayed: true };
        }
        if (book.status === 'ARCHIVED') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        const account = await readBankAccount(db, ctx, input.bankAccountId);
        if (account.bookId !== book.id) throw notFound('Bank account not found.');
        assertBankAccountActive(account);
        const waiting = await db.erpPaymentLimit.findFirst({ where: { tenantId: ctx.tenantId, bankAccountId: account.id, limitStatus: 'PROPOSED' }, select: { id: true } });
        if (waiting) throw new ConflictError('A payment limit is already waiting for a decision on this account.', { reason: 'ERP_PAYMENT_LIMIT_WAITING', limitId: waiting.id });
        const last = await db.erpPaymentLimit.findFirst({
            where: { tenantId: ctx.tenantId, bankAccountId: account.id }, orderBy: { limitRevision: 'desc' }, select: { limitRevision: true },
        });
        const made = await db.erpPaymentLimit.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, bankAccountId: account.id, limitRevision: (last?.limitRevision ?? 0) + 1, ...terms,
                proposedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: limitSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_PAYMENT_LIMIT_PROPOSED', entityType: 'ErpPaymentLimit', entityId: made.id, detailsJson: paymentAudit('erp_payment_limit_proposed', auditTerms(made)),
        });
        return { limit: await limitView(db, ctx, made), replayed: false };
    });
    try {
        return await write();
    } catch (err) {
        // The same command sent for two books at once: the loser reads the winner.
        if (!isUnique(err)) throw err;
        return write();
    }
}

function auditTerms(l: ErpPaymentLimitRow) {
    return {
        bookId: l.bookId, bankAccountId: l.bankAccountId, revision: l.limitRevision, instructionMax: minorAsText(l.instructionMaxMinor), batchMax: minorAsText(l.batchMaxMinor),
        dayMax: minorAsText(l.dayMaxMinor), secondApproverFrom: l.secondApproverFromMinor === null ? null : minorAsText(l.secondApproverFromMinor), approvalDays: l.approvalDays,
    };
}

/** Put a proposed limit in force, or turn it down. Never by whoever proposed it. */
export async function decideErpPaymentLimit(ctx: RequestContext, limitId: string, input: { expectedVersion: number; decision: 'IN_FORCE' | 'REJECTED' }) {
    await assertErpTreasuryPerson(ctx, 'accounting_approve', 'ErpPaymentLimit', limitId);
    if (input.decision !== 'IN_FORCE' && input.decision !== 'REJECTED') invalid('decision', 'Say IN_FORCE or REJECTED.');
    const first = await runInTenantContext(ctx, (db) => readLimit(db, ctx, limitId));
    if (first.proposedByUserId === ctx.userId) await refuseOwnPayment(ctx, 'ErpPaymentLimit', limitId);
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, first.bookId);
        const l = await readLimit(db, ctx, limitId);
        if (l.limitStatus === input.decision && l.decidedByUserId === ctx.userId && l.version === input.expectedVersion + 1) {
            return { limit: await limitView(db, ctx, l), replayed: true };
        }
        if (l.limitStatus !== 'PROPOSED') throw new ConflictError('This payment limit was already decided.', { reason: 'ERP_PAYMENT_LIMIT_DECIDED', status: l.limitStatus });
        if (l.version !== input.expectedVersion) throw erpStaleVersion('payment limit', await limitView(db, ctx, l));
        let supersededLimitId: string | null = null;
        if (input.decision === 'IN_FORCE') {
            assertBankAccountActive(await readBankAccount(db, ctx, l.bankAccountId));
            const old = await limitInForceInTx(db, ctx, l.bankAccountId);
            if (old) {
                await db.erpPaymentLimit.updateMany({
                    where: { id: old.id, tenantId: ctx.tenantId, limitStatus: 'IN_FORCE', version: old.version }, data: { limitStatus: 'SUPERSEDED', version: old.version + 1 },
                }).catch(rethrowPaymentGuard);
                supersededLimitId = old.id;
            }
        }
        const moved = await db.erpPaymentLimit.updateMany({
            where: { id: l.id, tenantId: ctx.tenantId, limitStatus: 'PROPOSED', version: l.version },
            data: { limitStatus: input.decision, decidedByUserId: ctx.userId as string, decidedAt: new Date(), version: l.version + 1 },
        }).catch(rethrowPaymentGuard);
        const now = await readLimit(db, ctx, limitId);
        if (moved.count !== 1) throw erpStaleVersion('payment limit', await limitView(db, ctx, now));
        const inForce = input.decision === 'IN_FORCE';
        await logEvent(db, ctx, {
            action: inForce ? 'ERP_PAYMENT_LIMIT_IN_FORCE' : 'ERP_PAYMENT_LIMIT_REJECTED', entityType: 'ErpPaymentLimit', entityId: l.id,
            detailsJson: paymentAudit(inForce ? 'erp_payment_limit_in_force' : 'erp_payment_limit_rejected', { ...auditTerms(l), proposedByUserId: l.proposedByUserId, supersededLimitId }),
        });
        return { limit: await limitView(db, ctx, now), replayed: false };
    });
}
