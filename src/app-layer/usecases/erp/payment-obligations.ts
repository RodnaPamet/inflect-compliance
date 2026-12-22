/**
 * Amounts to pay that no supplier bill stands for (Inflect Business P21): a
 * tax or a salary, declared by one person and approved by another before any
 * batch may pay it.
 *
 * What is declared never changes. A corrected amount is a later revision of
 * the same source key, after the one before it was withdrawn or turned down,
 * and one key has at most one live amount. Paying one says nothing about a
 * filing: `filingId` only points at the return it belongs to.
 *
 * A PAYROLL amount names a person: without `erp.payroll_view` its label,
 * source key and payee are null.
 *
 * @module usecases/erp/payment-obligations
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { CURRENCY_CODE, minorAsText, parseAmountMinor } from '@/lib/erp/ledger';
import { ERP_LINE_RESERVING, ERP_OBLIGATION_KINDS, ERP_OBLIGATION_STATUSES, type ErpObligationKind, type ErpPayeeKind } from '@/lib/erp/payments';
import { isUnique, lockErpBook, readBankBook } from './bank-accounts';
import { paymentAudit, refuseOwnPayment, rethrowPaymentGuard } from './payment-guards';
import { assertErpPayrollPayments, readPayeeInTx } from './payment-payees';
import {
    assertErpCommandId, assertErpTreasury, assertErpTreasuryPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId,
    mayReadPayrollPayments,
} from './policy';

/** Who declared it: a person here. A later ERP phase that declares amounts names its own source. */
const MANUAL = 'MANUAL';
const LABEL_MAX = 140;
/** A source key is a reference, not a sentence, so that it names no person. */
const SOURCE_KEY = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
export type ErpObligationStatus = (typeof ERP_OBLIGATION_STATUSES)[number];

