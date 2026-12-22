/**
 * Who a book pays (Inflect Business P21): a holder and an account, entered by
 * one person and verified by another, from evidence that is not the invoice.
 *
 * An account is never edited: a changed account is a new payee, verified
 * again, and the old one is retired. The read says whether the account is the
 * one on the supplier's last approved bill and how many other holders share
 * it. An EMPLOYEE payee is payroll data: without `erp.payroll_view` it is left
 * out of the list and is a 404.
 *
 * @module usecases/erp/payment-payees
 */
import { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { ibanTail } from '@/lib/erp/bills';
import { checkedBic, checkedIban, toBankText } from '@/lib/erp/payment-file';
import {
    ERP_PAYEE_KINDS, ERP_PAYEE_REJECT_CODES, ERP_PAYEE_RETIRE_CODES, ERP_PAYEE_VERIFY_METHODS, type ErpPayeeKind, type ErpPayeeStatus,
} from '@/lib/erp/payments';
import { isUnique, lockErpBook, readBankBook } from './bank-accounts';
import { paymentAudit, refuseOwnPayment, rethrowPaymentGuard } from './payment-guards';
import {
    assertErpCommandId, assertErpTreasury, assertErpTreasuryPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId,
    mayReadPayrollPayments, recordErpDenial,
} from './policy';
import { erpIbanHash } from './supplier-bills';

const NAME_MAX = 70;
const EVIDENCE_MAX = 200;
const LIVE: ErpPayeeStatus[] = ['PENDING', 'VERIFIED'];

const payeeSelect = {
    id: true, bookId: true, payeeKind: true, supplierId: true, payeeLegalName: true, payeeAccountNumber: true, payeeAccountHash: true, payeeAccountTail: true,
    payeeBic: true, payeeStatus: true, verifyMethod: true, verifyEvidenceRef: true, payeeRejectCode: true, decidedByUserId: true, decidedAt: true, retireCode: true,
    retiredByUserId: true, retiredAt: true, createdByUserId: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpPayeeSelect;
export type ErpPayeeRow = Prisma.ErpPayeeGetPayload<{ select: typeof payeeSelect }>;

export interface ErpPayeeInput {
    payeeKind: ErpPayeeKind;
    supplierId?: string;
    legalName: string;
    iban: string;
    bic: string;
    commandId: string;
}

export interface ErpPayeeDecision {
    expectedVersion: number;
    decision: 'VERIFY' | 'REJECT';
    verifyMethod?: string;
    verifyEvidenceRef?: string;
    rejectCode?: string;
}

function invalid(field: string, message: string, reason = 'ERP_FIELD_INVALID'): never {
    throw badRequest(message, { reason, field });
}

/** Payroll things are written only by a person who may read payroll; a refusal is recorded. */
export async function assertErpPayrollPayments(ctx: RequestContext, entity: string, entityId: string): Promise<void> {
    if (mayReadPayrollPayments(ctx)) return;
    await recordErpDenial(ctx, entity, entityId, 'ERP_PAYROLL_VIEW_REQUIRED');
    throw forbidden('This needs access to payroll.', { reason: 'ERP_PAYROLL_VIEW_REQUIRED' });
}

/**
 * A payee's row, or a 404. It redacts nothing: a caller that shows a payee, or
 * names one a person may not know of, asks `mayReadPayrollPayments` for an
 * EMPLOYEE.
 */
export async function readPayeeInTx(db: PrismaTx, ctx: RequestContext, payeeId: string): Promise<ErpPayeeRow> {
    const row = isErpRecordId(payeeId) ? await db.erpPayee.findFirst({ where: { tenantId: ctx.tenantId, id: payeeId }, select: payeeSelect }) : null;
    if (!row) throw notFound('Payee not found.');
    return row;
}

/** The account hash on each supplier's newest approved bill that states one. */
async function lastBillAccounts(db: PrismaTx, ctx: RequestContext, supplierIds: readonly string[]): Promise<Map<string, string>> {
    if (supplierIds.length === 0) return new Map();
    const rows = await db.$queryRaw<{ supplierId: string; payeeIbanHash: string }[]>(Prisma.sql`
        SELECT DISTINCT ON ("supplierId") "supplierId", "payeeIbanHash" FROM "ErpSupplierBill"
        WHERE "tenantId" = ${ctx.tenantId} AND "supplierId" IN (${Prisma.join([...supplierIds])}) AND "status" = 'APPROVED' AND "payeeIbanHash" IS NOT NULL
        ORDER BY "supplierId", "decidedAt" DESC, "id" DESC`);
    return new Map(rows.map((r) => [r.supplierId, r.payeeIbanHash]));
}

const holderOf = (p: { payeeKind: string; supplierId: string | null; payeeLegalName: string }) =>
    p.payeeKind === 'SUPPLIER' ? `SUPPLIER:${p.supplierId}` : `${p.payeeKind}:${p.payeeLegalName.toUpperCase()}`;

/** Payees as the API shows them; the whole account number only when asked for one. */
export async function payeeViews(db: PrismaTx, ctx: RequestContext, rows: readonly ErpPayeeRow[], opts: { withAccount?: boolean } = {}) {
    if (rows.length === 0) return [];
    const billAccounts = await lastBillAccounts(db, ctx, [...new Set(rows.flatMap((r) => (r.supplierId ? [r.supplierId] : [])))]);
    const sharing = await db.erpPayee.findMany({
        where: { tenantId: ctx.tenantId, payeeStatus: { in: LIVE }, payeeAccountHash: { in: [...new Set(rows.map((r) => r.payeeAccountHash))] } },
        select: { payeeKind: true, supplierId: true, payeeLegalName: true, payeeAccountHash: true }, take: 1000,
    });
    const holders = new Map<string, Set<string>>();
    for (const s of sharing) {
        const set = holders.get(s.payeeAccountHash) ?? new Set<string>();
        holders.set(s.payeeAccountHash, set.add(holderOf(s)));
    }
    const person = isErpPerson(ctx) && ctx.appPermissions?.erp?.treasury_view === true;
    return rows.map((p) => {
        const onBill = p.supplierId ? billAccounts.get(p.supplierId) : undefined;
        const others = new Set(holders.get(p.payeeAccountHash));
        others.delete(holderOf(p));
        const known = p.payeeKind !== 'EMPLOYEE' || mayReadPayrollPayments(ctx);
        return {
            id: p.id, bookId: p.bookId, payeeKind: p.payeeKind as ErpPayeeKind, supplierId: p.supplierId, legalName: p.payeeLegalName,
            ...(opts.withAccount ? { iban: p.payeeAccountNumber } : {}), ibanTail: p.payeeAccountTail, bic: p.payeeBic, status: p.payeeStatus as ErpPayeeStatus,
            verifyMethod: p.verifyMethod, verifyEvidenceRef: p.verifyEvidenceRef, rejectCode: p.payeeRejectCode, retireCode: p.retireCode,
            billAccount: onBill === undefined ? ('NOT_STATED' as const) : onBill === p.payeeAccountHash ? ('SAME' as const) : ('DIFFERENT' as const),
            sharedWithPayees: others.size,
            createdByUserId: p.createdByUserId, createdAt: p.createdAt.toISOString(), decidedByUserId: p.decidedByUserId, decidedAt: p.decidedAt?.toISOString() ?? null,
            retiredByUserId: p.retiredByUserId, retiredAt: p.retiredAt?.toISOString() ?? null, version: p.version,
            can: {
                decide: person && known && p.payeeStatus === 'PENDING' && p.createdByUserId !== ctx.userId && holdsErpKey(ctx, 'accounting_approve'),
                retire: person && known && (LIVE as string[]).includes(p.payeeStatus) && holdsErpKey(ctx, 'accounting_manage'),
            },
        };
    });
}

export async function payeeView(db: PrismaTx, ctx: RequestContext, row: ErpPayeeRow, opts: { withAccount?: boolean } = {}) {
    return (await payeeViews(db, ctx, [row], opts))[0];
}
export type ErpPayeeView = Awaited<ReturnType<typeof payeeView>>;

/** A book's payees, newest first. */
export async function listErpPayees(
    ctx: RequestContext, bookId: string, q: { status?: ErpPayeeStatus; payeeKind?: ErpPayeeKind; supplierId?: string; limit?: number; cursor?: string } = {},
) {
    await assertErpTreasury(ctx, 'view', 'ErpPayee');
    const take = erpPageSize(q.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = await readBankBook(db, ctx, bookId);
        const rows = await db.erpPayee.findMany({
            where: {
                tenantId: ctx.tenantId, bookId: book.id, ...(q.status ? { payeeStatus: q.status } : {}), ...(q.supplierId ? { supplierId: q.supplierId } : {}),
                AND: [q.payeeKind ? { payeeKind: q.payeeKind } : {}, mayReadPayrollPayments(ctx) ? {} : { payeeKind: { not: 'EMPLOYEE' } }],
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}), select: payeeSelect,
        });
        const page = rows.slice(0, take);
        return { bookId: book.id, items: await payeeViews(db, ctx, page), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

/** One payee, with its whole account number. */
export async function getErpPayee(ctx: RequestContext, payeeId: string) {
    await assertErpTreasury(ctx, 'view', 'ErpPayee', payeeId);
    return runInTenantContext(ctx, async (db) => {
        const row = await readPayeeInTx(db, ctx, payeeId);
        if (row.payeeKind === 'EMPLOYEE' && !mayReadPayrollPayments(ctx)) throw notFound('Payee not found.');
        return payeeView(db, ctx, row, { withAccount: true });
    });
}

/** Enter who is paid and where. Nothing is paid to them until somebody else verifies the account. */
export async function createErpPayee(ctx: RequestContext, bookId: string, input: ErpPayeeInput) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPayee');
    const commandId = assertErpCommandId(input.commandId);
    if (!(ERP_PAYEE_KINDS as readonly string[]).includes(input.payeeKind)) invalid('payeeKind', 'Unknown payee kind.');
    if (input.payeeKind === 'EMPLOYEE') await assertErpPayrollPayments(ctx, 'ErpPayee', '-');
    if ((input.payeeKind === 'SUPPLIER') !== (input.supplierId !== undefined)) invalid('supplierId', 'A supplier payee names its supplier, and no other payee does.');
    const name = toBankText(sanitizePlainText(input.legalName ?? ''), Number.MAX_SAFE_INTEGER);
    if (!name) invalid('legalName', 'Give the account holder\'s name.');
    // A bank compares the name it is given: half of one is another name.
    if (name.length > NAME_MAX) invalid('legalName', 'The account holder\'s name is over 70 letters, the most a bank file carries.', 'ERP_PAYEE_NAME_TOO_LONG');
    const iban = checkedIban(input.iban ?? '');
    if (!iban) invalid('iban', 'This is not a valid IBAN.', 'ERP_IBAN_INVALID');
    const bic = checkedBic(input.bic ?? '');
    if (!bic) invalid('bic', 'This is not a valid BIC.', 'ERP_BIC_INVALID');
    const accountHash = erpIbanHash(iban);
    const commandHash = erpFingerprint({ by: ctx.userId ?? null, bookId, payeeKind: input.payeeKind, supplierId: input.supplierId ?? null, name, accountHash, bic });
    const write = () => runInTenantContext(ctx, async (db) => {
        const book = await readBankBook(db, ctx, bookId);
        await lockErpBook(db, book.id);
        const before = await db.erpPayee.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: payeeSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('That command id was used for another payee.', { reason: 'ERP_PAYEE_COMMAND_REUSED' });
            return { payee: await payeeView(db, ctx, before, { withAccount: true }), replayed: true };
        }
        if (book.status === 'ARCHIVED') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        if (input.supplierId !== undefined) {
            const supplier = await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, id: input.supplierId }, select: { id: true } });
            if (!supplier) invalid('supplierId', 'No such supplier.', 'ERP_SUPPLIER_UNKNOWN');
        }
        const same = await db.erpPayee.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, payeeKind: input.payeeKind, supplierId: input.supplierId ?? null, payeeAccountHash: accountHash, payeeStatus: { in: LIVE } },
            select: { id: true },
        });
        if (same) throw new ConflictError('This payee already has this account.', { reason: 'ERP_PAYEE_EXISTS', payeeId: same.id });
        const made = await db.erpPayee.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, payeeKind: input.payeeKind, supplierId: input.supplierId ?? null, payeeLegalName: name, payeeAccountNumber: iban,
                payeeAccountHash: accountHash, payeeAccountTail: ibanTail(iban), payeeBic: bic, createdByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: payeeSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_PAYEE_CREATED', entityType: 'ErpPayee', entityId: made.id,
            detailsJson: paymentAudit('erp_payee_created', { bookId: book.id, payeeKind: made.payeeKind, supplierId: made.supplierId }),
        });
        return { payee: await payeeView(db, ctx, made, { withAccount: true }), replayed: false };
    });
    try {
        return await write();
    } catch (err) {
        // The same command sent for two books at once: the loser reads the winner.
        if (!isUnique(err)) throw err;
        return write();
    }
}

