/**
 * The one reader of every outcome nobody confirmed (Inflect Business P27):
 * payments, filings, declarations, register records, papers for НОИ, invoices
 * the former system may have issued, and effects a restore lost.
 *
 * It decides nothing and writes nothing. A state that died with its process is
 * read by the same helpers its own screen uses, so nobody sees two answers.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_EFFECT_ANSWER_DAYS, byUrgency, lostEffectAccess, visibleEffects, type UnsettledAccess, type UnsettledEffect, type UnsettledEffectKind } from '@/lib/erp/cutover/unsettled';
import { ATTEMPT_ANSWER_GRACE_MS, effectiveAttemptStatus } from '@/lib/erp/filing/attempt-rules';
import { ERP_PACKET_SERVICES } from '@/lib/erp/filing/contract';
import { ERP_DISPATCH_GRACE_MS } from '@/lib/erp/payments';
import { holdsMedicalView } from '../hr/policy';
import { assertErp, isErpRecordId, mayReadPayrollPayments } from '../policy';
import { dayOfBook } from './authority';

/** The most rows read from one register; one more says the list is not whole. */
export const UNSETTLED_SOURCE_MAX = 500;

export interface UnsettledErpEffects {
    readonly effects: UnsettledEffect[];
    readonly truncated: boolean;
}

const DAY_MS = 86_400_000;
const take = UNSETTLED_SOURCE_MAX + 1;
const batchFacts = { select: { id: true, batchKind: true, executionDay: true, releasedAt: true, releasedByUserId: true } } as const;
const paymentAccess = (batchKind: string): UnsettledAccess => (batchKind === 'PAYROLL' ? 'PAYROLL' : 'TREASURY');

/** An attempt with no receipt: uncertain, or handed off longer ago than the grace. */
const unansweredAttempt = (now: Date) => ({
    OR: [{ attemptStatus: 'UNKNOWN' }, { attemptStatus: 'DISPATCHING', dispatchedAt: { lt: new Date(now.getTime() - ATTEMPT_ANSWER_GRACE_MS) } }],
});

/**
 * Filings handed off through the register itself. A VAT or VIES period is
 * answered on its package; one approved after the handoff was never handed off.
 */
async function unansweredHandoffs(db: PrismaTx, where: { tenantId: string; bookId?: string }, before: Date) {
    const rows = await db.erpFilingObligation.findMany({
        where: { ...where, status: 'HANDED_OFF', service: { notIn: [...ERP_PACKET_SERVICES] }, handedOffAt: { lt: before } },
        select: { id: true, bookId: true, service: true, periodLabel: true, deadline: true, handedOffAt: true, handedOffByUserId: true },
        orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
        take,
    });
    if (rows.length === 0) return { rows, read: 0 };
    const packages = await db.erpTaxPackage.findMany({
        where: {
            tenantId: where.tenantId, bookId: { in: [...new Set(rows.map((r) => r.bookId))] }, periodCode: { in: [...new Set(rows.map((r) => r.periodLabel))] },
            packageStatus: { in: ['APPROVED', 'RECEIVED', 'ACCEPTED', 'REJECTED'] },
        },
        select: { bookId: true, taxService: true, periodCode: true, packageStatus: true, approvedAt: true },
        orderBy: { id: 'asc' },
        take: UNSETTLED_SOURCE_MAX * 10,
    });
    const waits = (f: (typeof rows)[number]) => {
        const mine = packages.filter((p) => p.bookId === f.bookId && p.taxService === f.service && p.periodCode === f.periodLabel);
        const sent = mine.some((p) => p.packageStatus === 'APPROVED' && p.approvedAt !== null && f.handedOffAt !== null && p.approvedAt <= f.handedOffAt);
        return sent || !mine.some((p) => p.packageStatus !== 'APPROVED');
    };
    return { rows: rows.filter(waits), read: rows.length };
}

