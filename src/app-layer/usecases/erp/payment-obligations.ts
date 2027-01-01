/**
 * Amounts to pay that no supplier bill stands for (Inflect Business P21): a
 * tax or a salary, declared by one person and approved by another before any
 * batch may pay it.
 *
 * What is declared never changes. A corrected amount is a later revision of
 * the same source key, after the one before it was withdrawn or turned down,
 * and one key has at most one live amount. An amount a payroll declaration
 * makes is the exception: each revision of its key carries a difference, and
 * together they never pass what the newest declaration says the month owes.
 * Paying one says nothing about a filing: `filingId` only points at the return
 * it belongs to.
 *
 * Withdrawing one closes what is still to pay of it: what payments settled
 * stays paid, and the same source key may then carry its next revision.
 *
 * A PAYROLL amount is one person's salary, or a tax that tells it: without
 * `erp.payroll_view` its label, source key, payee, day and every figure of it
 * are null.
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
import { DECLARATION_PAYMENT_SOURCE, monthOfPaymentKey } from '@/lib/erp/declarations/payments';
import { isNapPaymentCode, NAP_PAYMENT_CURRENCY, napCodeForSource, type NapPaymentCode } from '@/lib/erp/nap-payments';
import { ERP_LINE_RESERVING, ERP_OBLIGATION_KINDS, ERP_OBLIGATION_STATUSES, type ErpLineState, type ErpObligationKind, type ErpPayeeKind } from '@/lib/erp/payments';
import { isUnique, lockErpBook, readBankBook } from './bank-accounts';
import { lockPayrollInTx } from './hr/payroll/gate';
import { paymentAudit, refuseOwnPayment, rethrowPaymentGuard } from './payment-guards';
import { assertErpPayrollPayments, readPayeeInTx } from './payment-payees';
import {
    assertErpCommandId, assertErpTreasury, assertErpTreasuryPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId,
    mayReadPayrollPayments,
} from './policy';

/** Typed by a person. An approved pay run and an approved declaration name their own source. */
export const MANUAL_PAYMENT_SOURCE = 'MANUAL';
/** The two sources payroll makes amounts to pay from. */
export type ErpPayrollPaymentSource = 'SALARY_INSTRUCTION' | 'PAYROLL_DECLARATION';
const LABEL_MAX = 140;
/** A source key is a reference, not a sentence, so that it names no person. */
const SOURCE_KEY = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
export type ErpObligationStatus = (typeof ERP_OBLIGATION_STATUSES)[number];

export const obligationSelect = {
    id: true, bookId: true, obligationKind: true, obligationSource: true, sourceKey: true, sourceRevision: true, obligationLabel: true, payeeId: true,
    ledgerAccountId: true, amountMinor: true, currency: true, dueDay: true, filingId: true, napPaymentCode: true, obligationStatus: true, createdByUserId: true, decidedByUserId: true,
    decidedAt: true, withdrawnByUserId: true, withdrawnAt: true, commandHash: true, version: true, createdAt: true,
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
    /** Which of НАП's accounts it is paid to. A tax in euro only. */
    napPaymentCode?: string;
    commandId: string;
}

/** The code a typed amount names, or null. НАП takes euro only, so a code on another currency is refused by name. */
function napCodeOf(input: ErpPaymentObligationInput): NapPaymentCode | null {
    const code = input.napPaymentCode;
    if (code === undefined) return null;
    if (input.obligationKind !== 'TAX') invalid('napPaymentCode', 'Only a tax has a payment code of the revenue agency.');
    if (!isNapPaymentCode(code)) return invalid('napPaymentCode', 'That is not a payment code of the revenue agency we know.');
    if (input.currency !== NAP_PAYMENT_CURRENCY) invalid('currency', 'The revenue agency takes payments in euro only.', 'ERP_NAP_PAYMENT_NOT_IN_EURO');
    return code;
}

function invalid(field: string, message: string, reason = 'ERP_FIELD_INVALID'): never {
    throw badRequest(message, { reason, field });
}

export async function readObligationInTx(db: PrismaTx, ctx: RequestContext, obligationId: string): Promise<ErpPaymentObligationRow> {
    const row = isErpRecordId(obligationId) ? await db.erpPaymentObligation.findFirst({ where: { tenantId: ctx.tenantId, id: obligationId }, select: obligationSelect }) : null;
    if (!row) throw notFound('Amount to pay not found.');
    return row;
}

