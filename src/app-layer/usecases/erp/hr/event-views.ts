/**
 * Reading employment events and the register records prepared for them
 * (Inflect Business P22.2).
 *
 * A record's content is never selected here: it carries an identifier and a
 * salary, and has a read of its own. What the protocol says was wrong is read
 * only for somebody who holds `erp.payroll_view`; everybody else learns that
 * a note exists.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_EMPLOYMENT_HANDOFF_ACTIVE } from '@/lib/erp/hr/brakes';
import { deadlineState, type EmploymentEventKind } from '@/lib/erp/hr/deadlines';
import { nextSubmission, submissionIsOpen, submissionStepAllowed, type NextSubmission, type SubmissionStatus } from '@/lib/erp/hr/submissions';
import type { EmploymentEventView, EventStatus, SubmissionView } from '@/lib/erp/hr/wire';
import { ownEmployeeIdsInTx } from './own';
import { holdsHrKey, holdsPayrollView, openEmploymentWhere } from './policy';
import { employeeNamesInTx, memberNamesInTx, todayIn } from './records';
import { undoneAmendmentsInTx } from './register-terms';

export const submissionSelect = {
    id: true, eventId: true, employmentId: true, contractVersionId: true, attempt: true, submissionKind: true, correctsSubmissionId: true,
    status: true, submitBy: true, preparedByUserId: true, approvedByUserId: true, approvedAt: true, handedOffAt: true,
    portalReference: true, receivedOn: true, protocolReference: true, protocolOn: true, protocolSha256: true, outcomeCode: true,
    remediateBy: true, employeeCopyOn: true, version: true,
} satisfies Prisma.ErpEmploymentSubmissionSelect;

export type SubmissionRow = Prisma.ErpEmploymentSubmissionGetPayload<{ select: typeof submissionSelect }>;

const eventSelect = {
    id: true, employmentId: true, eventKind: true, occurredOn: true, effectiveOn: true, submitBy: true, correctBy: true, terminationGround: true,
    contractVersionId: true, status: true, escalationReference: true, escalatedAt: true, prescriptionNumber: true, prescriptionOn: true, version: true,
    contractVersion: { select: { revision: true } },
    employment: { select: { employmentNumber: true, employeeId: true, status: true, timeZone: true } },
    submissions: { select: submissionSelect, orderBy: { attempt: 'asc' as const } },
} satisfies Prisma.ErpEmploymentEventSelect;

/** Statuses in which the register already holds the record, so no clock runs on us. */
export const AT_THE_REGISTER: readonly SubmissionStatus[] = ['RECEIVED', 'AWAITING_EVIDENCE'];

interface EventFacts {
    readonly status: EventStatus;
    readonly eventKind: EmploymentEventKind;
    /** `YYYY-MM-DD`. */
    readonly submitBy: string;
    /** Set while the accepted record states other terms than the contract does now. */
    readonly correctBy: Date | null;
    readonly escalationReference: string | null;
    readonly submissions: ReadonlyArray<{ readonly id: string; readonly attempt: number; readonly status: SubmissionStatus; readonly remediateBy: Date | null }>;
}

/**
 * The day an event must be answered by now: three days from a refusal's
 * protocol, else the event's own deadline, else the day a corrected contract
 * must reach the register by. Null once nothing is owed.
 */
export function eventDeadline(e: EventFacts): string | null {
    if (e.status === 'CANCELLED' || e.submissions.some((s) => AT_THE_REGISTER.includes(s.status))) return null;
    const last = [...e.submissions].filter((s) => s.status === 'REJECTED' || s.status === 'ACCEPTED').sort((a, b) => b.attempt - a.attempt)[0];
    if (last?.status === 'REJECTED' && last.remediateBy) return dateAsDay(last.remediateBy);
    if (e.status === 'OPEN') return e.submitBy;
    return e.correctBy ? dateAsDay(e.correctBy) : null;
}

/** A first record that missed its window and that nobody has taken to the labour inspectorate. */
export function needsEscalation(e: EventFacts, today: string): boolean {
    const answered = e.submissions.some((s) => [...AT_THE_REGISTER, 'ACCEPTED', 'REJECTED'].includes(s.status));
    return e.status === 'OPEN' && !answered && today > e.submitBy && e.escalationReference === null;
}

/**
 * A record of this event is past its term, whether it is owed or already
 * prepared: the register then enters it only on a prescription. So does a
 * correction of a contract once the contract's own term is over, because it may
 * change the day it was signed or delete it (чл. 13, ал. 2 и 3 of the
 * ordinance).
 */
export function takesPrescription(
    e: { readonly eventKind: EmploymentEventKind; readonly submissions: ReadonlyArray<{ readonly status: SubmissionStatus; readonly submitBy: Date }> },
    facts: EventFacts,
    today: string,
): boolean {
    if (facts.status === 'CANCELLED') return false;
    const due = eventDeadline(facts);
    const over = (s: { readonly submitBy: Date }) => today > dateAsDay(s.submitBy) || (e.eventKind === 'HIRE' && today > facts.submitBy);
    return (due !== null && today > due) || e.submissions.some((s) => submissionIsOpen(s.status) && !AT_THE_REGISTER.includes(s.status) && over(s));
}

