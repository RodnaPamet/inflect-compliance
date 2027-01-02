/**
 * The records prepared for the Employment Register, step by step (Inflect
 * Business P22.2).
 *
 * A record is prepared from the contract, the person's statutory data and the
 * employer, stored encrypted and never changed. Another person approves it.
 * Handing it off means a person files it at НАП's portal under a live
 * authority: nothing here sends anything. The portal's incoming number proves
 * receipt only. Only a protocol registers an event, and only an accepted hire
 * whose copy the employee holds lets anybody start work.
 *
 * A refused record stays as it was filed, beside the REMEDIATION that answers
 * it. A mistake in an accepted record is a CORRECTION of that one. While a
 * record is under way, UNKNOWN included, no other is prepared for its event.
 */
import type { Prisma } from '@prisma/client';
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { ERP_EMPLOYMENT_HANDOFF_ACTIVE } from '@/lib/erp/hr/brakes';
import { registerFactDeadline, remediationDeadline, type EmploymentEventKind } from '@/lib/erp/hr/deadlines';
import { registerRecordProblems, type RegisterDetails, type RegisterRecord } from '@/lib/erp/hr/register-record';
import {
    SUBMISSION_CANCEL_CODES,
    SUBMISSION_REFUSAL_CODES,
    submissionStepAllowed,
    type NextSubmission,
    type SubmissionStatus,
} from '@/lib/erp/hr/submissions';
import type { EmploymentEventView, RegisterDetailsInput, RegisterFileState, SubmissionStep, SubmissionStepInput } from '@/lib/erp/hr/wire';
import { moduleTasksChanged } from '../../task-module';
import { assertNapAuthorityLiveInTx } from '../filings';
import { erpStaleVersion, isErpRecordId } from '../policy';
import { needsEscalation, prepareDecision, registeredHiresInTx, type PrepareRefusal } from './event-views';
import { hrReference, readEventInTx } from './events';
import { assertNotOwnRecord } from './own';
import { officialFilesInTx, type OfficialFileView } from './official-files';
import { assertErpHr, assertPayrollView, refuseHr } from './policy';
import { actorId, asHrRefusal, lockEmploymentInTx, lockTimeMonthsInTx, requireDay, todayIn } from './records';
import { assertUpToDate, buildRecord, readEvent, readRow, recordIntact, type EventRow, type Row } from './register-build';
import { registerDetailsOf } from './register-details';
import { registerFileStateInTx } from './register-files';
import { syncCorrectionOwedInTx } from './register-terms';
import { settleStepsInTx } from './steps';
import { assertErpEffectsOpenInTx } from '../cutover/authority';
import { assertHandOffNotLostInTx } from '../cutover/lost-effects';

const PREPARE_REFUSALS: Readonly<Record<PrepareRefusal, () => ConflictError>> = {
    RECORD_UNDER_WAY: () => new ConflictError('A register record for this event is already under way.', { reason: 'ERP_HR_RECORD_UNDER_WAY' }),
    EVENT_CANCELLED: () => new ConflictError('This event was withdrawn.', { reason: 'ERP_HR_EVENT_CANCELLED' }),
    ESCALATION_REQUIRED: () =>
        new ConflictError('The deadline for this hire has passed. Record the labour inspectorate reference first.', { reason: 'ERP_HR_ESCALATION_REQUIRED' }),
    HIRE_NOT_REGISTERED: () => new ConflictError('The hire is not registered yet.', { reason: 'ERP_HR_HIRE_NOT_REGISTERED' }),
    STATUTORY_RECORD_MISSING: () =>
        new ConflictError('The identity details of this person are not recorded yet.', { reason: 'ERP_HR_STATUTORY_RECORD_MISSING' }),
};

function deadlineFor(e: EventRow, next: Exclude<NextSubmission, { kind: 'NONE' }>, today: string, because: RegisterDetails['because']): string {
    if (next.kind === 'INITIAL') return e.submitBy;
    if (because) return registerFactDeadline(because.kind, because.on);
    const refused = e.submissions.find((s) => s.id === next.answers)?.remediateBy;
    // The rules name no clock for correcting an accepted record; the shortest one is used.
    return dateAsDay(refused ?? e.correctBy ?? dayAsDate(remediationDeadline(today)));
}

