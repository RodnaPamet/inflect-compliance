/**
 * What a person can name when they settle something a restore lost (Inflect
 * Business P27): for a filing, a declaration or a register record, the records
 * that show it left again; for a payment, the bills and amounts entered since
 * the restore point, and the one it paid.
 *
 * `madeAgainInTx` is the one rule for both the list and the settlement, so
 * nothing is offered that the settlement then refuses as another record.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { minorAsText } from '@/lib/erp/ledger';
import type { ErpLostEffectKind } from '@/lib/erp/restore-hold';
import { assertErpPerson, isErpRecordId, mayReadPayrollPayments } from '../policy';
import { openErpHoldInTx } from '../restore-hold';
import { mayReadLostEffect } from './effect-access';
import type { ErpLostEffectRow } from './lost-effects';

/** The most records offered at once; one more says the list is not whole. */
export const SETTLE_CHOICES_MAX = 200;

export interface ErpSettleChoice {
    readonly id: string;
    /** A document number, a portal's number, or what an amount is for. */
    readonly label: string;
    readonly party: string | null;
    readonly amount: string | null;
    readonly currency: string | null;
    readonly day: string;
}

export interface ErpSettleChoices {
    readonly items: ErpSettleChoice[];
    readonly truncated: boolean;
    /** Amounts left out because they tell somebody's pay. */
    readonly withheld: number;
}

type LostLine = Pick<ErpLostEffectRow, 'effectKind' | 'bookId' | 'effectReference' | 'sourceReference'>;
const attemptLabel = (a: { attemptNo: number; incomingNumber: string | null }) => [a.incomingNumber, `№ ${a.attemptNo}`].filter(Boolean).join(' · ');

/**
 * The records here that are the lost effect again: its kind, its source, and
 * past the step where it leaves. Another record than the lost one counts only
 * when it left after the restore point: an older one is another filing about
 * the same thing, and accepting it would let the lost one be filed again.
 */
export async function madeAgainInTx(db: PrismaTx, ctx: RequestContext, e: LostLine, restoredFromAt: Date, only?: string): Promise<ErpSettleChoice[]> {
    const base = { tenantId: ctx.tenantId, ...(only === undefined ? {} : { id: only }) };
    const page = { orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }], take: SETTLE_CHOICES_MAX + 1 };
    const source = e.sourceReference ?? '';
    const found: { id: string; label: string; leftAt: Date | null }[] = [];
    switch (e.effectKind as ErpLostEffectKind) {
        case 'FILING': {
            const attempts = await db.erpFilingAttempt.findMany({
                where: { ...base, bookId: e.bookId, filingId: source, attemptStatus: { notIn: ['READY', 'NOT_SENT'] } },
                select: { id: true, attemptNo: true, incomingNumber: true, dispatchedAt: true, createdAt: true }, ...page,
            });
            found.push(...attempts.map((a) => ({ id: a.id, label: attemptLabel(a), leftAt: a.dispatchedAt ?? a.createdAt })));
            const filing = await db.erpFilingObligation.findFirst({
                where: { tenantId: ctx.tenantId, id: source, bookId: e.bookId }, select: { id: true, service: true, periodLabel: true, status: true, handedOffAt: true },
            });
            if (!filing) break;
            const label = `${filing.service} ${filing.periodLabel}`;
            if ((only === undefined || only === filing.id) && (filing.status === 'HANDED_OFF' || filing.status === 'FILED')) found.push({ id: filing.id, label, leftAt: filing.handedOffAt });
            const packages = await db.erpTaxPackage.findMany({
                where: { ...base, bookId: e.bookId, taxService: filing.service, periodCode: filing.periodLabel, packageStatus: { in: ['RECEIVED', 'ACCEPTED', 'REJECTED'] } },
                select: { id: true, revision: true, incomingNumber: true, receivedAt: true, approvedAt: true }, ...page,
            });
            found.push(...packages.map((p) => ({ id: p.id, label: [label, `№ ${p.revision}`, p.incomingNumber].filter(Boolean).join(' · '), leftAt: p.receivedAt ?? p.approvedAt })));
            break;
        }
        case 'DECLARATION': {
            const attempts = await db.erpDeclarationAttempt.findMany({
                where: { ...base, bookId: e.bookId, OR: [{ declarationId: source }, { certificateId: source }], attemptStatus: { notIn: ['READY', 'NOT_SENT'] } },
                select: { id: true, attemptNo: true, incomingNumber: true, dispatchedAt: true, createdAt: true }, ...page,
            });
            found.push(...attempts.map((a) => ({ id: a.id, label: attemptLabel(a), leftAt: a.dispatchedAt ?? a.createdAt })));
            break;
        }
        case 'REGISTER_RECORD': {
            const records = await db.erpEmploymentSubmission.findMany({
                where: { ...base, eventId: source, employment: { bookId: e.bookId }, handedOffAt: { not: null }, status: { not: 'CANCELLED' } },
                select: { id: true, attempt: true, portalReference: true, handedOffAt: true }, ...page,
            });
            found.push(...records.map((r) => ({ id: r.id, label: attemptLabel({ attemptNo: r.attempt, incomingNumber: r.portalReference }), leftAt: r.handedOffAt })));
            break;
        }
        // Recorded again only by its recovery, or never.
        case 'SALES_DOCUMENT':
        case 'PAYMENT_BATCH': break;
    }
    return found
        .filter((r) => r.id === e.effectReference || (r.leftAt !== null && r.leftAt.getTime() > restoredFromAt.getTime()))
        .map((r) => ({ id: r.id, label: r.label, party: null, amount: null, currency: null, day: dateAsDay(r.leftAt ?? restoredFromAt) }));
}

