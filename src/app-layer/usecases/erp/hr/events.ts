/**
 * Hire, amendment and termination events, and their statutory clocks
 * (Inflect Business P22.2).
 *
 * An event's kind, dates and deadline are fixed when it is recorded. A
 * mistake is withdrawn while no record about it is with the register, and
 * recorded again. A first record that missed its window waits for the labour
 * inspectorate's reference before a hire's record is prepared.
 *
 * A termination ends the employment here and nothing else: the HR
 * directory's Employee is not written, and no account is disabled.
 */
import type { ErpTerminationGround, Prisma } from '@prisma/client';
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { looksLikeSecret } from '@/lib/erp/nap-authority';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { addCalendarDays } from '@/lib/working-days';
import { registerClockStartsOn, registerDeadline, type EmploymentEventKind } from '@/lib/erp/hr/deadlines';
import type { EmploymentEventView, HrPage } from '@/lib/erp/hr/wire';
import { moduleTasksChanged } from '../../task-module';
import { erpPageSize, erpStaleVersion, isErpRecordId } from '../policy';
import { eventCancelRefusal, needsEscalation, readEventViewsInTx, takesPrescription } from './event-views';
import { assertNotOwnRecord } from './own';
import { assertErpHr, openEmploymentWhere } from './policy';
import { actorId, asHrRefusal, lockEmploymentInTx, lockTimeMonthsInTx, pageGone, requireDay, todayIn } from './records';
import { undoneAmendmentsInTx } from './register-terms';
import { openStepsInTx, settleStepsInTx } from './steps';

export interface EmploymentEventInput {
    readonly employment: { readonly id: string; readonly employmentNumber: string };
    readonly eventKind: EmploymentEventKind;
    /** Null for a termination, and only for one. */
    readonly contractVersionId: string | null;
    /** The day it was agreed or notified, `YYYY-MM-DD`. */
    readonly occurredOn: string;
    readonly effectiveOn: string;
    readonly terminationGround: ErpTerminationGround | null;
}

/**
 * Record an event with its deadline and open its steps, in the caller's
 * transaction. The caller has authorised the act and holds
 * `lockEmploymentInTx`; after the commit it calls `moduleTasksChanged`.
 */
export async function recordEmploymentEventInTx(db: PrismaTx, ctx: RequestContext, input: EmploymentEventInput): Promise<{ id: string }> {
    const { employment, eventKind } = input;
    const submitBy = registerDeadline(eventKind, registerClockStartsOn(eventKind, input));
    const e = await db.erpEmployment.findFirst({ where: { id: employment.id, tenantId: ctx.tenantId }, select: { timeZone: true, restrictedAt: true } });
    if (!e) throw notFound('Employment not found.', { reason: 'ERP_HR_NOT_FOUND' });
    const event = await asHrRefusal(() =>
        db.erpEmploymentEvent.create({
            data: {
                tenantId: ctx.tenantId,
                employmentId: employment.id,
                eventKind,
                contractVersionId: input.contractVersionId,
                occurredOn: dayAsDate(input.occurredOn),
                effectiveOn: dayAsDate(input.effectiveOn),
                submitBy: dayAsDate(submitBy),
                terminationGround: input.terminationGround,
                createdByUserId: actorId(ctx),
            },
            select: { id: true },
        }),
    );
    await openStepsInTx(db, ctx, { id: event.id, eventKind, submitBy, effectiveOn: input.effectiveOn }, { ...employment, ...e });
    await logEvent(db, ctx, {
        action: 'ERP_EMPLOYMENT_EVENT_RECORDED',
        entityType: 'ErpEmploymentEvent',
        entityId: event.id,
        detailsJson: {
            category: 'custom', event: 'erp_employment_event_recorded', employmentId: employment.id, employmentNumber: employment.employmentNumber,
            eventKind, occurredOn: input.occurredOn, effectiveOn: input.effectiveOn, submitBy,
        },
    });
    return event;
}

const eventFacts = {
    id: true, employmentId: true, eventKind: true, status: true, submitBy: true, correctBy: true, contractVersionId: true,
    escalationReference: true, prescriptionNumber: true, prescriptionOn: true, occurredOn: true, version: true,
    employment: { select: { id: true, bookId: true, employmentNumber: true, status: true, endedOn: true, timeZone: true, version: true } },
    submissions: { select: { id: true, attempt: true, status: true, remediateBy: true, submitBy: true } },
} satisfies Prisma.ErpEmploymentEventSelect;

async function readEvent(db: PrismaTx, ctx: RequestContext, eventId: string) {
    const e = isErpRecordId(eventId)
        ? await db.erpEmploymentEvent.findFirst({ where: { id: eventId, tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx) }, select: eventFacts })
        : null;
    if (!e) throw notFound('Employment event not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return { ...e, submitBy: dateAsDay(e.submitBy) };
}