const obligationSelect = {
    id: true, bookId: true, obligationKind: true, obligationSource: true, sourceKey: true, sourceRevision: true, obligationLabel: true, payeeId: true,
    ledgerAccountId: true, amountMinor: true, currency: true, dueDay: true, filingId: true, obligationStatus: true, createdByUserId: true, decidedByUserId: true,
    decidedAt: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpPaymentObligationSelect;
export type ErpPaymentObligationRow = Prisma.ErpPaymentObligationGetPayload<{ select: typeof obligationSelect }>;

export interface ErpPaymentObligationInput {
    obligationKind: ErpObligationKind;
    sourceKey: string;
    sourceRevision: number;
    label: string;
    payeeId: string;
    ledgerAccountId: string;
    amount: string;
    currency: string;
    dueDay: string;
    filingId?: string;
    commandId: string;
}

function invalid(field: string, message: string, reason = 'ERP_FIELD_INVALID'): never {
    throw badRequest(message, { reason, field });
}

export async function readObligationInTx(db: PrismaTx, ctx: RequestContext, obligationId: string): Promise<ErpPaymentObligationRow> {
    const row = isErpRecordId(obligationId) ? await db.erpPaymentObligation.findFirst({ where: { tenantId: ctx.tenantId, id: obligationId }, select: obligationSelect }) : null;
    if (!row) throw notFound('Amount to pay not found.');
    return row;
}

/** What payments hold or have settled of each amount, in minor units. */
async function inPaymentsInTx(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const sums = await db.erpPaymentInstruction.groupBy({
        by: ['obligationId'], where: { tenantId: ctx.tenantId, obligationId: { in: [...ids] }, lineState: { in: [...ERP_LINE_RESERVING, 'SETTLED'] } }, _sum: { amountMinor: true },
    });
    return new Map(sums.map((s) => [s.obligationId as string, s._sum.amountMinor ?? 0]));
}

/**
 * What is still to pay of each amount, in minor units: the amount less what
 * payments hold or have settled. An id the workspace does not have is absent.
 * Read under the book's lock when a payment is decided from it.
 */
export async function obligationRemainingInTx(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Map<string, number>> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return new Map();
    const rows = await db.erpPaymentObligation.findMany({ where: { tenantId: ctx.tenantId, id: { in: wanted } }, select: { id: true, amountMinor: true }, take: wanted.length });
    const paid = await inPaymentsInTx(db, ctx, rows.map((r) => r.id));
    return new Map(rows.map((r) => [r.id, Math.max(0, r.amountMinor - (paid.get(r.id) ?? 0))]));
}

export async function obligationViews(db: PrismaTx, ctx: RequestContext, rows: readonly ErpPaymentObligationRow[]) {
    if (rows.length === 0) return [];
    const payroll = mayReadPayrollPayments(ctx);
    const payeeIds = [...new Set(rows.filter((r) => payroll || r.obligationKind !== 'PAYROLL').map((r) => r.payeeId))];
    const accountIds = [...new Set(rows.map((r) => r.ledgerAccountId))];
    const [paid, payees, accounts] = [
        await inPaymentsInTx(db, ctx, rows.map((r) => r.id)),
        payeeIds.length === 0 ? [] : await db.erpPayee.findMany({
            where: { tenantId: ctx.tenantId, id: { in: payeeIds } },
            select: { id: true, payeeKind: true, payeeLegalName: true, payeeAccountTail: true, payeeStatus: true }, take: payeeIds.length,
        }),
        await db.erpAccount.findMany({ where: { tenantId: ctx.tenantId, id: { in: accountIds } }, select: { id: true, code: true, label: true }, take: accountIds.length }),
    ];
    const payeeOf = new Map(payees.map((p) => [p.id, p]));
    const accountOf = new Map(accounts.map((a) => [a.id, a]));
    const person = isErpPerson(ctx) && ctx.appPermissions?.erp?.treasury_view === true;
    return rows.map((o) => {
        const shown = payroll || o.obligationKind !== 'PAYROLL';
        const payee = shown ? payeeOf.get(o.payeeId) : undefined;
        const account = accountOf.get(o.ledgerAccountId);
        const held = paid.get(o.id) ?? 0;
        const live = o.obligationStatus === 'PROPOSED' || o.obligationStatus === 'APPROVED';
        return {
            id: o.id, bookId: o.bookId, obligationKind: o.obligationKind as ErpObligationKind, source: o.obligationSource, sourceKey: shown ? o.sourceKey : null, sourceRevision: o.sourceRevision,
            label: shown ? o.obligationLabel : null, redacted: !shown,
            payee: payee ? { id: payee.id, payeeKind: payee.payeeKind as ErpPayeeKind, legalName: payee.payeeLegalName, ibanTail: payee.payeeAccountTail, status: payee.payeeStatus } : null,
            ledgerAccount: { id: o.ledgerAccountId, code: account?.code ?? null, label: account?.label ?? null },
            amount: minorAsText(o.amountMinor), currency: o.currency, dueDay: dateAsDay(o.dueDay), filingId: o.filingId, status: o.obligationStatus as ErpObligationStatus,
            inPayments: minorAsText(held), remaining: minorAsText(Math.max(0, o.amountMinor - held)),
            createdByUserId: o.createdByUserId, createdAt: o.createdAt.toISOString(), decidedByUserId: o.decidedByUserId, decidedAt: o.decidedAt?.toISOString() ?? null, version: o.version,
            can: {
                decide: person && shown && o.obligationStatus === 'PROPOSED' && o.createdByUserId !== ctx.userId && holdsErpKey(ctx, 'accounting_approve'),
                withdraw: person && shown && live && held === 0 && holdsErpKey(ctx, 'accounting_manage'),
            },
        };
    });
}

export async function obligationView(db: PrismaTx, ctx: RequestContext, row: ErpPaymentObligationRow) {
    return (await obligationViews(db, ctx, [row]))[0];
}
export type ErpPaymentObligationView = Awaited<ReturnType<typeof obligationView>>;

/** A book's amounts to pay, newest first. */
export async function listErpPaymentObligations(
    ctx: RequestContext, bookId: string, q: { obligationKind?: ErpObligationKind; status?: ErpObligationStatus; limit?: number; cursor?: string } = {},
) {
    await assertErpTreasury(ctx, 'view', 'ErpPaymentObligation');
    const take = erpPageSize(q.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = await readBankBook(db, ctx, bookId);
        const rows = await db.erpPaymentObligation.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, ...(q.obligationKind ? { obligationKind: q.obligationKind } : {}), ...(q.status ? { obligationStatus: q.status } : {}) },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}), select: obligationSelect,
        });
        const page = rows.slice(0, take);
        return { bookId: book.id, items: await obligationViews(db, ctx, page), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

export async function getErpPaymentObligation(ctx: RequestContext, obligationId: string) {
    await assertErpTreasury(ctx, 'view', 'ErpPaymentObligation', obligationId);
    return runInTenantContext(ctx, async (db) => obligationView(db, ctx, await readObligationInTx(db, ctx, obligationId)));
}

/** The liability a payment settles: one its bank match can later post against. */
async function assertLiability(db: PrismaTx, ctx: RequestContext, bookId: string, accountId: string, currency: string): Promise<void> {
    const account = await db.erpAccount.findFirst({
        where: { tenantId: ctx.tenantId, bookId, id: accountId }, select: { kind: true, nature: true, controlKind: true, currency: true, restricted: true, requiredDimensions: true },
    });
    if (!account) invalid('ledgerAccountId', 'That account is not in this book.', 'ERP_ACCOUNT_UNKNOWN');
    if (account.kind !== 'POSTING' || account.nature !== 'CREDIT' || account.controlKind !== 'NONE' || account.restricted || account.requiredDimensions.length > 0) {
        throw new ConflictError('Choose an open liability account that takes postings.', { reason: 'ERP_PAYMENT_OBLIGATION_ACCOUNT', field: 'ledgerAccountId' });
    }
    if (account.currency !== null && account.currency !== currency) {
        throw new ConflictError('That account is kept in another currency.', { reason: 'ERP_PAYMENT_OBLIGATION_CURRENCY', field: 'currency' });
    }
}

/** Declare a tax or a salary to pay. No batch may pay it until somebody else approves it. */
export async function createErpPaymentObligation(ctx: RequestContext, bookId: string, input: ErpPaymentObligationInput) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentObligation');
    const commandId = assertErpCommandId(input.commandId);
    if (!(ERP_OBLIGATION_KINDS as readonly string[]).includes(input.obligationKind)) invalid('obligationKind', 'Say TAX or PAYROLL.');
    if (input.obligationKind === 'PAYROLL') await assertErpPayrollPayments(ctx, 'ErpPaymentObligation', '-');
    if (typeof input.sourceKey !== 'string' || !SOURCE_KEY.test(input.sourceKey)) invalid('sourceKey', 'A source key is 1 to 80 letters, digits and . _ : / - signs.');
    if (!Number.isInteger(input.sourceRevision) || input.sourceRevision < 1 || input.sourceRevision > 100_000) invalid('sourceRevision', 'A revision is a whole number from 1.');
    const label = sanitizePlainText(input.label ?? '').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
    if (!label) invalid('label', 'Say what is paid.');
    const amountMinor = parseAmountMinor(input.amount) ?? invalid('amount', 'An amount is a positive number with at most two decimals.');
    if (typeof input.currency !== 'string' || !CURRENCY_CODE.test(input.currency)) invalid('currency', 'A currency is three capital letters.');
    if (!isCalendarDay(input.dueDay)) invalid('dueDay', 'A day is YYYY-MM-DD.');
    if (input.filingId !== undefined && input.obligationKind !== 'TAX') invalid('filingId', 'Only a tax belongs to a filing.');
    const commandHash = erpFingerprint({
        by: ctx.userId ?? null, bookId, obligationKind: input.obligationKind, sourceKey: input.sourceKey, sourceRevision: input.sourceRevision, label, payeeId: input.payeeId,
        ledgerAccountId: input.ledgerAccountId, amountMinor, currency: input.currency, dueDay: input.dueDay, filingId: input.filingId ?? null,
    });
    const write = () => runInTenantContext(ctx, async (db) => {
        const book = await readBankBook(db, ctx, bookId);
        await lockErpBook(db, book.id);
        const before = await db.erpPaymentObligation.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: obligationSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('That command id was used for another amount to pay.', { reason: 'ERP_PAYMENT_OBLIGATION_COMMAND_REUSED' });
            return { obligation: await obligationView(db, ctx, before), replayed: true };
        }
        if (book.status === 'ARCHIVED') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        const payee = await readPayeeInTx(db, ctx, input.payeeId);
        if (payee.bookId !== book.id || (payee.payeeKind === 'EMPLOYEE' && !mayReadPayrollPayments(ctx))) throw notFound('Payee not found.');
        const takes: readonly string[] = input.obligationKind === 'TAX' ? ['TAX_AUTHORITY'] : ['EMPLOYEE', 'OTHER'];
        if (!takes.includes(payee.payeeKind)) {
            throw new ConflictError('That payee does not take this kind of payment.', { reason: 'ERP_PAYMENT_OBLIGATION_PAYEE', field: 'payeeId', payeeKind: payee.payeeKind });
        }
        assertPayeeLive(payee);
        await assertLiability(db, ctx, book.id, input.ledgerAccountId, input.currency);
        if (input.filingId !== undefined) {
            const filing = await db.erpFilingObligation.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, id: input.filingId }, select: { id: true } });
            if (!filing) invalid('filingId', 'That filing is not in this book.', 'ERP_FILING_UNKNOWN');
        }
        const last = await db.erpPaymentObligation.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, obligationSource: MANUAL, sourceKey: input.sourceKey }, orderBy: { sourceRevision: 'desc' },
            select: { id: true, sourceRevision: true, obligationStatus: true },
        });
        if (last && (last.obligationStatus === 'PROPOSED' || last.obligationStatus === 'APPROVED')) {
            throw new ConflictError('This source key already has an amount to pay. Withdraw it first.', { reason: 'ERP_PAYMENT_OBLIGATION_LIVE', obligationId: last.id });
        }
        if (last && input.sourceRevision <= last.sourceRevision) {
            throw new ConflictError('A later revision of this source key was already declared.', { reason: 'ERP_PAYMENT_OBLIGATION_REVISION', latestRevision: last.sourceRevision });
        }
        const made = await db.erpPaymentObligation.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, obligationKind: input.obligationKind, obligationSource: MANUAL, sourceKey: input.sourceKey, sourceRevision: input.sourceRevision,
                obligationLabel: label, payeeId: payee.id, ledgerAccountId: input.ledgerAccountId, amountMinor, currency: input.currency, dueDay: dayAsDate(input.dueDay),
                filingId: input.filingId ?? null, createdByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: obligationSelect,
        });
        await logEvent(db, ctx, { action: 'ERP_PAYMENT_OBLIGATION_CREATED', entityType: 'ErpPaymentObligation', entityId: made.id, detailsJson: paymentAudit('erp_payment_obligation_created', auditFacts(made)) });
        return { obligation: await obligationView(db, ctx, made), replayed: false };
    });
    try {
        return await write();
    } catch (err) {
        // The same command sent for two books at once: the loser reads the winner.
        if (!isUnique(err)) throw err;
        return write();
    }
}

