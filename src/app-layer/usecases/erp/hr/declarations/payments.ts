/**
 * What an approved declaration says a month owes, as amounts to pay (Inflect
 * Business P24). Only a person asks for it, each amount is a proposal somebody
 * else approves, and only the difference to what already stands is asked for.
 * What НАП answers to a filing moves none of these.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { D6_FIELDS, ZERO_D6, type D6Amounts, type DeclarationKind } from '@/lib/erp/declarations/contract';
import {
    DECLARATION_PAYMENT_SOURCE, DECLARED_LIABILITIES, declarationPaymentKey, planDeclarationPayment, tellsOnePersonsPay,
    type DeclarationPaymentOutcome, type DeclarationPaymentPlan, type DeclaredLiability,
} from '@/lib/erp/declarations/payments';
import { napCodeForSource } from '@/lib/erp/nap-payments';
import { contributionsOf } from '@/lib/erp/declarations/record';
import { minorAsText } from '@/lib/erp/ledger';
import { lockErpBook } from '../../bank-accounts';
import { liabilityRefusalInTx, proposeSourcedObligationInTx } from '../../payment-obligations';
import { askedUnderKeysInTx, type AskedUnderKey } from '../../payment-sources';
import { ERP_PAYMENT_TX_TIMEOUT_MS } from '../../payment-notices';
import { assertErpCommandId, erpFingerprint, isErpRecordId } from '../../policy';
import { lockPayrollInTx } from '../payroll/gate';
import { pinnedPostingMapInTx } from '../payroll/posting-maps';
import { readPayrollBookInTx } from '../payroll/setup';
import { assertPaymentRegistrar, assertPayrollPaymentsRead, assertRegistrationActive, assertSameCommand, mayRegisterPayments, rowCommandId, typedAmountsInTx } from '../payment-registration';
import { disputedMonthsInTx, requireDeclarationMonth, type DeclarationMonth } from './disputes';
import { filedBeforeInTx } from './sources';
import { assertErpEffectsOpenInTx } from '../../cutover/authority';

const LABELS: Readonly<Record<DeclaredLiability, string>> = {
    STATE_INSURANCE: 'State insurance', SUPPLEMENTARY_PENSION: 'Supplementary pension insurance', PROFESSIONAL_PENSION: 'Professional pension fund',
    HEALTH_INSURANCE: 'Health insurance', INCOME_TAX: 'Income tax on employment',
};

const declarationSelect = {
    id: true, bookId: true, declarationKind: true, periodLabel: true, sequence: true, declarationStatus: true, sourceRunIds: true, peopleCount: true, recordCount: true,
} satisfies Prisma.ErpDeclarationSelect;
type DeclarationRow = Prisma.ErpDeclarationGetPayload<{ select: typeof declarationSelect }>;

async function readDeclarationInTx(db: PrismaTx, ctx: RequestContext, declarationId: string): Promise<DeclarationRow> {
    const row = isErpRecordId(declarationId) ? await db.erpDeclaration.findFirst({ where: { id: declarationId, tenantId: ctx.tenantId }, select: declarationSelect }) : null;
    if (!row) throw notFound('Declaration not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return row;
}

const monthOf = (d: DeclarationRow): DeclarationMonth => ({ bookId: d.bookId, declarationKind: d.declarationKind as DeclarationKind, periodLabel: d.periodLabel });

/** The declaration that says the whole of what the month owes now. */
async function newestApprovedInTx(db: PrismaTx, tenantId: string, month: DeclarationMonth): Promise<DeclarationRow | null> {
    return db.erpDeclaration.findFirst({ where: { tenantId, ...month, declarationStatus: 'APPROVED' }, orderBy: { sequence: 'desc' }, select: declarationSelect });
}

interface PlannedLiability {
    readonly liability: DeclaredLiability;
    readonly sourceKey: string;
    /** Null when the newest declaration no longer holds it. */
    readonly dueOn: Date | null;
    readonly plan: DeclarationPaymentPlan;
    readonly asked: readonly AskedUnderKey[];
}

/** Liabilities read of one month: far more than its declarations hold. */
const STATED_READ_MAX = 1_000;