/** What payments of these states carry of each amount, in minor units. */
export async function inPaymentsInTx(db: PrismaTx, ctx: RequestContext, ids: readonly string[], states: readonly ErpLineState[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const sums = await db.erpPaymentInstruction.groupBy({
        by: ['obligationId'], where: { tenantId: ctx.tenantId, obligationId: { in: [...ids] }, lineState: { in: [...states] } }, _sum: { amountMinor: true },
    });
    return new Map(sums.map((s) => [s.obligationId as string, s._sum.amountMinor ?? 0]));
}

export const isLiveObligation = (status: string) => status === 'PROPOSED' || status === 'APPROVED';

/**
 * What is still to pay of each amount, in minor units: the amount less what
 * payments hold or have settled, and nothing of one turned down or withdrawn.
 * An id the workspace does not have is absent.
 * Read under the book's lock when a payment is decided from it.
 */
export async function obligationRemainingInTx(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Map<string, number>> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return new Map();
    const rows = await db.erpPaymentObligation.findMany({ where: { tenantId: ctx.tenantId, id: { in: wanted } }, select: { id: true, amountMinor: true, obligationStatus: true }, take: wanted.length });
    const paid = await inPaymentsInTx(db, ctx, rows.map((r) => r.id), [...ERP_LINE_RESERVING, 'SETTLED']);
    return new Map(rows.map((r) => [r.id, isLiveObligation(r.obligationStatus) ? Math.max(0, r.amountMinor - (paid.get(r.id) ?? 0)) : 0]));
}

/**
 * Money that left the same liability account outside any payment batch, for
 * exactly what is still to pay of an approved amount: it may have been paid
 * already. A reader without bank access is told so, and not which match.
 */
export interface ErpPaidOutside {
    code: 'BANK_MATCH' | 'CASH_VOUCHER';
    day: string | null;
    matchId: string | null;
    voucherId: string | null;
    voucherNumber: number | null;
}
/** The most matches, and the most vouchers, read for one page of amounts. */
const OUTSIDE_MAX = 500;

/** `ErpPaidOutside` by amount. Matches and vouchers are read once for them all. */
export async function paidOutsideInTx(
    db: PrismaTx, ctx: RequestContext, owed: readonly { id: string; bookId: string; ledgerAccountId: string; currency: string; remainingMinor: number; approvedAt: Date }[],
): Promise<Map<string, ErpPaidOutside>> {
    const open = owed.filter((o) => o.remainingMinor > 0);
    if (open.length === 0) return new Map();
    const bookIds = [...new Set(open.map((o) => o.bookId))];
    const accountIds = [...new Set(open.map((o) => o.ledgerAccountId))];
    const figures = [...new Set(open.map((o) => o.remainingMinor))];
    const since = new Date(Math.min(...open.map((o) => o.approvedAt.getTime())));
    const matched = await db.erpBankMatchTarget.findMany({
        where: {
            tenantId: ctx.tenantId, accountId: { in: accountIds }, signedMinor: { in: figures.map((f) => -f) },
            // One whose undoing was only asked for is still in the books.
            match: { bookId: { in: bookIds }, matchStatus: { in: ['APPROVED', 'UNMATCH_REQUESTED'] }, decidedAt: { gt: since } },
        },
        select: { accountId: true, signedMinor: true, match: { select: { id: true, currency: true, entryDay: true, decidedAt: true } } }, orderBy: { id: 'asc' }, take: OUTSIDE_MAX,
    });
    const settled = matched.length === 0 ? [] : await db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, settledMatchId: { in: [...new Set(matched.map((t) => t.match.id))] }, amountMinor: { in: figures } },
        select: { settledMatchId: true, amountMinor: true }, take: OUTSIDE_MAX,
    });
    const ofPayment = new Set(settled.map((s) => `${s.settledMatchId}:${s.amountMinor}`));
    const vouchers = await db.erpCashVoucher.findMany({
        where: { tenantId: ctx.tenantId, bookId: { in: bookIds }, voucherKind: 'PAYMENT', voucherStatus: 'APPROVED', counterAccountId: { in: accountIds }, amountMinor: { in: figures }, decidedAt: { gt: since } },
        select: { id: true, voucherNumber: true, voucherDay: true, counterAccountId: true, amountMinor: true, currency: true, decidedAt: true }, orderBy: { voucherNumber: 'asc' }, take: OUTSIDE_MAX,
    });
    const bank = ctx.appPermissions?.erp?.bank_view === true;
    const found = new Map<string, ErpPaidOutside>();
    for (const o of open) {
        const after = (at: Date | null) => at !== null && at > o.approvedAt;
        const t = matched.find((m) => m.accountId === o.ledgerAccountId && -m.signedMinor === o.remainingMinor && m.match.currency === o.currency && after(m.match.decidedAt)
            && !ofPayment.has(`${m.match.id}:${o.remainingMinor}`));
        const v = t ? undefined : vouchers.find((c) => c.counterAccountId === o.ledgerAccountId && c.amountMinor === o.remainingMinor && c.currency === o.currency && after(c.decidedAt));
        if (t) found.set(o.id, { code: 'BANK_MATCH', day: bank ? dateAsDay(t.match.entryDay) : null, matchId: bank ? t.match.id : null, voucherId: null, voucherNumber: null });
        else if (v) found.set(o.id, { code: 'CASH_VOUCHER', day: dateAsDay(v.voucherDay), matchId: null, voucherId: v.id, voucherNumber: v.voucherNumber });
    }
    return found;
}