function assertPayeeLive(payee: { payeeStatus: string }): void {
    if (payee.payeeStatus !== 'PENDING' && payee.payeeStatus !== 'VERIFIED') {
        throw new ConflictError('This payee is no longer in use.', { reason: 'ERP_PAYEE_NOT_LIVE', status: payee.payeeStatus });
    }
}

/** The trail names no payee and no amount of a salary: either would tell who is paid what. */
function auditFacts(o: ErpPaymentObligationRow) {
    return {
        bookId: o.bookId, obligationKind: o.obligationKind, sourceRevision: o.sourceRevision, dueDay: dateAsDay(o.dueDay), currency: o.currency,
        ...(o.obligationKind === 'PAYROLL' ? {} : { amount: minorAsText(o.amountMinor), payeeId: o.payeeId, sourceKey: o.sourceKey, filingId: o.filingId }),
    };
}

/** Approve a declared amount so a batch may pay it, or turn it down. Never by whoever declared it. */
export async function decideErpPaymentObligation(ctx: RequestContext, obligationId: string, input: { expectedVersion: number; decision: 'APPROVE' | 'REJECT' }) {
    await assertErpTreasuryPerson(ctx, 'accounting_approve', 'ErpPaymentObligation', obligationId);
    if (input.decision !== 'APPROVE' && input.decision !== 'REJECT') invalid('decision', 'Say APPROVE or REJECT.');
    const approve = input.decision === 'APPROVE';
    const status: ErpObligationStatus = approve ? 'APPROVED' : 'REJECTED';
    const first = await runInTenantContext(ctx, (db) => readObligationInTx(db, ctx, obligationId));
    if (first.obligationKind === 'PAYROLL') await assertErpPayrollPayments(ctx, 'ErpPaymentObligation', obligationId);
    if (first.createdByUserId === ctx.userId) await refuseOwnPayment(ctx, 'ErpPaymentObligation', obligationId);
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, first.bookId);
        const o = await readObligationInTx(db, ctx, obligationId);
        if (o.obligationStatus === status && o.decidedByUserId === ctx.userId && o.version === input.expectedVersion + 1) {
            return { obligation: await obligationView(db, ctx, o), replayed: true };
        }
        if (o.obligationStatus !== 'PROPOSED') throw new ConflictError('This amount was already decided.', { reason: 'ERP_PAYMENT_OBLIGATION_DECIDED', status: o.obligationStatus });
        if (approve) assertPayeeLive(await readPayeeInTx(db, ctx, o.payeeId));
        const moved = await db.erpPaymentObligation.updateMany({
            where: { id: o.id, tenantId: ctx.tenantId, obligationStatus: 'PROPOSED', version: input.expectedVersion },
            data: { obligationStatus: status, decidedByUserId: ctx.userId as string, decidedAt: new Date(), version: input.expectedVersion + 1 },
        }).catch(rethrowPaymentGuard);
        const now = await obligationView(db, ctx, await readObligationInTx(db, ctx, obligationId));
        if (moved.count !== 1) throw erpStaleVersion('amount to pay', now);
        await logEvent(db, ctx, {
            action: approve ? 'ERP_PAYMENT_OBLIGATION_APPROVED' : 'ERP_PAYMENT_OBLIGATION_REJECTED', entityType: 'ErpPaymentObligation', entityId: o.id,
            detailsJson: paymentAudit(approve ? 'erp_payment_obligation_approved' : 'erp_payment_obligation_rejected', { ...auditFacts(o), createdByUserId: o.createdByUserId }),
        });
        return { obligation: now, replayed: false };
    });
}