export type PrepareRefusal = 'RECORD_UNDER_WAY' | 'EVENT_CANCELLED' | 'ESCALATION_REQUIRED' | 'HIRE_NOT_REGISTERED' | 'STATUTORY_RECORD_MISSING';

/** What may be prepared next for an event, and why not when nothing may. */
export function prepareDecision(
    e: EventFacts,
    around: { readonly hireRegistered: boolean; readonly hasStatutoryRecord: boolean; readonly today: string },
): { readonly next: NextSubmission; readonly refusal: PrepareRefusal | null } {
    const next = nextSubmission(e.status, e.submissions);
    if (next.kind === 'NONE') return { next, refusal: next.why };
    if (e.eventKind !== 'HIRE' && !around.hireRegistered) return { next, refusal: 'HIRE_NOT_REGISTERED' };
    if (e.eventKind === 'HIRE' && needsEscalation(e, around.today)) return { next, refusal: 'ESCALATION_REQUIRED' };
    return { next, refusal: around.hasStatutoryRecord ? null : 'STATUTORY_RECORD_MISSING' };
}

function stepsOf(ctx: RequestContext, s: SubmissionRow, handOffBlocked: boolean, own: boolean): SubmissionView['can'] {
    const manage = !own && holdsHrKey(ctx, 'manage');
    const to = (status: SubmissionStatus) => manage && submissionStepAllowed(s.status, status);
    return {
        VALIDATE: to('VALIDATED'),
        APPROVE: s.status === 'VALIDATED' && !own && holdsHrKey(ctx, 'approve') && s.preparedByUserId !== ctx.userId,
        HAND_OFF: to('READY') && ERP_EMPLOYMENT_HANDOFF_ACTIVE && !handOffBlocked,
        RECEIPT: to('RECEIVED'),
        AWAIT_EVIDENCE: to('AWAITING_EVIDENCE'),
        UNKNOWN: to('UNKNOWN'),
        ACCEPTED: to('ACCEPTED'),
        REJECTED: to('REJECTED'),
        EMPLOYEE_COPY: manage && s.status === 'ACCEPTED' && s.employeeCopyOn === null,
        CANCEL: to('CANCELLED'),
    };
}

/** Employments whose hire the register has accepted. */
export async function registeredHiresInTx(db: PrismaTx, tenantId: string, employmentIds: readonly string[]): Promise<Set<string>> {
    const ids = [...new Set(employmentIds)];
    if (ids.length === 0) return new Set();
    const rows = await db.erpEmployment.findMany({
        where: { tenantId, id: { in: ids }, events: { some: { eventKind: 'HIRE', submissions: { some: { status: 'ACCEPTED' } } } } },
        select: { id: true },
        take: ids.length,
    });
    return new Set(rows.map((r) => r.id));
}

/**
 * The events of a where, open ones first and then by statutory deadline, as
 * the caller may read them. A restricted employment's are left out for
 * anybody without `erp.payroll_view`.
 */