/** What a lost payment can have paid: its own item, and what was entered since the restore point. */
async function paidItemsInTx(db: PrismaTx, ctx: RequestContext, e: LostLine, restoredFromAt: Date): Promise<{ items: ErpSettleChoice[]; withheld: number }> {
    const { tenantId } = ctx;
    const known = await db.erpBook.count({ where: { id: e.bookId, tenantId } });
    // A book made after the restore point is made again under another id, and its items with it.
    const where = { tenantId, ...(known > 0 ? { bookId: e.bookId } : {}), OR: [...(e.sourceReference ? [{ id: e.sourceReference }] : []), { createdAt: { gte: restoredFromAt } }] };
    const page = { orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }], take: SETTLE_CHOICES_MAX + 1 };
    const [owed, amounts] = await Promise.all([
        db.erpOpenItem.findMany({ where: { ...where, supplierId: { not: null }, signedMinor: { lt: 0 } }, select: { id: true, supplierId: true, documentRef: true, signedMinor: true, currency: true, entryDate: true }, ...page }),
        db.erpPaymentObligation.findMany({ where, select: { id: true, obligationKind: true, obligationLabel: true, payeeId: true, amountMinor: true, currency: true, dueDay: true }, ...page }),
    ]);
    const shown = amounts.filter((o) => o.obligationKind !== 'PAYROLL' || mayReadPayrollPayments(ctx));
    const supplierIds = [...new Set(owed.flatMap((i) => (i.supplierId ? [i.supplierId] : [])))];
    const payeeIds = [...new Set(shown.map((o) => o.payeeId))];
    const [suppliers, payees] = await Promise.all([
        supplierIds.length === 0 ? [] : db.erpSupplier.findMany({ where: { tenantId, id: { in: supplierIds } }, select: { id: true, legalName: true }, take: supplierIds.length }),
        payeeIds.length === 0 ? [] : db.erpPayee.findMany({ where: { tenantId, id: { in: payeeIds } }, select: { id: true, payeeLegalName: true }, take: payeeIds.length }),
    ]);
    const nameOf = new Map([...suppliers.map((s) => [s.id, s.legalName] as const), ...payees.map((p) => [p.id, p.payeeLegalName] as const)]);
    return {
        items: [
            ...owed.map((i) => ({
                id: i.id, label: i.documentRef ?? '', party: nameOf.get(i.supplierId ?? '') ?? null, amount: minorAsText(-i.signedMinor), currency: i.currency, day: dateAsDay(i.entryDate),
            })),
            ...shown.map((o) => ({
                id: o.id, label: o.obligationLabel, party: nameOf.get(o.payeeId) ?? null, amount: minorAsText(o.amountMinor), currency: o.currency, day: dateAsDay(o.dueDay),
            })),
        ],
        withheld: amounts.length - shown.length,
    };
}

/** The records one line can be settled with, for whoever may settle it. */
export async function listErpSettleChoices(ctx: RequestContext, lostEffectId: string): Promise<ErpSettleChoices> {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpLostEffect', lostEffectId);
    if (!isErpRecordId(lostEffectId)) throw notFound('Lost effect not found.');
    return runInTenantContext(ctx, async (db) => {
        const e = await db.erpLostEffect.findFirst({ where: { id: lostEffectId, tenantId: ctx.tenantId } });
        if (!e || !mayReadLostEffect(ctx, e.effectKind)) throw notFound('Lost effect not found.');
        const { restoredFromAt } = await openErpHoldInTx(db, ctx.tenantId);
        const { items, withheld } = e.effectKind === 'PAYMENT_BATCH' ? await paidItemsInTx(db, ctx, e, restoredFromAt) : { items: await madeAgainInTx(db, ctx, e, restoredFromAt), withheld: 0 };
        return { items: items.slice(0, SETTLE_CHOICES_MAX), truncated: items.length > SETTLE_CHOICES_MAX, withheld };
    });
}