export async function readUnsettledErpEffectsInTx(
    db: PrismaTx,
    tenantId: string,
    { bookId, now }: { bookId?: string; now: Date },
): Promise<UnsettledErpEffects> {
    const where = { tenantId, ...(bookId ? { bookId } : {}) };
    const books = await db.erpBook.findMany({ where: { tenantId, ...(bookId ? { id: bookId } : {}) }, select: { id: true, timeZone: true }, orderBy: { id: 'asc' }, take });
    const today = new Map(books.map((b) => [b.id, dayOfBook(b.timeZone, now)]));
    const todayOf = (id: string) => today.get(id) ?? dateAsDay(now);
    const handedOffBefore = new Date(now.getTime() - ATTEMPT_ANSWER_GRACE_MS);
    let truncated = books.length > UNSETTLED_SOURCE_MAX;
    const effects: UnsettledEffect[] = [];
    const add = (kind: UnsettledEffectKind, e: { id: string; bookId: string; state: string; since: Date; dueOn: Date | null; ownerUserId: string | null; subjectId?: string; access: UnsettledAccess }) => {
        const dueOn = e.dueOn ? dateAsDay(e.dueOn) : null;
        effects.push({
            kind, id: e.id, bookId: e.bookId, state: e.state, since: e.since.toISOString(), dueOn, overdue: dueOn !== null && dueOn < todayOf(e.bookId),
            ownerUserId: e.ownerUserId, subjectId: e.subjectId ?? e.id, access: e.access,
        });
    };
    const answerBy = (kind: keyof typeof ERP_EFFECT_ANSWER_DAYS, since: Date) => new Date(since.getTime() + ERP_EFFECT_ANSWER_DAYS[kind] * DAY_MS);
    /** At most the cap from each register, and a mark when there was more. */
    const within = <T>(rows: T[], read = rows.length): T[] => {
        truncated ||= read > UNSETTLED_SOURCE_MAX;
        return rows.slice(0, UNSETTLED_SOURCE_MAX);
    };

    // A batch stays listed only while one of its payments has no answer: a person may have settled each by hand.
    const dispatches = await db.erpPaymentDispatch.findMany({
        where: {
            tenantId,
            OR: [{ dispatchState: 'UNKNOWN' }, { dispatchState: 'SENDING', createdAt: { lt: new Date(now.getTime() - ERP_DISPATCH_GRACE_MS) } }],
            batch: { ...(bookId ? { bookId } : {}), instructions: { some: { lineState: { in: ['DISPATCHED', 'UNKNOWN'] } } } },
        },
        select: { id: true, sentByUserId: true, createdAt: true, batch: { select: { ...batchFacts.select, bookId: true } } },
        orderBy: { id: 'asc' },
        take,
    });
    for (const d of within(dispatches)) {
        add('PAYMENT_DISPATCH', {
            id: d.id, bookId: d.batch.bookId, state: 'UNKNOWN', since: d.createdAt, dueOn: d.batch.executionDay, ownerUserId: d.sentByUserId,
            subjectId: d.batch.id, access: paymentAccess(d.batch.batchKind),
        });
    }

    // A payment in a file the bank took is only late once the day to pay it has passed.
    const lines = await db.erpPaymentInstruction.findMany({
        where: { ...where, OR: [{ lineState: 'UNKNOWN' }, { lineState: 'DISPATCHED', batch: { executionDay: { lt: now } } }] },
        select: { id: true, bookId: true, lineState: true, lastNoticeAt: true, holdOwnerUserId: true, createdAt: true, batch: batchFacts },
        orderBy: { id: 'asc' },
        take,
    });
    for (const l of within(lines)) {
        if (l.lineState === 'DISPATCHED' && dateAsDay(l.batch.executionDay) >= todayOf(l.bookId)) continue;
        add('PAYMENT_LINE', {
            id: l.id, bookId: l.bookId, state: l.lineState, since: l.lastNoticeAt ?? l.batch.releasedAt ?? l.createdAt, dueOn: l.batch.executionDay,
            ownerUserId: l.holdOwnerUserId ?? l.batch.releasedByUserId, subjectId: l.batch.id, access: paymentAccess(l.batch.batchKind),
        });
    }

    const attempts = within(await db.erpFilingAttempt.findMany({
        where: { ...where, ...unansweredAttempt(now) },
        select: { id: true, bookId: true, filingId: true, attemptStatus: true, ownerUserId: true, dispatchedAt: true, createdAt: true },
        orderBy: { id: 'asc' },
        take,
    }));
    const deadlines = attempts.length === 0 ? [] : await db.erpFilingObligation.findMany({
        where: { tenantId, id: { in: attempts.map((a) => a.filingId) } }, select: { id: true, deadline: true }, take: UNSETTLED_SOURCE_MAX,
    });
    const deadlineOf = new Map(deadlines.map((d) => [d.id, d.deadline]));
    for (const a of attempts) {
        add('FILING_ATTEMPT', {
            id: a.id, bookId: a.bookId, state: effectiveAttemptStatus(a, now), since: a.dispatchedAt ?? a.createdAt, dueOn: deadlineOf.get(a.filingId) ?? null,
            ownerUserId: a.ownerUserId, subjectId: a.filingId, access: 'BOOKS',
        });
    }

    const handoffs = await unansweredHandoffs(db, where, handedOffBefore);
    for (const f of within(handoffs.rows, handoffs.read)) {
        add('FILING_HANDOFF', {
            id: f.id, bookId: f.bookId, state: 'HANDED_OFF', since: f.handedOffAt ?? now, dueOn: f.deadline, ownerUserId: f.handedOffByUserId, access: 'BOOKS',
        });
    }

    const declared = await db.erpDeclarationAttempt.findMany({
        where: { ...where, ...unansweredAttempt(now) },
        select: {
            id: true, bookId: true, declarationId: true, certificateId: true, attemptStatus: true, ownerUserId: true, dispatchedAt: true, createdAt: true,
            declaration: { select: { dueOn: true } }, certificate: { select: { dueOn: true } },
        },
        orderBy: { id: 'asc' },
        take,
    });
    for (const a of within(declared)) {
        const paper = a.declarationId === null;
        add(paper ? 'NOI_PAPER' : 'DECLARATION_ATTEMPT', {
            id: a.id, bookId: a.bookId, state: effectiveAttemptStatus(a, now), since: a.dispatchedAt ?? a.createdAt, dueOn: (a.declaration ?? a.certificate)?.dueOn ?? null,
            ownerUserId: a.ownerUserId, subjectId: a.declarationId ?? a.certificateId ?? a.id, access: paper ? 'MEDICAL' : 'PAYROLL',
        });
    }

    // READY is a record a person already filed at the portal and reported nothing about since.
    const records = await db.erpEmploymentSubmission.findMany({
        where: {
            tenantId, ...(bookId ? { employment: { bookId } } : {}),
            OR: [{ status: 'UNKNOWN' }, { status: { in: ['READY', 'DISPATCHING'] }, handedOffAt: { lt: handedOffBefore } }],
        },
        select: { id: true, eventId: true, status: true, submitBy: true, handedOffAt: true, handedOffByUserId: true, updatedAt: true, employment: { select: { bookId: true } } },
        orderBy: { id: 'asc' },
        take,
    });
    for (const r of within(records)) {
        add('REGISTER_RECORD', {
            id: r.id, bookId: r.employment.bookId, state: r.status, since: r.handedOffAt ?? r.updatedAt, dueOn: r.submitBy, ownerUserId: r.handedOffByUserId,
            subjectId: r.eventId, access: 'PAYROLL',
        });
    }

    const invoices = await db.erpRoutedSource.findMany({
        where: { ...where, status: 'HELD_FOR_REVIEW', holdCode: 'EXTERNAL_RESULT_UNRESOLVED' },
        select: { id: true, bookId: true, boundByUserId: true, updatedAt: true },
        orderBy: { id: 'asc' },
        take,
    });
    for (const s of within(invoices)) {
        add('EXTERNAL_INVOICE', { id: s.id, bookId: s.bookId, state: 'UNKNOWN', since: s.updatedAt, dueOn: answerBy('EXTERNAL_INVOICE', s.updatedAt), ownerUserId: s.boundByUserId, access: 'BOOKS' });
    }

    const lost = await db.erpLostEffect.findMany({
        where: { ...where, effectState: 'OPEN' },
        select: { id: true, bookId: true, effectKind: true, createdAt: true },
        orderBy: { id: 'asc' },
        take,
    });
    for (const l of within(lost)) {
        add('LOST_EFFECT', { id: l.id, bookId: l.bookId, state: 'OPEN', since: l.createdAt, dueOn: answerBy('LOST_EFFECT', l.createdAt), ownerUserId: null, access: lostEffectAccess(l.effectKind) });
    }

    return { effects: effects.sort(byUrgency), truncated };
}

/** The effects this person may be told of, and one count of the others. */
export async function listUnsettledErpEffects(ctx: RequestContext, query: { bookId?: string } = {}, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpUnsettledEffects');
    return runInTenantReadContext(ctx, async (db) => {
        if (query.bookId !== undefined) {
            const book = isErpRecordId(query.bookId) ? await db.erpBook.findFirst({ where: { id: query.bookId, tenantId: ctx.tenantId }, select: { id: true } }) : null;
            if (!book) throw notFound('Book not found.');
        }
        const read = await readUnsettledErpEffectsInTx(db, ctx.tenantId, { ...query, now });
        const payroll = mayReadPayrollPayments(ctx);
        return {
            ...visibleEffects(read.effects, {
                TREASURY: ctx.appPermissions?.erp?.treasury_view === true,
                PAYROLL: payroll,
                MEDICAL: payroll && holdsMedicalView(ctx),
            }),
            truncated: read.truncated,
        };
    });
}