/** What was typed for the event's last record, whatever became of it. */
async function lastDetailsInTx(db: PrismaTx, tenantId: string, e: EventRow): Promise<RegisterDetails | null> {
    const last = e.submissions.at(-1);
    const held = last && (await db.erpEmploymentSubmission.findFirst({ where: { id: last.id, tenantId }, select: { registerPayload: true } }));
    return (held && (JSON.parse(held.registerPayload) as Partial<RegisterRecord>).facts?.details) ?? null;
}

/** Prepare the event's next record. Two people at once leave one record. */
export async function prepareSubmission(ctx: RequestContext, eventId: string, input: RegisterDetailsInput = {}): Promise<EmploymentEventView> {
    await assertErpHr(ctx, 'manage', 'ErpEmploymentEvent', eventId);
    await assertNotOwnRecord(ctx, 'event', eventId);
    return runInTenantContext(ctx, async (db) => {
        await lockEmploymentInTx(db, ctx.tenantId, (await readEvent(db, ctx, eventId)).employmentId);
        const e = await readEvent(db, ctx, eventId);
        const today = todayIn(e.employment.timeZone, new Date());
        const hires = await registeredHiresInTx(db, ctx.tenantId, [e.employmentId]);
        const { next, refusal } = prepareDecision(e, { hireRegistered: hires.has(e.employmentId), hasStatutoryRecord: true, today });
        if (refusal) throw PREPARE_REFUSALS[refusal]();
        if (next.kind === 'NONE') throw internal('A record with no kind.');
        const person = await db.erpEmployeeStatutoryRecord.findFirst({ where: { tenantId: ctx.tenantId, employeeId: e.employment.employeeId }, select: { statutoryName: true } });
        if (!person) throw PREPARE_REFUSALS.STATUTORY_RECORD_MISSING();
        const details = registerDetailsOf(input, {
            eventKind: e.eventKind, ground: e.terminationGround, correcting: next.kind === 'CORRECTION', statutoryName: person.statutoryName, today,
            before: await lastDetailsInTx(db, ctx.tenantId, e),
        });
        const built = await buildRecord(db, ctx.tenantId, e, next.kind, next.answers, details);
        if (!built) throw PREPARE_REFUSALS.STATUTORY_RECORD_MISSING();
        const attempt = (e.submissions[e.submissions.length - 1]?.attempt ?? 0) + 1;
        const s = await asHrRefusal(() =>
            db.erpEmploymentSubmission.create({
                data: {
                    tenantId: ctx.tenantId,
                    employmentId: e.employmentId,
                    eventId: e.id,
                    attempt,
                    submissionKind: next.kind,
                    correctsSubmissionId: next.answers,
                    contractVersionId: built.contract?.id ?? null,
                    registerPayload: built.content,
                    payloadHash: built.hash,
                    submitBy: dayAsDate(deadlineFor(e, next, today, details.because)),
                    preparedByUserId: actorId(ctx),
                },
                select: { id: true },
            }),
        );
        await audit(db, ctx, 'PREPARED', s.id, e, { attempt, submissionKind: next.kind });
        return readEventInTx(db, ctx, e.id);
    });
}

async function audit(
    db: PrismaTx,
    ctx: RequestContext,
    verb: string,
    submissionId: string,
    e: { id: string; eventKind: EmploymentEventKind; employmentId: string },
    facts: Record<string, string | number | null>,
): Promise<void> {
    await logEvent(db, ctx, {
        action: `ERP_REGISTER_RECORD_${verb}`,
        entityType: 'ErpEmploymentSubmission',
        entityId: submissionId,
        detailsJson: {
            category: 'custom', event: `erp_register_record_${verb.toLowerCase()}`, employmentId: e.employmentId, eventId: e.id, eventKind: e.eventKind, ...facts,
        },
    });
}

const STEP_STATUS: Readonly<Record<SubmissionStep, SubmissionStatus>> = {
    VALIDATE: 'VALIDATED',
    HAND_OFF: 'READY',
    RECEIPT: 'RECEIVED',
    AWAIT_EVIDENCE: 'AWAITING_EVIDENCE',
    UNKNOWN: 'UNKNOWN',
    ACCEPTED: 'ACCEPTED',
    REJECTED: 'REJECTED',
    EMPLOYEE_COPY: 'ACCEPTED',
    CANCEL: 'CANCELLED',
};