/** One event as the caller reads it now. */
export async function readEventInTx(db: PrismaTx, ctx: RequestContext, eventId: string): Promise<EmploymentEventView> {
    const [view] = await readEventViewsInTx(db, ctx, { id: eventId }, 1);
    if (!view) throw notFound('Employment event not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return view;
}

export interface EventListQuery {
    readonly kind?: EmploymentEventKind;
    readonly status?: 'OPEN' | 'REGISTERED' | 'CANCELLED';
    readonly deadline?: 'LATE' | 'DUE_SOON';
    readonly cursor?: string;
    readonly limit?: number;
}

/** `eventDeadline` as a query: what is owed, and by when. */
export function owedWhere(range: Prisma.DateTimeFilter): Prisma.ErpEmploymentEventWhereInput {
    // The last result is a refusal: nothing settled answers it.
    const unanswered = { status: 'REJECTED', correctedBy: { none: { status: { in: ['REJECTED', 'ACCEPTED'] } } } } satisfies Prisma.ErpEmploymentSubmissionWhereInput;
    return {
        status: { not: 'CANCELLED' },
        submissions: { none: { status: { in: ['RECEIVED', 'AWAITING_EVIDENCE'] } } },
        OR: [
            { status: 'OPEN', submitBy: range, NOT: { submissions: { some: { status: 'REJECTED' } } } },
            { submissions: { some: { ...unanswered, remediateBy: range } } },
            { status: 'REGISTERED', correctBy: range, NOT: { submissions: { some: unanswered } } },
        ],
    };
}

/** The register: open events first, nearest statutory deadline first. */
export async function listEmploymentEvents(ctx: RequestContext, query: EventListQuery): Promise<HrPage<EmploymentEventView>> {
    await assertErpHr(ctx, 'view', 'ErpEmploymentEvent');
    const take = erpPageSize(query.limit);
    return runInTenantReadContext(ctx, async (db) => {
        const and: Prisma.ErpEmploymentEventWhereInput[] = [];
        if (query.kind) and.push({ eventKind: query.kind });
        if (query.status) and.push({ status: query.status });
        if (query.deadline) {
            // One employer per workspace, so its book's zone says what today is.
            const book = await db.erpEmployment.findFirst({ where: { tenantId: ctx.tenantId }, select: { timeZone: true } });
            const today = todayIn(book?.timeZone ?? 'Europe/Sofia', new Date());
            and.push(owedWhere(query.deadline === 'LATE' ? { lt: dayAsDate(today) } : { gte: dayAsDate(today), lte: dayAsDate(addCalendarDays(today, 1)) }));
        }
        if (query.cursor !== undefined) {
            const after = isErpRecordId(query.cursor)
                ? await db.erpEmploymentEvent.findFirst({
                      where: { id: query.cursor, tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx) },
                      select: { id: true, status: true, submitBy: true },
                  })
                : null;
            if (!after) throw pageGone();
            const later = STATUS_ORDER.slice(STATUS_ORDER.indexOf(after.status) + 1);
            and.push({
                OR: [
                    { status: { in: [...later] } },
                    { status: after.status, submitBy: { gt: after.submitBy } },
                    { status: after.status, submitBy: after.submitBy, id: { gt: after.id } },
                ],
            });
        }
        const rows = await readEventViewsInTx(db, ctx, { AND: and }, take + 1);
        const items = rows.slice(0, take);
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/** The enum's own order, which is how the database sorts it. */
const STATUS_ORDER = ['OPEN', 'REGISTERED', 'CANCELLED'] as const;

const REF = /^[A-Za-z\u0400-\u04FF0-9 ._:/#№-]{1,120}$/u;

/** A reference to a document kept elsewhere, never the document or a secret. */
export function hrReference(value: unknown, field: string): string {
    const v = typeof value === 'string' ? sanitizePlainText(value).trim() : '';
    if (looksLikeSecret(v)) throw badRequest('A secret is never stored here, only a reference to it.', { reason: 'ERP_SECRET_REFUSED', field });
    if (!REF.test(v)) throw badRequest('A reference is 1 to 120 letters, digits or ._:/#№-.', { reason: 'ERP_FIELD_INVALID', field });
    return v;
}

/** Record that a missed first window was taken to the labour inspectorate. Recorded once. */
export async function escalateEmploymentEvent(
    ctx: RequestContext,
    eventId: string,
    input: { escalationReference: string; expectedVersion: number },
): Promise<EmploymentEventView> {
    await assertErpHr(ctx, 'manage', 'ErpEmploymentEvent', eventId);
    await assertNotOwnRecord(ctx, 'event', eventId);
    const escalationReference = hrReference(input.escalationReference, 'escalationReference');
    return runInTenantContext(ctx, async (db) => {
        await lockEmploymentInTx(db, ctx.tenantId, (await readEvent(db, ctx, eventId)).employmentId);
        const e = await readEvent(db, ctx, eventId);
        // The same act again, after its answer was lost.
        if (e.version === input.expectedVersion + 1 && e.escalationReference === escalationReference) return readEventInTx(db, ctx, e.id);
        if (e.version !== input.expectedVersion) throw erpStaleVersion('employment event', await readEventInTx(db, ctx, e.id));
        if (!needsEscalation(e, todayIn(e.employment.timeZone, new Date()))) {
            throw new ConflictError('Only a first record that missed its deadline is taken to the labour inspectorate, and once.', {
                reason: 'ERP_HR_ESCALATION_NOT_NEEDED',
            });
        }
        await asHrRefusal(() =>
            db.erpEmploymentEvent.update({
                where: { id: e.id },
                data: { escalationReference, escalatedAt: new Date(), escalatedByUserId: actorId(ctx), version: { increment: 1 } },
                select: { id: true },
            }),
        );
        await logEvent(db, ctx, {
            action: 'ERP_EMPLOYMENT_EVENT_ESCALATED',
            entityType: 'ErpEmploymentEvent',
            entityId: e.id,
            detailsJson: { category: 'custom', event: 'erp_employment_event_escalated', employmentId: e.employmentId, eventKind: e.eventKind },
        });
        return readEventInTx(db, ctx, e.id);
    });
}

/**
 * Record the labour inspectorate's prescription a late record is entered on
 * (чл. 62, ал. 4 КТ). It is not the reference of an escalation: that one says
 * the delay was reported, this one lets the register enter the record. A new
 * prescription replaces the former, which the audit trail keeps.
 */
export async function recordPrescription(
    ctx: RequestContext,
    eventId: string,
    input: { prescriptionNumber: string; prescriptionOn: string; expectedVersion: number },
): Promise<EmploymentEventView> {
    await assertErpHr(ctx, 'manage', 'ErpEmploymentEvent', eventId);
    await assertNotOwnRecord(ctx, 'event', eventId);
    const prescriptionNumber = hrReference(input.prescriptionNumber, 'prescriptionNumber');
    const prescriptionOn = requireDay(input.prescriptionOn, 'prescriptionOn');
    return runInTenantContext(ctx, async (db) => {
        await lockEmploymentInTx(db, ctx.tenantId, (await readEvent(db, ctx, eventId)).employmentId);
        const e = await readEvent(db, ctx, eventId);
        const same = e.prescriptionNumber === prescriptionNumber && e.prescriptionOn !== null && dateAsDay(e.prescriptionOn) === prescriptionOn;
        if (same && e.version === input.expectedVersion + 1) return readEventInTx(db, ctx, e.id);
        if (e.version !== input.expectedVersion) throw erpStaleVersion('employment event', await readEventInTx(db, ctx, e.id));
        const today = todayIn(e.employment.timeZone, new Date());
        if (!takesPrescription(e, e, today)) {
            throw new ConflictError('A prescription is recorded for a record past its term.', { reason: 'ERP_REGISTER_PRESCRIPTION_NOT_NEEDED' });
        }
        if (prescriptionOn > today) throw badRequest('That day has not come yet.', { reason: 'ERP_HR_DATE_ORDER', field: 'prescriptionOn' });
        if (prescriptionOn < dateAsDay(e.occurredOn)) throw badRequest('That day is before the step it follows.', { reason: 'ERP_HR_DATE_ORDER', field: 'prescriptionOn' });
        await asHrRefusal(() =>
            db.erpEmploymentEvent.update({
                where: { id: e.id },
                data: { prescriptionNumber, prescriptionOn: dayAsDate(prescriptionOn), prescriptionAt: new Date(), prescriptionByUserId: actorId(ctx), version: { increment: 1 } },
                select: { id: true },
            }),
        );
        await logEvent(db, ctx, {
            action: 'ERP_REGISTER_PRESCRIPTION_RECORDED',
            entityType: 'ErpEmploymentEvent',
            entityId: e.id,
            detailsJson: {
                category: 'custom', event: 'erp_register_prescription_recorded', employmentId: e.employmentId, eventKind: e.eventKind, prescriptionNumber, prescriptionOn,
            },
        });
        return readEventInTx(db, ctx, e.id);
    });
}

const CANCEL_REFUSALS: Readonly<Record<NonNullable<ReturnType<typeof eventCancelRefusal>>, () => ConflictError>> = {
    EVENT_SETTLED: () => new ConflictError('This event is registered or already withdrawn.', { reason: 'ERP_HR_EVENT_SETTLED' }),
    HIRE_CANCELLED_WITH_EMPLOYMENT: () =>
        new ConflictError('A hire is withdrawn by cancelling the employment.', { reason: 'ERP_HR_HIRE_CANCELLED_WITH_EMPLOYMENT' }),
    RECORD_UNDER_WAY: () =>
        new ConflictError('A register record about this event is under way. Settle or cancel it first.', { reason: 'ERP_HR_RECORD_UNDER_WAY' }),
    AMENDMENT_STANDS: () =>
        new ConflictError('The amended contract is in force, so the register must hear of it. If it was entered by mistake, correct it back first.', {
            reason: 'ERP_HR_AMENDMENT_STANDS',
        }),
    EMPLOYMENT_ENDED: () => new ConflictError('This employment has ended and keeps its dates.', { reason: 'ERP_HR_EMPLOYMENT_ENDED' }),
};

/** Withdraw an event nobody has registered. A withdrawn termination clears the end date. */
export async function cancelEmploymentEvent(ctx: RequestContext, eventId: string, input: { expectedVersion: number }): Promise<EmploymentEventView> {
    await assertErpHr(ctx, 'manage', 'ErpEmploymentEvent', eventId);
    await assertNotOwnRecord(ctx, 'event', eventId);
    const view = await runInTenantContext(ctx, async (db) => {
        const seen = await readEvent(db, ctx, eventId);
        // The end date decides which days count as worked, so time takes turns too.
        if (seen.eventKind === 'TERMINATION') await lockTimeMonthsInTx(db, ctx.tenantId, seen.employment.bookId);
        await lockEmploymentInTx(db, ctx.tenantId, seen.employmentId);
        const e = await readEvent(db, ctx, eventId);
        if (e.status === 'CANCELLED' && e.version === input.expectedVersion + 1) return readEventInTx(db, ctx, e.id);
        if (e.version !== input.expectedVersion) throw erpStaleVersion('employment event', await readEventInTx(db, ctx, e.id));
        const undone = e.eventKind === 'AMENDMENT' && (await undoneAmendmentsInTx(db, ctx.tenantId, [e])).has(e.id);
        const refusal = eventCancelRefusal({ ...e, employmentStatus: e.employment.status, undone });
        if (refusal) throw CANCEL_REFUSALS[refusal]();
        await cancelEventInTx(db, ctx, e);
        if (e.eventKind === 'TERMINATION' && e.employment.endedOn) {
            // The employment guard refuses this while a month that left the later days out is approved.
            await asHrRefusal(() =>
                db.erpEmployment.update({ where: { id: e.employmentId }, data: { endedOn: null, version: { increment: 1 } }, select: { id: true } }),
            );
        }
        await settleStepsInTx(db, ctx, e.employment);
        return readEventInTx(db, ctx, e.id);
    });
    await moduleTasksChanged(ctx);
    return view;
}

async function cancelEventInTx(db: PrismaTx, ctx: RequestContext, e: { id: string; employmentId: string; eventKind: EmploymentEventKind }): Promise<void> {
    await asHrRefusal(() =>
        db.erpEmploymentEvent.update({ where: { id: e.id }, data: { status: 'CANCELLED', version: { increment: 1 } }, select: { id: true } }),
    );
    await logEvent(db, ctx, {
        action: 'ERP_EMPLOYMENT_EVENT_CANCELLED',
        entityType: 'ErpEmploymentEvent',
        entityId: e.id,
        detailsJson: { category: 'custom', event: 'erp_employment_event_cancelled', employmentId: e.employmentId, eventKind: e.eventKind },
    });
}

/**
 * Withdraw every open event of an employment that is being cancelled, with
 * their steps. The caller holds `lockEmploymentInTx`. A record
 * still under way refuses the whole act.
 */
export async function cancelOpenEventsInTx(db: PrismaTx, ctx: RequestContext, employmentId: string): Promise<void> {
    const events = await db.erpEmploymentEvent.findMany({
        where: { tenantId: ctx.tenantId, employmentId, status: 'OPEN' },
        select: eventFacts,
        orderBy: { id: 'asc' },
        take: 100,
    });
    if (events.length === 100) throw internal('More open events than one employment can have.');
    for (const e of events) {
        if (e.submissions.some((s) => !['REJECTED', 'CANCELLED'].includes(s.status))) throw CANCEL_REFUSALS.RECORD_UNDER_WAY();
        await cancelEventInTx(db, ctx, e);
    }
    if (events.length > 0) await settleStepsInTx(db, ctx, events[0].employment);
}