/** Take back a declared amount that no payment holds or has settled. */
export async function withdrawErpPaymentObligation(ctx: RequestContext, obligationId: string, input: { expectedVersion: number }) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentObligation', obligationId);
    const first = await runInTenantContext(ctx, (db) => readObligationInTx(db, ctx, obligationId));
    if (first.obligationKind === 'PAYROLL') await assertErpPayrollPayments(ctx, 'ErpPaymentObligation', obligationId);
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, first.bookId);
        const o = await readObligationInTx(db, ctx, obligationId);
        if (o.obligationStatus === 'WITHDRAWN' && o.version === input.expectedVersion + 1) return { obligation: await obligationView(db, ctx, o), replayed: true };
        if (o.obligationStatus !== 'PROPOSED' && o.obligationStatus !== 'APPROVED') {
            throw new ConflictError('This amount is no longer to be paid.', { reason: 'ERP_PAYMENT_OBLIGATION_DECIDED', status: o.obligationStatus });
        }
        if (o.version !== input.expectedVersion) throw erpStaleVersion('amount to pay', await obligationView(db, ctx, o));
        if (((await inPaymentsInTx(db, ctx, [o.id])).get(o.id) ?? 0) > 0) {
            throw new ConflictError('A payment holds or has paid this amount.', { reason: 'ERP_PAYMENT_OBLIGATION_IN_BATCH' });
        }
        const moved = await db.erpPaymentObligation.updateMany({
            where: { id: o.id, tenantId: ctx.tenantId, obligationStatus: o.obligationStatus, version: o.version }, data: { obligationStatus: 'WITHDRAWN', version: o.version + 1 },
        }).catch(rethrowPaymentGuard);
        const now = await obligationView(db, ctx, await readObligationInTx(db, ctx, obligationId));
        if (moved.count !== 1) throw erpStaleVersion('amount to pay', now);
        await logEvent(db, ctx, {
            action: 'ERP_PAYMENT_OBLIGATION_WITHDRAWN', entityType: 'ErpPaymentObligation', entityId: o.id,
            detailsJson: paymentAudit('erp_payment_obligation_withdrawn', { ...auditFacts(o), wasApproved: o.obligationStatus === 'APPROVED' }),
        });
        return { obligation: now, replayed: false };
    });
}