/** What a step says, checked and as the columns hold it. */
interface StepFacts {
    authorityId?: string;
    portalReference?: string;
    receivedOn?: Date;
    protocolReference?: string;
    protocolOn?: Date;
    protocolSha256?: string;
    outcomeCode?: string;
    registerRefusalText?: string | null;
    employeeCopyOn?: Date;
}

function oneOf<T extends string>(codes: readonly T[], value: string, field: string): T {
    const found = codes.find((c) => c === value);
    if (!found) throw badRequest('Unknown code.', { reason: 'ERP_FIELD_INVALID', field });
    return found;
}

function factsOf(input: SubmissionStepInput): StepFacts {
    const day = (value: string, field: string) => dayAsDate(requireDay(value, field));
    switch (input.step) {
        case 'HAND_OFF':
            return { authorityId: input.authorityId };
        case 'RECEIPT':
            return { portalReference: hrReference(input.portalReference, 'portalReference'), receivedOn: day(input.receivedOn, 'receivedOn') };
        case 'ACCEPTED':
        case 'REJECTED': {
            const protocolSha256 = input.protocolSha256.trim().toLowerCase();
            if (!/^[0-9a-f]{64}$/.test(protocolSha256)) {
                throw badRequest('The protocol checksum is 64 hexadecimal characters.', { reason: 'ERP_FIELD_INVALID', field: 'protocolSha256' });
            }
            const protocol = {
                protocolReference: hrReference(input.protocolReference, 'protocolReference'),
                protocolOn: day(input.protocolOn, 'protocolOn'),
                protocolSha256,
            };
            if (input.step === 'ACCEPTED') return protocol;
            const registerRefusalText = sanitizePlainText(input.registerRefusalText ?? '').trim();
            if (registerRefusalText.length > 2000) throw badRequest('That text is too long.', { reason: 'ERP_FIELD_INVALID', field: 'registerRefusalText' });
            return { ...protocol, outcomeCode: oneOf(SUBMISSION_REFUSAL_CODES, input.outcomeCode, 'outcomeCode'), registerRefusalText: registerRefusalText || null };
        }
        case 'EMPLOYEE_COPY':
            return { employeeCopyOn: day(input.employeeCopyOn, 'employeeCopyOn') };
        case 'CANCEL':
            return { outcomeCode: oneOf(SUBMISSION_CANCEL_CODES, input.outcomeCode, 'outcomeCode') };
        default:
            return {};
    }
}

/** The same step with the same facts, sent again after its answer was lost. */
function isReplay(s: Row, input: SubmissionStepInput, facts: StepFacts): boolean {
    if (s.version !== input.expectedVersion + 1 || s.status !== STEP_STATUS[input.step]) return false;
    const stored: Record<string, unknown> = { ...s };
    return Object.entries(facts).every(([field, said]) => {
        const held = stored[field];
        return held instanceof Date && said instanceof Date ? held.getTime() === said.getTime() : held === said;
    });
}

function refuseUnlessBetween(value: Date | undefined, from: Date | null, today: string, field: string): void {
    if (!value) return;
    if (dateAsDay(value) > today) throw badRequest('That day has not come yet.', { reason: 'ERP_HR_DATE_ORDER', field });
    if (from && value < from) throw badRequest('That day is before the step it follows.', { reason: 'ERP_HR_DATE_ORDER', field });
}

async function assertMayHandOff(db: PrismaTx, ctx: RequestContext, e: EventRow, s: Row, authorityId: string, now: Date): Promise<void> {
    if (!ERP_EMPLOYMENT_HANDOFF_ACTIVE) {
        throw new ConflictError('Handing records to the register is paused. Results can still be recorded.', { reason: 'ERP_HR_HANDOFF_PAUSED' });
    }
    // Prepared in time and left past the deadline is as late as prepared late.
    if (e.eventKind === 'HIRE' && needsEscalation(e, todayIn(e.employment.timeZone, now))) throw PREPARE_REFUSALS.ESCALATION_REQUIRED();
    await assertUpToDate(db, ctx.tenantId, e, s);
    if (!isErpRecordId(authorityId)) throw badRequest('Name the authority it is filed under.', { reason: 'ERP_FIELD_INVALID', field: 'authorityId' });
    await assertNapAuthorityLiveInTx(
        db, ctx.tenantId, authorityId, { service: 'EMPLOYMENT_REGISTER', taxpayerId: e.employment.book.taxpayerId }, now,
    );
}