/** What a person types at the bank or in НАП's portal to pay a tax, beside the amount and its day. */
export interface ErpNapPaymentFacts {
    /** Null is "no code recorded": an older amount, or one whose code nobody verified. */
    readonly code: NapPaymentCode | null;
    /** The company's ЕИК. */
    readonly taxpayerId: string;
    /** The filing the amount is of, where it names one. */
    readonly document: { readonly service: string; readonly periodLabel: string } | null;
}

/**
 * The facts of every amount here that goes to НАП: a tax, and what a payroll
 * declaration states for so few people that it is kept as payroll's. That one
 * stores no code, so its code is read from what it is for.
 */
async function napPaymentsOfInTx(db: PrismaTx, ctx: RequestContext, rows: readonly ErpPaymentObligationRow[]): Promise<Map<string, ErpNapPaymentFacts>> {
    const due = rows.filter((r) => r.obligationKind === 'TAX' || r.obligationSource === DECLARATION_PAYMENT_SOURCE);
    if (due.length === 0) return new Map();
    const bookIds = [...new Set(due.map((r) => r.bookId))];
    const filingIds = [...new Set(due.flatMap((r) => (r.filingId === null ? [] : [r.filingId])))];
    const books = await db.erpBook.findMany({ where: { tenantId: ctx.tenantId, id: { in: bookIds } }, select: { id: true, taxpayerId: true }, take: bookIds.length });
    const filings = filingIds.length === 0 ? [] : await db.erpFilingObligation.findMany({
        where: { tenantId: ctx.tenantId, id: { in: filingIds } }, select: { id: true, service: true, periodLabel: true }, take: filingIds.length,
    });
    return new Map(due.flatMap((r) => {
        const book = books.find((b) => b.id === r.bookId);
        if (!book) return [];
        const month = r.obligationSource === DECLARATION_PAYMENT_SOURCE ? monthOfPaymentKey(r.sourceKey) : null;
        const filing = filings.find((f) => f.id === r.filingId);
        const code = r.obligationKind === 'PAYROLL' && month ? napCodeForSource(month.liability) : isNapPaymentCode(r.napPaymentCode) ? r.napPaymentCode : null;
        const document = month ? { service: 'SOCIAL_INSURANCE_DECLARATION', periodLabel: month.periodLabel } : filing ? { service: filing.service, periodLabel: filing.periodLabel } : null;
        return [[r.id, { code, taxpayerId: book.taxpayerId, document }] as const];
    }));
}