/** Every liability the newest declaration holds, and any an earlier one asked for that it no longer does. */
async function planMonthInTx(db: PrismaTx, ctx: RequestContext, month: DeclarationMonth, newest: DeclarationRow | null): Promise<PlannedLiability[]> {
    const stated = newest === null ? [] : await db.erpDeclarationLiability.findMany({
        where: { tenantId: ctx.tenantId, declaration: { ...month, declarationStatus: 'APPROVED' } },
        select: { declarationId: true, liability: true, amountMinor: true, dueOn: true }, orderBy: [{ dueOn: 'asc' }, { id: 'asc' }], take: STATED_READ_MAX,
    });
    const owed = stated.filter((o) => o.declarationId === newest?.id);
    const keyOf = (liability: DeclaredLiability) => declarationPaymentKey(month.declarationKind, month.periodLabel, liability);
    const asked = await askedUnderKeysInTx(db, ctx, { bookId: month.bookId, source: DECLARATION_PAYMENT_SOURCE, keys: DECLARED_LIABILITIES.map(keyOf) });
    return DECLARED_LIABILITIES.flatMap((liability) => {
        const sourceKey = keyOf(liability);
        const row = owed.find((o) => o.liability === liability);
        const own = asked.filter((a) => a.sourceKey === sourceKey);
        if (row === undefined && own.length === 0) return [];
        const plan = planDeclarationPayment(row?.amountMinor ?? 0, own);
        // What an earlier declaration stated and nobody asked for yet stays due on its own day, not on the later one's.
        const oldest = stated.find((o) => o.liability === liability && o.amountMinor > plan.carriedMinor);
        const dueOn = row === undefined ? null : plan.outcome === 'TO_PROPOSE' && oldest !== undefined ? oldest.dueOn : row.dueOn;
        return [{ liability, sourceKey, dueOn, plan, asked: own }];
    });
}

export interface DeclarationLiabilityPayments {
    readonly liability: DeclaredLiability;
    readonly outcome: DeclarationPaymentOutcome;
    readonly dueOn: string | null;
    /** Decimal text in euro. What the newest approved declaration says the month owes. */
    readonly whole: string;
    /** Of that, what live or paid amounts carry. */
    readonly carried: string;
    readonly paid: string;
    /** Still to be proposed; '0.00' when nothing is. */
    readonly toPropose: string;
    /** What stands beyond what the month owes; '0.00' when nothing does. */
    readonly overpaid: string;
    /** When overpaid: unpaid amounts a person may withdraw. */
    readonly withdrawable: ReadonlyArray<{ readonly id: string; readonly version: number }>;
    readonly obligations: ReadonlyArray<{
        readonly id: string; readonly version: number; readonly revision: number; readonly status: string; readonly amount: string;
        /** What payments hold or have settled of it. */
        readonly inPayments: string; readonly paid: string;
    }>;
}

function liabilityView({ liability, dueOn, plan, asked }: PlannedLiability): DeclarationLiabilityPayments {
    return {
        liability, outcome: plan.outcome, dueOn: dueOn === null ? null : dateAsDay(dueOn), whole: minorAsText(plan.wholeMinor), carried: minorAsText(plan.carriedMinor),
        paid: minorAsText(asked.reduce((n, a) => n + a.settledMinor, 0)), toPropose: minorAsText(Math.max(0, plan.differenceMinor)), overpaid: minorAsText(Math.max(0, 0 - plan.differenceMinor)),
        withdrawable: plan.withdrawable,
        obligations: asked.map((a) => ({
            id: a.id, version: a.version, revision: a.revision, status: a.status, amount: minorAsText(a.amountMinor), inPayments: minorAsText(a.heldMinor + a.settledMinor), paid: minorAsText(a.settledMinor),
        })),
    };
}

export interface DeclarationPaymentsView extends DeclarationMonth {
    /** The newest approved declaration; null before there is one. */
    readonly declarationId: string | null;
    readonly sequence: number | null;
    /** While true, no payment of this month is submitted, approved or released. */
    readonly disputed: boolean;
    readonly currency: 'EUR';
    readonly liabilities: readonly DeclarationLiabilityPayments[];
    readonly can: { readonly propose: boolean };
}