/** The columns a step writes beside its status, after everything it depends on was asked. */
async function stepColumns(
    db: PrismaTx,
    ctx: RequestContext,
    e: EventRow,
    s: Row,
    input: SubmissionStepInput,
    facts: StepFacts,
): Promise<Prisma.ErpEmploymentSubmissionUncheckedUpdateInput> {
    const now = new Date();
    const today = todayIn(e.employment.timeZone, now);
    switch (input.step) {
        case 'VALIDATE': {
            await assertUpToDate(db, ctx.tenantId, e, s);
            const problems = registerRecordProblems(JSON.parse(s.registerPayload) as RegisterRecord);
            if (problems.length > 0) {
                throw new ConflictError('This record is not complete. Cancel it, correct the details and prepare another.', {
                    reason: 'ERP_HR_RECORD_PROBLEMS',
                    problems,
                });
            }
            return { validatedAt: now };
        }
        case 'HAND_OFF':
            await assertMayHandOff(db, ctx, e, s, input.authorityId, now);
            return { ...facts, handedOffByUserId: actorId(ctx), handedOffAt: now };
        case 'RECEIPT':
            refuseUnlessBetween(facts.receivedOn, e.occurredOn, today, 'receivedOn');
            return { ...facts };
        case 'ACCEPTED':
        case 'REJECTED':
            refuseUnlessBetween(facts.protocolOn, s.receivedOn, today, 'protocolOn');
            // A protocol answers one record: the refusal's own never clears the record that answers it.
            if (e.submissions.some((x) => x.id !== s.id && x.protocolReference === facts.protocolReference)) {
                throw new ConflictError('That protocol already answered another record of this event.', { reason: 'ERP_HR_PROTOCOL_USED' });
            }
            return {
                ...facts,
                resultRecordedAt: now,
                resultByUserId: actorId(ctx),
                ...(input.step === 'REJECTED' ? { remediateBy: dayAsDate(remediationDeadline(input.protocolOn)) } : {}),
            };
        case 'EMPLOYEE_COPY':
            if (s.employeeCopyOn) throw new ConflictError('The employee copy is already recorded.', { reason: 'ERP_HR_COPY_RECORDED' });
            refuseUnlessBetween(facts.employeeCopyOn, s.protocolOn, today, 'employeeCopyOn');
            return { ...facts, employeeCopyByUserId: actorId(ctx) };
        case 'CANCEL': {
            const afterHandOff: readonly string[] = ['NOT_SENT', 'NOT_RECEIVED_BY_PORTAL'];
            // Once handed off it may be with the register, so giving it up says it never arrived.
            if (s.handedOffAt ? !afterHandOff.includes(input.outcomeCode) : input.outcomeCode === 'NOT_RECEIVED_BY_PORTAL') {
                throw new ConflictError('That reason does not fit where this record stands.', { reason: 'ERP_HR_CANCEL_CODE' });
            }
            return { ...facts };
        }
        default:
            return {};
    }
}

/** The start day the accepted record carries: as the protocol says, else as its contract does. */
async function registeredStart(db: PrismaTx, ctx: RequestContext, e: EventRow, s: Row, input: SubmissionStepInput): Promise<Date | null> {
    if (input.step !== 'ACCEPTED') return null;
    if (e.eventKind !== 'HIRE') {
        if (input.registeredStartOn !== undefined) {
            throw badRequest('Only a hire has a registered start.', { reason: 'ERP_FIELD_INVALID', field: 'registeredStartOn' });
        }
        return null;
    }
    if (input.registeredStartOn !== undefined) return dayAsDate(requireDay(input.registeredStartOn, 'registeredStartOn'));
    const stated = (JSON.parse(s.registerPayload) as Partial<RegisterRecord>).facts?.startOn;
    if (stated) return dayAsDate(stated);
    const v = await db.erpEmploymentContractVersion.findFirst({ where: { id: s.contractVersionId as string, tenantId: ctx.tenantId }, select: { effectiveFrom: true } });
    if (!v) throw internal('A hire record names no contract version.');
    return v.effectiveFrom;
}