export async function obligationViews(db: PrismaTx, ctx: RequestContext, rows: readonly ErpPaymentObligationRow[]) {
    if (rows.length === 0) return [];
    const payroll = mayReadPayrollPayments(ctx);
    const payeeIds = [...new Set(rows.filter((r) => payroll || r.obligationKind !== 'PAYROLL').map((r) => r.payeeId))];
    const accountIds = [...new Set(rows.map((r) => r.ledgerAccountId))];
    const [held, settled, payees, accounts] = [
        await inPaymentsInTx(db, ctx, rows.map((r) => r.id), ERP_LINE_RESERVING),
        await inPaymentsInTx(db, ctx, rows.map((r) => r.id), ['SETTLED']),
        payeeIds.length === 0 ? [] : await db.erpPayee.findMany({
            where: { tenantId: ctx.tenantId, id: { in: payeeIds } },
            select: { id: true, payeeKind: true, payeeLegalName: true, payeeAccountTail: true, payeeStatus: true }, take: payeeIds.length,
        }),
        await db.erpAccount.findMany({ where: { tenantId: ctx.tenantId, id: { in: accountIds } }, select: { id: true, code: true, label: true }, take: accountIds.length }),
    ];
    const toNap = await napPaymentsOfInTx(db, ctx, rows.filter((r) => payroll || r.obligationKind !== 'PAYROLL'));
    const payeeOf = new Map(payees.map((p) => [p.id, p]));
    const accountOf = new Map(accounts.map((a) => [a.id, a]));
    const person = isErpPerson(ctx) && ctx.appPermissions?.erp?.treasury_view === true;
    const remainingOf = (o: ErpPaymentObligationRow) => (isLiveObligation(o.obligationStatus) ? Math.max(0, o.amountMinor - (held.get(o.id) ?? 0) - (settled.get(o.id) ?? 0)) : 0);
    const outside = await paidOutsideInTx(db, ctx, rows.filter((o) => (payroll || o.obligationKind !== 'PAYROLL') && o.obligationStatus === 'APPROVED').flatMap((o) =>
        (o.decidedAt ? [{ id: o.id, bookId: o.bookId, ledgerAccountId: o.ledgerAccountId, currency: o.currency, remainingMinor: remainingOf(o), approvedAt: o.decidedAt }] : [])));
    return rows.map((o) => {
        const shown = payroll || o.obligationKind !== 'PAYROLL';
        const payee = shown ? payeeOf.get(o.payeeId) : undefined;
        const account = accountOf.get(o.ledgerAccountId);
        const reserved = held.get(o.id) ?? 0;
        const paid = settled.get(o.id) ?? 0;
        /** A figure of one salary is for whoever may read payroll. */
        const figure = (minor: number) => (shown ? minorAsText(minor) : null);
        return {
            id: o.id, bookId: o.bookId, obligationKind: o.obligationKind as ErpObligationKind, source: o.obligationSource, sourceKey: shown ? o.sourceKey : null, sourceRevision: o.sourceRevision,
            label: shown ? o.obligationLabel : null, redacted: !shown,
            payee: payee ? { id: payee.id, payeeKind: payee.payeeKind as ErpPayeeKind, legalName: payee.payeeLegalName, ibanTail: payee.payeeAccountTail, status: payee.payeeStatus } : null,
            ledgerAccount: { id: o.ledgerAccountId, code: account?.code ?? null, label: account?.label ?? null },
            amount: figure(o.amountMinor), currency: o.currency, dueDay: shown ? dateAsDay(o.dueDay) : null, filingId: o.filingId, napPayment: toNap.get(o.id) ?? null, status: o.obligationStatus as ErpObligationStatus,
            /** What payments hold or have settled, what of that is settled, and what is still to pay. */
            inPayments: figure(reserved + paid), paid: figure(paid), remaining: figure(remainingOf(o)), paidOutside: outside.get(o.id) ?? null,
            createdByUserId: o.createdByUserId, createdAt: o.createdAt.toISOString(), decidedByUserId: o.decidedByUserId, decidedAt: o.decidedAt?.toISOString() ?? null,
            withdrawnByUserId: o.withdrawnByUserId, withdrawnAt: o.withdrawnAt?.toISOString() ?? null, version: o.version,
            can: {
                decide: person && shown && o.obligationStatus === 'PROPOSED' && o.createdByUserId !== ctx.userId && holdsErpKey(ctx, 'accounting_approve'),
                withdraw: person && shown && isLiveObligation(o.obligationStatus) && reserved === 0 && holdsErpKey(ctx, 'accounting_manage'),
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

/** Why no payment can settle this account; null when one can. A bank match must be able to post against it later. */
export async function liabilityRefusalInTx(db: PrismaTx, ctx: RequestContext, bookId: string, accountId: string, currency: string): Promise<'UNKNOWN' | 'ACCOUNT' | 'CURRENCY' | null> {
    const account = await db.erpAccount.findFirst({
        where: { tenantId: ctx.tenantId, bookId, id: accountId }, select: { kind: true, nature: true, controlKind: true, currency: true, restricted: true, requiredDimensions: true },
    });
    if (!account) return 'UNKNOWN';
    if (account.kind !== 'POSTING' || account.nature !== 'CREDIT' || account.controlKind !== 'NONE' || account.restricted || account.requiredDimensions.length > 0) return 'ACCOUNT';
    return account.currency !== null && account.currency !== currency ? 'CURRENCY' : null;
}

async function assertLiability(db: PrismaTx, ctx: RequestContext, bookId: string, accountId: string, currency: string): Promise<void> {
    const refusal = await liabilityRefusalInTx(db, ctx, bookId, accountId, currency);
    if (refusal === 'UNKNOWN') invalid('ledgerAccountId', 'That account is not in this book.', 'ERP_ACCOUNT_UNKNOWN');
    if (refusal === 'ACCOUNT') {
        throw new ConflictError('Choose an open liability account that takes postings.', { reason: 'ERP_PAYMENT_OBLIGATION_ACCOUNT', field: 'ledgerAccountId' });
    }
    if (refusal === 'CURRENCY') {
        throw new ConflictError('That account is kept in another currency.', { reason: 'ERP_PAYMENT_OBLIGATION_CURRENCY', field: 'currency' });
    }
}

/** The payroll lock before the book's, for anything that moves a payroll amount: what it was made from must not change meanwhile. */
export async function lockForPaymentInTx(db: PrismaTx, ctx: RequestContext, bookId: string, kind: string): Promise<void> {
    if (kind === 'PAYROLL') await lockPayrollInTx(db, ctx.tenantId, bookId);
    await lockErpBook(db, bookId);
}

export interface SourcedObligation {
    readonly bookId: string;
    readonly obligationKind: ErpObligationKind;
    readonly source: ErpPayrollPaymentSource;
    readonly sourceKey: string;
    readonly sourceRevision: number;
    /** Names the month and what is owed, never a person. */
    readonly label: string;
    readonly payeeId: string;
    readonly ledgerAccountId: string;
    readonly amountMinor: number;
    readonly dueDay: Date;
    /** НАП's payment code of a tax; null when nobody verified one. An amount kept as payroll's stores none. */
    readonly napPaymentCode: NapPaymentCode | null;
    readonly commandId: string;
    readonly commandHash: string;
}

/**
 * Propose an amount payroll worked out. It starts like any other: somebody
 * else approves it before a batch pays it. The caller holds both locks and has
 * checked the payee and the account; the database holds the rest.
 */
export async function proposeSourcedObligationInTx(db: PrismaTx, ctx: RequestContext, o: SourcedObligation): Promise<ErpPaymentObligationRow> {
    const made = await db.erpPaymentObligation.create({
        data: {
            tenantId: ctx.tenantId, bookId: o.bookId, obligationKind: o.obligationKind, obligationSource: o.source, sourceKey: o.sourceKey, sourceRevision: o.sourceRevision,
            obligationLabel: o.label, payeeId: o.payeeId, ledgerAccountId: o.ledgerAccountId, amountMinor: o.amountMinor, currency: 'EUR', dueDay: o.dueDay,
            napPaymentCode: o.obligationKind === 'TAX' ? o.napPaymentCode : null,
            createdByUserId: ctx.userId as string, commandId: o.commandId, commandHash: o.commandHash,
        },
        select: obligationSelect,
    }).catch(rethrowPaymentGuard);
    await logEvent(db, ctx, {
        action: 'ERP_PAYMENT_OBLIGATION_CREATED', entityType: 'ErpPaymentObligation', entityId: made.id,
        detailsJson: paymentAudit('erp_payment_obligation_created', { ...auditFacts(made), source: o.source }),
    });
    return made;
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
    const napPaymentCode = napCodeOf(input);
    const commandHash = erpFingerprint({
        by: ctx.userId ?? null, bookId, obligationKind: input.obligationKind, sourceKey: input.sourceKey, sourceRevision: input.sourceRevision, label, payeeId: input.payeeId,
        ledgerAccountId: input.ledgerAccountId, amountMinor, currency: input.currency, dueDay: input.dueDay, filingId: input.filingId ?? null,
        // Added only when given, so that a command sent before the code existed still replays.
        ...(napPaymentCode === null ? {} : { napPaymentCode }),
    });
    const write = () => runInTenantContext(ctx, async (db) => {
        const book = await readBankBook(db, ctx, bookId);
        await lockForPaymentInTx(db, ctx, book.id, input.obligationKind);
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
            where: { tenantId: ctx.tenantId, bookId: book.id, obligationSource: MANUAL_PAYMENT_SOURCE, sourceKey: input.sourceKey }, orderBy: { sourceRevision: 'desc' },
            select: { id: true, sourceRevision: true, obligationStatus: true },
        });
        if (last && isLiveObligation(last.obligationStatus)) {
            throw new ConflictError('This source key already has an amount to pay. Withdraw it first.', { reason: 'ERP_PAYMENT_OBLIGATION_LIVE', obligationId: last.id });
        }
        if (last && input.sourceRevision <= last.sourceRevision) {
            throw new ConflictError('A later revision of this source key was already declared.', { reason: 'ERP_PAYMENT_OBLIGATION_REVISION', latestRevision: last.sourceRevision });
        }
        const made = await db.erpPaymentObligation.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, obligationKind: input.obligationKind, obligationSource: MANUAL_PAYMENT_SOURCE, sourceKey: input.sourceKey, sourceRevision: input.sourceRevision,
                obligationLabel: label, payeeId: payee.id, ledgerAccountId: input.ledgerAccountId, amountMinor, currency: input.currency, dueDay: dayAsDate(input.dueDay),
                filingId: input.filingId ?? null, napPaymentCode, createdByUserId: ctx.userId as string, commandId, commandHash,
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
        ...(o.obligationKind === 'PAYROLL' ? {} : { ...(o.obligationSource === MANUAL_PAYMENT_SOURCE ? { amount: minorAsText(o.amountMinor) } : {}), payeeId: o.payeeId, sourceKey: o.sourceKey, filingId: o.filingId }),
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
        await lockForPaymentInTx(db, ctx, first.bookId, first.obligationKind);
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

/**
 * Take back what is still to pay of an amount, once no payment holds any of
 * it. What payments settled stays paid and recorded.
 */
export async function withdrawErpPaymentObligation(ctx: RequestContext, obligationId: string, input: { expectedVersion: number }) {
    await assertErpTreasuryPerson(ctx, 'accounting_manage', 'ErpPaymentObligation', obligationId);
    const first = await runInTenantContext(ctx, (db) => readObligationInTx(db, ctx, obligationId));
    if (first.obligationKind === 'PAYROLL') await assertErpPayrollPayments(ctx, 'ErpPaymentObligation', obligationId);
    return runInTenantContext(ctx, async (db) => {
        await lockForPaymentInTx(db, ctx, first.bookId, first.obligationKind);
        const o = await readObligationInTx(db, ctx, obligationId);
        if (o.obligationStatus === 'WITHDRAWN' && o.version === input.expectedVersion + 1) return { obligation: await obligationView(db, ctx, o), replayed: true };
        if (!isLiveObligation(o.obligationStatus)) {
            throw new ConflictError('This amount is no longer to be paid.', { reason: 'ERP_PAYMENT_OBLIGATION_DECIDED', status: o.obligationStatus });
        }
        if (o.version !== input.expectedVersion) throw erpStaleVersion('amount to pay', await obligationView(db, ctx, o));
        if (((await inPaymentsInTx(db, ctx, [o.id], ERP_LINE_RESERVING)).get(o.id) ?? 0) > 0) {
            throw new ConflictError('A payment on its way still holds some of this amount.', { reason: 'ERP_PAYMENT_OBLIGATION_IN_BATCH' });
        }
        const partPaid = ((await inPaymentsInTx(db, ctx, [o.id], ['SETTLED'])).get(o.id) ?? 0) > 0;
        const moved = await db.erpPaymentObligation.updateMany({
            where: { id: o.id, tenantId: ctx.tenantId, obligationStatus: o.obligationStatus, version: o.version },
            data: { obligationStatus: 'WITHDRAWN', withdrawnByUserId: ctx.userId as string, withdrawnAt: new Date(), version: o.version + 1 },
        }).catch(rethrowPaymentGuard);
        const now = await obligationView(db, ctx, await readObligationInTx(db, ctx, obligationId));
        if (moved.count !== 1) throw erpStaleVersion('amount to pay', now);
        await logEvent(db, ctx, {
            action: 'ERP_PAYMENT_OBLIGATION_WITHDRAWN', entityType: 'ErpPaymentObligation', entityId: o.id,
            detailsJson: paymentAudit('erp_payment_obligation_withdrawn', { ...auditFacts(o), wasApproved: o.obligationStatus === 'APPROVED', partPaid }),
        });
        return { obligation: now, replayed: false };
    });
}