async function monthViewInTx(db: PrismaTx, ctx: RequestContext, month: DeclarationMonth): Promise<DeclarationPaymentsView> {
    const newest = await newestApprovedInTx(db, ctx.tenantId, month);
    const planned = await planMonthInTx(db, ctx, month, newest);
    const disputed = await disputedMonthsInTx(db, ctx.tenantId, month.bookId, [month.periodLabel]);
    return {
        ...month, declarationId: newest?.id ?? null, sequence: newest?.sequence ?? null, disputed: disputed.has(`${month.declarationKind}:${month.periodLabel}`), currency: 'EUR',
        liabilities: planned.map(liabilityView), can: { propose: mayRegisterPayments(ctx) && planned.some((p) => p.plan.outcome === 'TO_PROPOSE') },
    };
}

/** What a declared month owes, and the amounts to pay that stand for it. */
export async function readDeclarationPayments(ctx: RequestContext, q: DeclarationMonth): Promise<DeclarationPaymentsView> {
    await assertPayrollPaymentsRead(ctx, 'ErpDeclaration');
    const month = requireDeclarationMonth(q);
    return runInTenantReadContext(ctx, async (db) => {
        await readPayrollBookInTx(db, ctx, month.bookId, false);
        return monthViewInTx(db, ctx, month);
    });
}

/** The same, for the month a declaration is of. */
export async function readDeclarationPaymentsOf(ctx: RequestContext, declarationId: string): Promise<DeclarationPaymentsView> {
    await assertPayrollPaymentsRead(ctx, 'ErpDeclaration', declarationId);
    return runInTenantReadContext(ctx, async (db) => monthViewInTx(db, ctx, monthOf(await readDeclarationInTx(db, ctx, declarationId))));
}

export interface ProposeDeclarationPaymentsInput {
    /** Who is paid, unless `payees` names another for a liability. */
    readonly payeeId?: string;
    readonly payees?: Partial<Record<DeclaredLiability, string>>;
    /** Amounts typed by hand that look the same and are not. */
    readonly acknowledgedDuplicates?: readonly string[];
    readonly commandId: string;
}

export interface ProposedDeclarationPayments {
    /** `ACCOUNT_NOT_PAYABLE`: the payroll account of this liability takes no payment. */
    readonly results: ReadonlyArray<{ readonly liability: DeclaredLiability; readonly outcome: 'PROPOSED' | 'EXISTING' | 'ACCOUNT_NOT_PAYABLE' | Exclude<DeclarationPaymentOutcome, 'TO_PROPOSE'>; readonly obligationId: string | null }>;
    readonly payments: DeclarationPaymentsView;
}

const missingPayee = () => badRequest('Name the tax authority payee this is paid to.', { reason: 'ERP_FIELD_INVALID', field: 'payeeId' });

/** The tax authority's payees named for these amounts: in this book and still in use. Approving a batch asks that each is verified. */
async function assertTaxPayeesInTx(db: PrismaTx, ctx: RequestContext, bookId: string, ids: readonly string[]): Promise<void> {
    const wanted = [...new Set(ids)];
    const rows = await db.erpPayee.findMany({ where: { tenantId: ctx.tenantId, bookId, id: { in: wanted } }, select: { payeeKind: true, payeeStatus: true }, take: wanted.length });
    if (rows.length !== wanted.length) throw notFound('Payee not found.');
    if (rows.some((p) => p.payeeKind !== 'TAX_AUTHORITY')) {
        throw new ConflictError('That payee does not take this kind of payment.', { reason: 'ERP_PAYMENT_OBLIGATION_PAYEE', field: 'payeeId' });
    }
    const out = rows.find((p) => p.payeeStatus !== 'PENDING' && p.payeeStatus !== 'VERIFIED');
    if (out) throw new ConflictError('This payee is no longer in use.', { reason: 'ERP_PAYEE_NOT_LIVE', status: out.payeeStatus });
}

/** The first and last day of the month a day is in. */
const monthAround = (day: Date): { from: Date; to: Date } => ({
    from: new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1)), to: new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)),
});

