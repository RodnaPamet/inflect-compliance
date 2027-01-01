/**
 * WHAT APPROVED TAX RETURNS LEAVE TO PAY (Inflect Business P31).
 *
 * A read and nothing else. It says which approved VAT and corporate tax
 * returns leave tax that no amount to pay carries yet, with the figures a
 * person starts from. That person checks them and proposes the amount
 * (`createErpPaymentObligation`), and somebody else approves it. Nothing here
 * marks a return filed or a tax paid.
 *
 * What stands already, live or paid, is taken off, as payroll's declarations
 * do it, so a corrected return leaves only what it added.
 *
 * @module usecases/erp/nap-payment-offers
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { readCitContent } from '@/lib/erp/cit/cit-ui';
import { planDeclarationPayment, type AskedAmount } from '@/lib/erp/declarations/payments';
import { dutyOccurrence } from '@/lib/erp/duties/catalogue';
import { minorAsText } from '@/lib/erp/ledger';
import {
    citDueOf, NAP_PAYMENT_CURRENCY, napCodeForReturn, returnPaymentKey, vatDueOf, type NapPaymentCode, type PayableReturnKind, type ReturnDue,
} from '@/lib/erp/nap-payments';
import { ERP_LINE_RESERVING } from '@/lib/erp/payments';
import { readBankBook } from './bank-accounts';
import { inPaymentsInTx, isLiveObligation, MANUAL_PAYMENT_SOURCE } from './payment-obligations';
import { assertErpTreasury } from './policy';
import { sofiaDay } from './tax-support';

/** How far back a return is offered: two years of months, and three tax years. */
export const PAYABLE_RETURN_MONTHS = 24;
export const PAYABLE_RETURN_YEARS = 3;
/** Revisions read at once, newest period first. A cut is said, never hidden. */
const REVISIONS_MAX = 200;
const ASKED_MAX = 1_000;

/** A return somebody approved and НАП has not turned down. */
const STANDING_PACKAGES = ['APPROVED', 'RECEIVED', 'ACCEPTED'];

export interface ErpPayableReturn {
    readonly kind: PayableReturnKind;
    readonly period: string;
    /** `TO_PREPARE`, or `STANDS_LOWER`: an amount stands for less than the return now says, and has to be taken back first. */
    readonly outcome: 'TO_PREPARE' | 'STANDS_LOWER';
    readonly napPaymentCode: NapPaymentCode;
    readonly currency: 'EUR';
    /** Decimal text. What the return says, what stands or is paid of it, and what is left. */
    readonly whole: string;
    readonly carried: string;
    readonly amount: string;
    readonly dueDay: string;
    readonly sourceKey: string;
    readonly sourceRevision: number;
    /** The line of the filing register, where there is one. An instalment names none: the register has the year's return. */
    readonly filingId: string | null;
    /** The amount that stands, when there is one. */
    readonly obligationId: string | null;
}

export interface ErpPayableReturns {
    readonly bookId: string;
    readonly items: readonly ErpPayableReturn[];
    /** Older returns were left out because there are more than one read takes. */
    readonly truncated: boolean;
}