/** What a settled result changes around the record: the event, and for a hire the employment. */
async function applyResult(db: PrismaTx, tenantId: string, e: EventRow, input: SubmissionStepInput, start: Date | null): Promise<void> {
    const employment = e.employment;
    if (input.step === 'ACCEPTED' && e.status === 'OPEN') {
        await db.erpEmploymentEvent.update({ where: { id: e.id }, data: { status: 'REGISTERED', version: { increment: 1 } }, select: { id: true } });
    }
    const finished = employment.status === 'ENDED' || employment.status === 'CANCELLED';
    if (start && !finished && employment.registeredStartOn?.getTime() !== start.getTime()) {
        await db.erpEmployment.update({ where: { id: employment.id }, data: { registeredStartOn: start, version: { increment: 1 } }, select: { id: true } });
    }
    // The contract may have been corrected, or the person started another day, while this record was with the register.
    if (input.step === 'ACCEPTED') await syncCorrectionOwedInTx(db, tenantId, { id: e.id, today: todayIn(employment.timeZone, new Date()) });
    if (input.step === 'EMPLOYEE_COPY' && e.eventKind === 'HIRE' && employment.status === 'PREPARING') {
        await db.erpEmployment.update({ where: { id: employment.id }, data: { status: 'READY_TO_START', version: { increment: 1 } }, select: { id: true } });
    }
}

/** Read a record under its employment's lock, or 409 with what it is now. */
async function lockedRow(db: PrismaTx, ctx: RequestContext, submissionId: string) {
    const seen = await readRow(db, ctx, submissionId);
    const { eventKind, employment } = await readEvent(db, ctx, seen.eventId);
    // A hire's result moves the days that count as employed.
    if (eventKind === 'HIRE') await lockTimeMonthsInTx(db, ctx.tenantId, employment.bookId);
    await lockEmploymentInTx(db, ctx.tenantId, seen.employmentId);
    const s = await readRow(db, ctx, submissionId);
    return { s, e: await readEvent(db, ctx, s.eventId) };
}

const wrongStep = () => new ConflictError('This record cannot take that step from where it stands.', { reason: 'ERP_HR_SUBMISSION_STEP' });

/** Take one step on a record. The answer is its event as it now reads. */
export async function stepSubmission(ctx: RequestContext, submissionId: string, input: SubmissionStepInput): Promise<EmploymentEventView> {
    await assertErpHr(ctx, 'manage', 'ErpEmploymentSubmission', submissionId);
    await assertNotOwnRecord(ctx, 'submission', submissionId);
    const facts = factsOf(input);
    const view = await runInTenantContext(ctx, async (db) => {
        const { s, e } = await lockedRow(db, ctx, submissionId);
        if (isReplay(s, input, facts)) return readEventInTx(db, ctx, e.id);
        if (s.version !== input.expectedVersion) throw erpStaleVersion('register record', await readEventInTx(db, ctx, e.id));
        const to = STEP_STATUS[input.step];
        if (input.step === 'EMPLOYEE_COPY' ? s.status !== 'ACCEPTED' : !submissionStepAllowed(s.status, to)) throw wrongStep();
        const start = await registeredStart(db, ctx, e, s, input);
        if (start && e.employment.actualStartOn && start > e.employment.actualStartOn) {
            throw new ConflictError('This person started before that registered day.', { reason: 'ERP_HR_REGISTERED_START_AFTER_ACTUAL' });
        }
        const columns = await stepColumns(db, ctx, e, s, input, facts);
        if (input.step === 'HAND_OFF') {
            const { bookId } = e.employment;
            await assertErpEffectsOpenInTx(db, ctx, { bookId, domain: 'PAYROLL', act: 'SEND' });
            await assertHandOffNotLostInTx(db, ctx, { bookId, kind: 'REGISTER_RECORD', sourceReference: e.id, recordId: s.id, recordsLostEffectId: input.recordsLostEffectId });
        }
        await asHrRefusal(async () => {
            await db.erpEmploymentSubmission.update({ where: { id: s.id }, data: { ...columns, status: to, version: { increment: 1 } }, select: { id: true } });
            await applyResult(db, ctx.tenantId, e, input, start);
        });
        await settleStepsInTx(db, ctx, e.employment);
        await audit(db, ctx, input.step === 'EMPLOYEE_COPY' ? 'COPY_GIVEN' : to, s.id, e, {
            attempt: s.attempt,
            submissionKind: s.submissionKind,
            ...(facts.outcomeCode ? { outcomeCode: facts.outcomeCode } : {}),
        });
        return readEventInTx(db, ctx, e.id);
    });
    await moduleTasksChanged(ctx);
    return view;
}