export async function readEventViewsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    where: Prisma.ErpEmploymentEventWhereInput,
    take: number,
): Promise<EmploymentEventView[]> {
    const rows = await db.erpEmploymentEvent.findMany({
        where: { AND: [where, { tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx) }] },
        orderBy: [{ status: 'asc' }, { submitBy: 'asc' }, { id: 'asc' }],
        take,
        select: eventSelect,
    });
    if (rows.length === 0) return [];
    const employeeIds = [...new Set(rows.map((r) => r.employment.employeeId))];
    const submissions = rows.flatMap((r) => r.submissions);
    const rejected = submissions.filter((s) => s.status === 'REJECTED').map((s) => s.id);
    const payroll = holdsPayrollView(ctx);
    const noted = { tenantId: ctx.tenantId, id: { in: rejected }, registerRefusalText: { not: null } };
    const [names, members, hires, statutory, notes] = await Promise.all([
        employeeNamesInTx(db, ctx.tenantId, employeeIds),
        memberNamesInTx(db, ctx.tenantId, submissions.flatMap((s) => [s.preparedByUserId, s.approvedByUserId])),
        registeredHiresInTx(db, ctx.tenantId, rows.map((r) => r.employmentId)),
        db.erpEmployeeStatutoryRecord.findMany({
            where: { tenantId: ctx.tenantId, employeeId: { in: employeeIds } },
            select: { employeeId: true },
            take: employeeIds.length,
        }),
        rejected.length === 0
            ? []
            : db.erpEmploymentSubmission.findMany({ where: noted, select: { id: true, ...(payroll ? { registerRefusalText: true } : {}) }, take: rejected.length }),
    ]);
    const withStatutory = new Set(statutory.map((s) => s.employeeId));
    const noteOf = new Map(notes.map((n) => [n.id, 'registerRefusalText' in n ? (n.registerRefusalText as string | null) : null]));
    const now = new Date();
    const day = (d: Date | null) => (d ? dateAsDay(d) : null);
    const manages = holdsHrKey(ctx, 'manage');
    const own = await ownEmployeeIdsInTx(db, ctx);
    const undone = manages
        ? await undoneAmendmentsInTx(db, ctx.tenantId, rows.filter((r) => r.eventKind === 'AMENDMENT' && r.status === 'OPEN'))
        : new Set<string>();

    return rows.map((e): EmploymentEventView => {
        const mine = own.has(e.employment.employeeId);
        const manage = manages && !mine;
        const today = todayIn(e.employment.timeZone, now);
        const facts: EventFacts = { ...e, submitBy: dateAsDay(e.submitBy) };
        const due = eventDeadline(facts);
        const { refusal } = prepareDecision(facts, {
            hireRegistered: hires.has(e.employmentId),
            hasStatutoryRecord: withStatutory.has(e.employment.employeeId),
            today,
        });
        const late = needsEscalation(facts, today);
        const attemptOf = new Map(e.submissions.map((s) => [s.id, s.attempt]));
        return {
            id: e.id,
            employmentId: e.employmentId,
            employmentNumber: e.employment.employmentNumber,
            employeeName: names.get(e.employment.employeeId) ?? null,
            eventKind: e.eventKind,
            contractRevision: e.contractVersion?.revision ?? null,
            occurredOn: dateAsDay(e.occurredOn),
            effectiveOn: dateAsDay(e.effectiveOn),
            submitBy: facts.submitBy,
            correctBy: day(e.correctBy),
            deadlineState: due === null ? null : deadlineState(due, today),
            terminationGround: e.terminationGround,
            status: e.status,
            escalationReference: e.escalationReference,
            escalatedAt: e.escalatedAt?.toISOString() ?? null,
            prescriptionNumber: e.prescriptionNumber,
            prescriptionOn: day(e.prescriptionOn),
            version: e.version,
            submissions: e.submissions.map((s): SubmissionView => ({
                id: s.id,
                attempt: s.attempt,
                submissionKind: s.submissionKind,
                correctsAttempt: s.correctsSubmissionId ? (attemptOf.get(s.correctsSubmissionId) ?? null) : null,
                status: s.status,
                submitBy: dateAsDay(s.submitBy),
                preparedByName: members.get(s.preparedByUserId) ?? null,
                approvedByName: s.approvedByUserId ? (members.get(s.approvedByUserId) ?? null) : null,
                approvedAt: s.approvedAt?.toISOString() ?? null,
                handedOffAt: s.handedOffAt?.toISOString() ?? null,
                portalReference: s.portalReference,
                receivedOn: day(s.receivedOn),
                protocolReference: s.protocolReference,
                protocolOn: day(s.protocolOn),
                protocolSha256: s.protocolSha256,
                outcomeCode: s.outcomeCode,
                registerRefusalText: noteOf.get(s.id) ?? null,
                registerRefusalTextWithheld: noteOf.has(s.id) && !payroll,
                remediateBy: day(s.remediateBy),
                employeeCopyOn: day(s.employeeCopyOn),
                version: s.version,
                can: stepsOf(ctx, s, e.eventKind === 'HIRE' && late, mine),
            })),
            prepareRefusal: refusal,
            can: {
                prepare: manage && refusal === null,
                escalate: manage && late,
                prescribe: manage && takesPrescription(e, facts, today),
                cancel: manage && eventCancelRefusal({ ...facts, employmentStatus: e.employment.status, undone: undone.has(e.id) }) === null,
            },
        };
    });
}

/** Why an event may not be withdrawn, or null when it may. */
export function eventCancelRefusal(
    e: EventFacts & { readonly employmentStatus: string; /** The contract says again what it said before this amendment. */ readonly undone: boolean },
): 'EVENT_SETTLED' | 'HIRE_CANCELLED_WITH_EMPLOYMENT' | 'RECORD_UNDER_WAY' | 'AMENDMENT_STANDS' | 'EMPLOYMENT_ENDED' | null {
    if (e.status !== 'OPEN') return 'EVENT_SETTLED';
    if (e.eventKind === 'HIRE') return 'HIRE_CANCELLED_WITH_EMPLOYMENT';
    if (e.submissions.some((s) => submissionIsOpen(s.status) || s.status === 'ACCEPTED')) return 'RECORD_UNDER_WAY';
    // Its terms hold whether or not anybody registers them, so the duty to register them stays.
    if (e.eventKind === 'AMENDMENT' && !e.undone) return 'AMENDMENT_STANDS';
    return e.eventKind === 'TERMINATION' && e.employmentStatus === 'ENDED' ? 'EMPLOYMENT_ENDED' : null;
}