function monthsBack(today: string, months: number): string {
    const index = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 - months;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** The newest standing revision of each period. The rows come newest revision first. */
function newestPerPeriod<T>(rows: readonly T[], periodOf: (row: T) => string): T[] {
    const seen = new Map<string, T>();
    for (const row of rows) if (!seen.has(periodOf(row))) seen.set(periodOf(row), row);
    return [...seen.values()];
}

async function duesInTx(db: PrismaTx, ctx: RequestContext, bookId: string, today: string): Promise<{ dues: ReturnDue[]; truncated: boolean }> {
    const packages = await db.erpTaxPackage.findMany({
        where: {
            tenantId: ctx.tenantId, bookId, taxService: 'VAT_RETURN', currency: NAP_PAYMENT_CURRENCY, packageStatus: { in: STANDING_PACKAGES },
            periodCode: { gte: monthsBack(today, PAYABLE_RETURN_MONTHS) },
        },
        orderBy: [{ periodCode: 'desc' }, { revision: 'desc' }, { id: 'desc' }], take: REVISIONS_MAX + 1, select: { periodCode: true, boxesJson: true },
    });
    const packets = await db.erpFilingPacket.findMany({
        where: {
            tenantId: ctx.tenantId, bookId, filingService: 'CIT_ANNUAL_RETURN', packetStatus: 'APPROVED', OR: [{ settledOutcome: null }, { settledOutcome: 'ACCEPTED' }],
            periodLabel: { gte: String(Number(today.slice(0, 4)) - PAYABLE_RETURN_YEARS) },
        },
        orderBy: [{ periodLabel: 'desc' }, { revision: 'desc' }, { id: 'desc' }], take: REVISIONS_MAX + 1, select: { periodLabel: true, contentJson: true },
    });
    const vat = newestPerPeriod(packages.slice(0, REVISIONS_MAX), (p) => p.periodCode).flatMap((p): ReturnDue[] => {
        const amountMinor = vatDueOf(p.boxesJson);
        const day = dutyOccurrence('VAT_PAYMENT', p.periodCode);
        return amountMinor === null || day === null ? [] : [{ kind: 'VAT_RETURN', period: p.periodCode, amountMinor, dueDay: day.dueDay }];
    });
    const cit = newestPerPeriod(packets.slice(0, REVISIONS_MAX), (p) => p.periodLabel).flatMap((p) => {
        const content = readCitContent(p.contentJson);
        const day = dutyOccurrence('PROFIT_TAX_PAYMENT', p.periodLabel);
        return content === null || content.currency !== NAP_PAYMENT_CURRENCY || day === null ? [] : citDueOf(p.periodLabel, content.computation, day.dueDay);
    });
    return { dues: [...vat, ...cit], truncated: packages.length > REVISIONS_MAX || packets.length > REVISIONS_MAX };
}

interface Asked extends AskedAmount {
    readonly sourceKey: string;
    readonly filingId: string | null;
}

/** Every tax amount asked for under these keys, or typed by hand for the same filings. */
async function askedInTx(db: PrismaTx, ctx: RequestContext, bookId: string, keys: readonly string[], filingIds: readonly string[]): Promise<{ asked: Asked[]; truncated: boolean }> {
    const rows = await db.erpPaymentObligation.findMany({
        where: { tenantId: ctx.tenantId, bookId, obligationKind: 'TAX', obligationSource: MANUAL_PAYMENT_SOURCE, currency: NAP_PAYMENT_CURRENCY, OR: [{ sourceKey: { in: [...keys] } }, { filingId: { in: [...filingIds] } }] },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: ASKED_MAX + 1,
        select: { id: true, version: true, sourceKey: true, sourceRevision: true, obligationStatus: true, amountMinor: true, filingId: true },
    });
    const read = rows.slice(0, ASKED_MAX);
    const ids = read.map((r) => r.id);
    const held = ids.length === 0 ? new Map<string, number>() : await inPaymentsInTx(db, ctx, ids, ERP_LINE_RESERVING);
    const settled = ids.length === 0 ? new Map<string, number>() : await inPaymentsInTx(db, ctx, ids, ['SETTLED']);
    return {
        truncated: rows.length > ASKED_MAX,
        asked: read.map((r) => ({
            id: r.id, version: r.version, revision: r.sourceRevision, status: r.obligationStatus, amountMinor: r.amountMinor, heldMinor: held.get(r.id) ?? 0, settledMinor: settled.get(r.id) ?? 0,
            sourceKey: r.sourceKey, filingId: r.filingId,
        })),
    };
}

/** The approved returns of a book that leave something nobody has asked to pay, the nearest day first. */
export async function listErpPayableReturns(ctx: RequestContext, bookId: string, now: Date = new Date()): Promise<ErpPayableReturns> {
    await assertErpTreasury(ctx, 'view', 'ErpPaymentObligation');
    return runInTenantContext(ctx, async (db) => {
        const book = await readBankBook(db, ctx, bookId);
        const { dues, truncated } = await duesInTx(db, ctx, book.id, sofiaDay(now));
        if (dues.length === 0) return { bookId: book.id, items: [], truncated };
        const filings = await db.erpFilingObligation.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, service: { in: ['VAT_RETURN', 'CIT_ANNUAL_RETURN'] }, periodLabel: { in: dues.map((d) => d.period) } },
            select: { id: true, service: true, periodLabel: true }, take: dues.length * 2,
        });
        const read = await askedInTx(db, ctx, book.id, dues.map((d) => returnPaymentKey(d.kind, d.period)), filings.map((f) => f.id));
        // With some of the amounts unread, an amount that stands could be offered a second time.
        if (read.truncated) return { bookId: book.id, items: [], truncated: true };
        const items = dues.flatMap((due): ErpPayableReturn[] => {
            const sourceKey = returnPaymentKey(due.kind, due.period);
            const filingId = due.kind === 'CIT_ADVANCE' ? null : (filings.find((f) => f.service === due.kind && f.periodLabel === due.period)?.id ?? null);
            const own = read.asked.filter((a) => a.sourceKey === sourceKey || (filingId !== null && a.filingId === filingId));
            const plan = planDeclarationPayment(due.amountMinor, own);
            if (plan.outcome !== 'TO_PROPOSE') return [];
            const standing = own.find((a) => isLiveObligation(a.status)) ?? null;
            return [{
                kind: due.kind, period: due.period, outcome: standing ? 'STANDS_LOWER' : 'TO_PREPARE', napPaymentCode: napCodeForReturn(due.kind), currency: NAP_PAYMENT_CURRENCY,
                whole: minorAsText(plan.wholeMinor), carried: minorAsText(plan.carriedMinor), amount: minorAsText(plan.differenceMinor), dueDay: due.dueDay,
                sourceKey, sourceRevision: own.filter((a) => a.sourceKey === sourceKey).reduce((n, a) => Math.max(n, a.revision), 0) + 1, filingId, obligationId: standing?.id ?? null,
            }];
        });
        return { bookId: book.id, items: items.sort((a, b) => a.dueDay.localeCompare(b.dueDay) || a.sourceKey.localeCompare(b.sourceKey)), truncated };
    });
}