/** Approve a checked record. Never the person who prepared it. */
export async function approveSubmission(ctx: RequestContext, submissionId: string, input: { expectedVersion: number }): Promise<EmploymentEventView> {
    await assertErpHr(ctx, 'approve', 'ErpEmploymentSubmission', submissionId);
    await assertNotOwnRecord(ctx, 'submission', submissionId);
    const seen = await runInTenantReadContext(ctx, (db) => readRow(db, ctx, submissionId));
    // Outside the write, so the refusal's audit row stands on its own.
    if (seen.preparedByUserId === ctx.userId) await refuseHr(ctx, 'ErpEmploymentSubmission', submissionId, 'ERP_HR_SELF_APPROVAL');
    return runInTenantContext(ctx, async (db) => {
        const { s, e } = await lockedRow(db, ctx, submissionId);
        if (s.status === 'APPROVED' && s.version === input.expectedVersion + 1 && s.approvedByUserId === ctx.userId) return readEventInTx(db, ctx, e.id);
        if (s.version !== input.expectedVersion) throw erpStaleVersion('register record', await readEventInTx(db, ctx, e.id));
        if (!submissionStepAllowed(s.status, 'APPROVED')) throw wrongStep();
        await assertUpToDate(db, ctx.tenantId, e, s);
        await assertErpEffectsOpenInTx(db, ctx, { bookId: e.employment.bookId, domain: 'PAYROLL', act: 'ISSUE' });
        await asHrRefusal(() =>
            db.erpEmploymentSubmission.update({
                where: { id: s.id },
                data: { status: 'APPROVED', approvedByUserId: actorId(ctx), approvedAt: new Date(), version: { increment: 1 } },
                select: { id: true },
            }),
        );
        await audit(db, ctx, 'APPROVED', s.id, e, { attempt: s.attempt, submissionKind: s.submissionKind });
        return readEventInTx(db, ctx, e.id);
    });
}

/** The prepared record itself, for the person who files it. */
export interface SubmissionPayloadView {
    readonly submissionId: string;
    readonly attempt: number;
    readonly status: SubmissionStatus;
    readonly record: RegisterRecord;
    /** The stored content still matches the digest taken when it was prepared. */
    readonly intact: boolean;
    readonly file: RegisterFileState;
    readonly files: readonly OfficialFileView[];
}

/** Read a prepared record. It carries an identifier and a salary, so each read is recorded. */
export async function readSubmissionPayload(ctx: RequestContext, submissionId: string): Promise<SubmissionPayloadView> {
    await assertErpHr(ctx, 'view', 'ErpEmploymentSubmission', submissionId);
    await assertPayrollView(ctx, 'ErpEmploymentSubmission', submissionId);
    return runInTenantReadContext(ctx, async (db) => {
        const s = await readRow(db, ctx, submissionId);
        await logEvent(db, ctx, {
            action: 'ERP_REGISTER_RECORD_READ',
            entityType: 'ErpEmploymentSubmission',
            entityId: s.id,
            detailsJson: { category: 'access', event: 'erp_register_record_read', employmentId: s.employmentId, attempt: s.attempt },
        });
        return {
            submissionId: s.id,
            attempt: s.attempt,
            status: s.status,
            record: JSON.parse(s.registerPayload) as RegisterRecord,
            intact: recordIntact(s),
            file: await registerFileStateInTx(db, ctx, await readEvent(db, ctx, s.eventId), s),
            files: await officialFilesInTx(db, ctx.tenantId, 'EMPLOYMENT_RECORD', s.id),
        };
    });
}