/** Verify a payee's account from evidence, or turn it down. Never by whoever entered it. */
export async function decideErpPayee(ctx: RequestContext, payeeId: string, input: ErpPayeeDecision) {
    await assertErpTreasuryPerson(ctx, 'accounting_approve', 'ErpPayee', payeeId);
    const verify = input.decision === 'VERIFY';
    if (!verify && input.decision !== 'REJECT') invalid('decision', 'Say VERIFY or REJECT.');
    const evidenceRef = verify ? sanitizePlainText(input.verifyEvidenceRef ?? '').trim().slice(0, EVIDENCE_MAX) : null;
    if (verify) {
        if (!(ERP_PAYEE_VERIFY_METHODS as readonly string[]).includes(input.verifyMethod ?? '')) invalid('verifyMethod', 'Say how the account was confirmed.');
        if (!evidenceRef) invalid('verifyEvidenceRef', 'Say where the evidence is kept.');
        if (input.rejectCode !== undefined) invalid('rejectCode', 'A verified payee has no reject code.');
    } else {
        if (!(ERP_PAYEE_REJECT_CODES as readonly string[]).includes(input.rejectCode ?? '')) invalid('rejectCode', 'Unknown reject code.');
        if (input.verifyMethod !== undefined || input.verifyEvidenceRef !== undefined) invalid('verifyMethod', 'A payee that is turned down has no verification.');
    }
    const status: ErpPayeeStatus = verify ? 'VERIFIED' : 'REJECTED';
    const first = await runInTenantContext(ctx, (db) => readPayeeInTx(db, ctx, payeeId));
    if (first.payeeKind === 'EMPLOYEE') await assertErpPayrollPayments(ctx, 'ErpPayee', payeeId);
    if (first.createdByUserId === ctx.userId) await refuseOwnPayment(ctx, 'ErpPayee', payeeId);
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, first.bookId);
        const p = await readPayeeInTx(db, ctx, payeeId);
        const mine = p.payeeStatus === status && p.decidedByUserId === ctx.userId && p.version === input.expectedVersion + 1;
        if (mine && (verify ? p.verifyMethod === input.verifyMethod && p.verifyEvidenceRef === evidenceRef : p.payeeRejectCode === input.rejectCode)) {
            return { payee: await payeeView(db, ctx, p, { withAccount: true }), replayed: true };
        }
        if (p.payeeStatus !== 'PENDING') throw new ConflictError('This payee was already decided.', { reason: 'ERP_PAYEE_DECIDED', status: p.payeeStatus });
        const moved = await db.erpPayee.updateMany({
            where: { id: p.id, tenantId: ctx.tenantId, payeeStatus: 'PENDING', version: input.expectedVersion },
            data: {
                payeeStatus: status, decidedByUserId: ctx.userId as string, decidedAt: new Date(), version: input.expectedVersion + 1,
                ...(verify ? { verifyMethod: input.verifyMethod, verifyEvidenceRef: evidenceRef } : { payeeRejectCode: input.rejectCode }),
            },
        }).catch(rethrowPaymentGuard);
        const now = await payeeView(db, ctx, await readPayeeInTx(db, ctx, payeeId), { withAccount: true });
        if (moved.count !== 1) throw erpStaleVersion('payee', now);
        await logEvent(db, ctx, {
            action: verify ? 'ERP_PAYEE_VERIFIED' : 'ERP_PAYEE_REJECTED', entityType: 'ErpPayee', entityId: p.id,
            detailsJson: paymentAudit(verify ? 'erp_payee_verified' : 'erp_payee_rejected', {
                bookId: p.bookId, payeeKind: p.payeeKind, createdByUserId: p.createdByUserId, billAccount: now.billAccount, sharedWithPayees: now.sharedWithPayees,
                ...(verify ? { verifyMethod: input.verifyMethod } : { rejectCode: input.rejectCode }),
            }),
        });
        return { payee: now, replayed: false };
    });
}