/** Refuse all of it while somebody typed one of these amounts by hand, or the month is paid twice. */
async function assertNotTypedInTx(db: PrismaTx, ctx: RequestContext, bookId: string, due: ReadonlyArray<{ amountMinor: number; dueOn: Date }>, acknowledged: readonly string[]): Promise<void> {
    if (due.length === 0) return;
    const windows = due.map((d) => ({ ...monthAround(d.dueOn), amountMinor: d.amountMinor }));
    const payees = await db.erpPayee.findMany({ where: { tenantId: ctx.tenantId, bookId, payeeKind: 'TAX_AUTHORITY' }, select: { id: true }, take: 500 });
    const typed = await typedAmountsInTx(db, ctx, {
        bookId, obligationKinds: ['TAX', 'PAYROLL'], payeeIds: payees.map((p) => p.id), amountsMinor: due.map((d) => d.amountMinor),
        from: new Date(Math.min(...windows.map((w) => w.from.getTime()))), to: new Date(Math.max(...windows.map((w) => w.to.getTime()))),
    });
    const same = typed.filter((t) => !acknowledged.includes(t.id) && windows.some((w) => w.amountMinor === t.amountMinor && t.dueDay >= w.from && t.dueDay <= w.to));
    if (same.length > 0) {
        throw new ConflictError('An amount typed by hand looks the same as one of these. Withdraw it, or confirm that both are owed.', {
            reason: 'ERP_DECLARATION_POSSIBLE_DUPLICATE', obligationIds: same.map((s) => s.id),
        });
    }
}

/** The account each liability was posted to by the newest run the declaration was made from. */
async function accountsInTx(db: PrismaTx, ctx: RequestContext, d: DeclarationRow) {
    const run = await db.erpPayRun.findFirst({
        where: { tenantId: ctx.tenantId, bookId: d.bookId, id: { in: d.sourceRunIds } }, orderBy: [{ decidedAt: 'desc' }, { sequence: 'desc' }], select: { bookId: true, postingMapId: true },
    });
    return run === null ? null : ((await pinnedPostingMapInTx(db, ctx.tenantId, run))?.accounts ?? null);
}

/** How many people earn something else by this declaration than by the ones before it. */
async function changedPeopleInTx(db: PrismaTx, tenantId: string, month: DeclarationMonth, d: DeclarationRow): Promise<number> {
    const filed = await filedBeforeInTx(db, tenantId, { bookId: month.bookId, kind: month.declarationKind, periodLabel: month.periodLabel }, d.sequence + 1);
    const amounts = (of: typeof filed) => {
        const last = new Map<string, D6Amounts>();
        for (const f of of) {
            const wanted = new Map(f.records.filter((r) => r.recordCode !== 'DELETION').map((r) => [r.employmentId, contributionsOf(r.record)]));
            for (const r of f.records) last.set(r.employmentId, wanted.get(r.employmentId) ?? ZERO_D6);
        }
        return last;
    };
    const [before, after] = [amounts(filed.filter((f) => f.id !== d.id)), amounts(filed.filter((f) => f.id === d.id))];
    return [...after].filter(([id, now]) => { const then = before.get(id) ?? ZERO_D6; return D6_FIELDS.some((f) => now[f] !== then[f]); }).length;
}

/**
 * Propose what the newest approved declaration of a month owes and nothing
 * carries yet, one amount per liability. Asking again, or for a later
 * declaration with the same totals, proposes nothing.
 */
export async function proposeDeclarationPayments(ctx: RequestContext, declarationId: string, input: ProposeDeclarationPaymentsInput): Promise<ProposedDeclarationPayments> {
    await assertPaymentRegistrar(ctx, 'ErpDeclaration', declarationId);
    assertRegistrationActive();
    const commandId = assertErpCommandId(input.commandId);
    const { bookId } = await runInTenantReadContext(ctx, (db) => readDeclarationInTx(db, ctx, declarationId));
    const payeeOf = (liability: DeclaredLiability) => input.payees?.[liability] ?? input.payeeId;
    return runInTenantContext(ctx, async (db) => {
        await lockPayrollInTx(db, ctx.tenantId, bookId);
        await lockErpBook(db, bookId);
        await readPayrollBookInTx(db, ctx, bookId, true);
        const d = await readDeclarationInTx(db, ctx, declarationId);
        const month = monthOf(d);
        if (d.declarationStatus !== 'APPROVED') throw new ConflictError('Only an approved declaration says what is to be paid.', { reason: 'ERP_DECLARATION_NOT_APPROVED', status: d.declarationStatus });
        const newest = await newestApprovedInTx(db, ctx.tenantId, month);
        if (newest?.id !== d.id) throw new ConflictError('A later declaration of this month was approved. Propose its payments instead.', { reason: 'ERP_DECLARATION_NOT_NEWEST', declarationId: newest?.id ?? null });

        const planned = await planMonthInTx(db, ctx, month, d);
        const hashOf = (p: PlannedLiability) => erpFingerprint({ by: ctx.userId, declarationId: d.id, sourceKey: p.sourceKey, payeeId: payeeOf(p.liability) ?? null });
        const results: Array<ProposedDeclarationPayments['results'][number]> = [];
        const toPropose: PlannedLiability[] = [];
        for (const p of planned) {
            const mine = p.asked.find((a) => a.commandId === rowCommandId(commandId, p.sourceKey));
            if (mine) assertSameCommand(mine, hashOf(p));
            if (mine) results.push({ liability: p.liability, outcome: 'EXISTING', obligationId: mine.id });
            else if (p.plan.outcome === 'TO_PROPOSE') toPropose.push(p);
            else results.push({ liability: p.liability, outcome: p.plan.outcome, obligationId: p.asked[p.asked.length - 1]?.id ?? null });
        }
        const accounts = toPropose.length === 0 ? null : await accountsInTx(db, ctx, d);
        const ready: Array<{ p: PlannedLiability; dueOn: Date; accountId: string }> = [];
        for (const p of toPropose) {
            const accountId = accounts?.[p.liability].accountId;
            if (p.dueOn === null || accountId === undefined || (await liabilityRefusalInTx(db, ctx, bookId, accountId, 'EUR')) !== null) {
                results.push({ liability: p.liability, outcome: 'ACCOUNT_NOT_PAYABLE', obligationId: null });
            } else ready.push({ p, dueOn: p.dueOn, accountId });
        }
        const named = ready.map(({ p }) => { const id = payeeOf(p.liability); if (!id) throw missingPayee(); return id; });
        await assertTaxPayeesInTx(db, ctx, bookId, named);
        await assertNotTypedInTx(db, ctx, bookId, ready.map(({ p, dueOn }) => ({ amountMinor: p.plan.differenceMinor, dueOn })), input.acknowledgedDuplicates ?? []);
        const told = { ...d, recordCount: ready.some(({ p }) => p.asked.length > 0) ? await changedPeopleInTx(db, ctx.tenantId, month, d) : d.recordCount };
        if (ready.length > 0) await assertErpEffectsOpenInTx(db, ctx, { bookId, domain: 'PAYROLL', act: 'ISSUE' });
        for (const [i, { p, dueOn, accountId }] of ready.entries()) {
            const made = await proposeSourcedObligationInTx(db, ctx, {
                bookId, obligationKind: tellsOnePersonsPay(told, p.asked.length > 0) ? 'PAYROLL' : 'TAX', source: DECLARATION_PAYMENT_SOURCE, sourceKey: p.sourceKey, sourceRevision: p.plan.nextRevision,
                label: `${LABELS[p.liability]} for ${month.periodLabel}`, payeeId: named[i], ledgerAccountId: accountId, amountMinor: p.plan.differenceMinor, dueDay: dueOn, napPaymentCode: napCodeForSource(p.liability),
                commandId: rowCommandId(commandId, p.sourceKey), commandHash: hashOf(p),
            });
            results.push({ liability: p.liability, outcome: 'PROPOSED', obligationId: made.id });
        }
        results.sort((a, b) => DECLARED_LIABILITIES.indexOf(a.liability) - DECLARED_LIABILITIES.indexOf(b.liability));
        return { results, payments: await monthViewInTx(db, ctx, month) };
    }, { timeout: ERP_PAYMENT_TX_TIMEOUT_MS });
}