/** Stop paying an account. Final: the same account again is a new payee, verified again. */
export async function retireErpPayee(ctx: RequestContext, payeeId: string, input: { expectedVersion: number; retireCode: string }) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPayee', payeeId);
    if (!(ERP_PAYEE_RETIRE_CODES as readonly string[]).includes(input.retireCode)) invalid('retireCode', 'Unknown retire code.');
    const first = await runInTenantContext(ctx, (db) => readPayeeInTx(db, ctx, payeeId));
    if (first.payeeKind === 'EMPLOYEE') await assertErpPayrollPayments(ctx, 'ErpPayee', payeeId);
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, first.bookId);
        const p = await readPayeeInTx(db, ctx, payeeId);
        if (p.payeeStatus === 'RETIRED' && p.retiredByUserId === ctx.userId && p.retireCode === input.retireCode && p.version === input.expectedVersion + 1) {
            return { payee: await payeeView(db, ctx, p, { withAccount: true }), replayed: true };
        }
        if (!(LIVE as string[]).includes(p.payeeStatus)) throw new ConflictError('This payee is no longer in use.', { reason: 'ERP_PAYEE_NOT_LIVE', status: p.payeeStatus });
        const moved = await db.erpPayee.updateMany({
            where: { id: p.id, tenantId: ctx.tenantId, payeeStatus: p.payeeStatus, version: input.expectedVersion },
            data: { payeeStatus: 'RETIRED', retireCode: input.retireCode, retiredByUserId: ctx.userId as string, retiredAt: new Date(), version: input.expectedVersion + 1 },
        }).catch(rethrowPaymentGuard);
        const now = await payeeView(db, ctx, await readPayeeInTx(db, ctx, payeeId), { withAccount: true });
        if (moved.count !== 1) throw erpStaleVersion('payee', now);
        await logEvent(db, ctx, {
            action: 'ERP_PAYEE_RETIRED', entityType: 'ErpPayee', entityId: p.id,
            detailsJson: paymentAudit('erp_payee_retired', { bookId: p.bookId, payeeKind: p.payeeKind, retireCode: input.retireCode, wasVerified: p.payeeStatus === 'VERIFIED' }),
        });
        return { payee: now, replayed: false };
    });
}
