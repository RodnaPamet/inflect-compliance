/**
 * Employments with the workspace's employer (Inflect Business P22.1), from
 * the signed contract to the last day.
 *
 * Each is about one person of the HR directory, by id. Nothing here writes an
 * `Employee`: a hire creates none, and a termination leaves the row, its
 * status and the person's accounts exactly as they were (U22).
 *
 * A person starts only once the register accepted the hire and they hold a
 * copy of its protocol. An employment ends on its recorded termination.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { addCalendarDays } from '@/lib/working-days';
import { CONFINED_ROLES } from '@/lib/roles';
import { dateAsDay, dayAsDate, ERP_DEFAULT_TIME_ZONE } from '@/lib/erp/books';
import type { EmploymentCreateInput, EmploymentDetail, EmploymentRow, EmploymentStatus, HrPage, TerminationInput } from '@/lib/erp/hr/wire';
import { assertErpCommandId, erpPageSize, erpStaleVersion, isErpRecordId } from '../policy';
import { assertSignedForRegister, checkPay, checkTerms, contractDigest, insertVersionInTx, refuseApprovedMonthsInTx } from './contracts';
import {
    employmentDetailInTx, employmentRowsInTx, employmentSelect, isFinished, readEmploymentInTx, readVersionsInTx, startBlockerInTx, type EmploymentRecord,
} from './employment-views';
import { cancelOpenEventsInTx, owedWhere, recordEmploymentEventInTx } from './events';
import { assertNotForSelf, assertNotOwnRecord } from './own';
import { assertErpHr, assertPayrollView, holdsPayrollView, openEmploymentWhere } from './policy';
import { actorId, asHrRefusal, lockEmploymentInTx, lockTimeMonthsInTx, pageGone, requireDay, todayIn } from './records';
import { syncCorrectionOwedInTx } from './register-terms';
import { restrictStepsInTx } from './steps';
import { assertMinorLeaveInTx, checkStatutory, lockStatutoryInTx, sameStatutory, statutoryRecordInTx, writeStatutoryInTx } from './statutory';
import { escapeLike } from '@/lib/db/like-text';

/** The only kind of employment this build may keep: a private-sector labour contract. */
const SUPPORTED_PROFILE: EmploymentCreateInput['profile'] = 'PRIVATE_SECTOR_LABOUR_CONTRACT';

/** People whose name matches a search; the list narrows to their employments. */
const NAME_MATCHES_MAX = 1000;

const FINISHED: EmploymentStatus[] = ['ENDED', 'CANCELLED'];

const finished = () => new ConflictError('This employment is finished.', { reason: 'ERP_HR_EMPLOYMENT_FINISHED' });

export interface EmploymentListQuery {
    readonly status?: EmploymentStatus;
    /** Part of an employment number or of a name. */
    readonly q?: string;
    readonly deadline?: 'LATE' | 'DUE_SOON';
    readonly cursor?: string;
    readonly limit?: number;
}

/** The employments the caller may open, newest first. */
export async function listEmployments(ctx: RequestContext, query: EmploymentListQuery): Promise<HrPage<EmploymentRow>> {
    await assertErpHr(ctx, 'view');
    const take = erpPageSize(query.limit);
    const now = new Date();
    return runInTenantReadContext(ctx, async (db) => {
        const and: Prisma.ErpEmploymentWhereInput[] = [];
        if (query.status) and.push({ status: query.status });
        const q = query.q?.trim();
        if (q) {
            const people = await db.employee.findMany({
                where: { tenantId: ctx.tenantId, fullName: { contains: escapeLike(q), mode: 'insensitive' } },
                select: { id: true },
                orderBy: { id: 'asc' },
                take: NAME_MATCHES_MAX,
            });
            and.push({ OR: [{ employmentNumber: { contains: escapeLike(q), mode: 'insensitive' } }, { employeeId: { in: people.map((p) => p.id) } }] });
        }
        if (query.deadline) {
            const today = todayIn(ERP_DEFAULT_TIME_ZONE, now);
            const range = query.deadline === 'LATE' ? { lt: dayAsDate(today) } : { gte: dayAsDate(today), lte: dayAsDate(addCalendarDays(today, 1)) };
            and.push({ events: { some: owedWhere(range) } });
        }
        if (query.cursor !== undefined) {
            const after = isErpRecordId(query.cursor)
                ? await db.erpEmployment.findFirst({
                      where: { id: query.cursor, tenantId: ctx.tenantId, ...openEmploymentWhere(ctx) },
                      select: { id: true, createdAt: true },
                  })
                : null;
            if (!after) throw pageGone();
            and.push({ OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] });
        }
        const rows = await db.erpEmployment.findMany({
            where: { tenantId: ctx.tenantId, ...openEmploymentWhere(ctx), AND: and },
            select: employmentSelect,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
        });
        const page = rows.slice(0, take);
        return {
            items: await employmentRowsInTx(db, ctx.tenantId, page, now),
            nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
}

/** One employment: its contracts without pay, its register events and what the caller may do. */
export async function getEmployment(ctx: RequestContext, employmentId: string): Promise<EmploymentDetail> {
    await assertErpHr(ctx, 'view', 'ErpEmployment', employmentId);
    return runInTenantReadContext(ctx, (db) => employmentDetailInTx(db, ctx, employmentId, new Date()));
}

/** The next `E-0001`, under a lock, so a number is given once. */
async function nextNumberInTx(db: PrismaTx, tenantId: string): Promise<string> {
    const [last] = await db.$queryRaw<Array<{ n: number }>>`
        SELECT COALESCE(max(substring("employmentNumber" from 3)::int), 0)::int AS n FROM "ErpEmployment" WHERE "tenantId" = ${tenantId}`;
    return `E-${String((last?.n ?? 0) + 1).padStart(4, '0')}`;
}

/** Member accounts and employments take turns, so one account names one person. */
async function lockAccountsInTx(db: PrismaTx, tenantId: string): Promise<void> {
    const key = `erp-employment-account:${tenantId}`;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/** The account is an active member's, and no other live employment is linked to it. */
async function assertAccountFreeInTx(db: PrismaTx, tenantId: string, accountUserId: string, employmentId: string | null): Promise<void> {
    const member = await db.tenantMembership.findFirst({ where: { tenantId, userId: accountUserId, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } }, select: { id: true } });
    if (!member) throw badRequest('Choose an active member of this workspace.', { reason: 'ERP_HR_ACCOUNT_NOT_A_MEMBER', field: 'accountUserId' });
    const linked = await db.erpEmployment.findFirst({
        where: { tenantId, accountUserId, status: { notIn: FINISHED }, ...(employmentId ? { id: { not: employmentId } } : {}) },
        select: { id: true },
    });
    if (linked) throw new ConflictError('That account is linked to another employment.', { reason: 'ERP_HR_ACCOUNT_LINKED' });
}

/**
 * Open an employment: its number, the signed contract, the person's identity
 * details and the hire event with its deadline, together or not at all.
 */
export async function createEmployment(ctx: RequestContext, input: EmploymentCreateInput): Promise<EmploymentDetail & { replayed: boolean }> {
    await assertErpHr(ctx, 'manage');
    await assertPayrollView(ctx);
    await assertNotForSelf(ctx, input);
    if (input.profile !== SUPPORTED_PROFILE) {
        throw new ConflictError('Only a private-sector labour contract can be opened here. Maritime, civil-service and civil contracts are not supported.', {
            reason: 'ERP_HR_PROFILE_UNSUPPORTED',
        });
    }
    const createKey = assertErpCommandId(input.createKey);
    const terms = checkTerms(input.contract);
    const pay = checkPay(input.contract);
    if (!pay) throw badRequest('The first contract states the salary.', { reason: 'ERP_FIELD_INVALID', field: 'baseSalary' });
    const statutory = input.statutory ? checkStatutory(input.statutory) : null;
    const accountUserId = input.accountUserId ?? null;
    const now = new Date();
    const result = await runInTenantContext(ctx, (db) =>
        asHrRefusal(async () => {
            await lockTimeMonthsInTx(db, ctx.tenantId, input.bookId);
            const numbers = `erp-employment-number:${ctx.tenantId}`;
            await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${numbers}))`;
            await lockAccountsInTx(db, ctx.tenantId);
            await lockStatutoryInTx(db, ctx.tenantId);

            const known = statutory ? await statutoryRecordInTx(db, ctx.tenantId, input.employeeId) : null;
            const prior = await db.erpEmployment.findFirst({
                where: { tenantId: ctx.tenantId, createKey },
                select: {
                    id: true, bookId: true, employeeId: true, createdByUserId: true, accountUserId: true, version: true,
                    contractVersions: { where: { revision: 1 }, select: { contentHash: true }, take: 1 },
                },
            });
            if (prior) {
                // What later changed by its own command is not compared: the first answer stands.
                const same = prior.bookId === input.bookId && prior.employeeId === input.employeeId && prior.createdByUserId === ctx.userId
                    && prior.contractVersions[0]?.contentHash === contractDigest('INITIAL', null, terms, pay)
                    && (prior.version > 1 || prior.accountUserId === accountUserId)
                    && (!statutory || known === null || known.version > 1 || sameStatutory(known, statutory));
                if (!same) throw new ConflictError('This create key was used for another employment.', { reason: 'ERP_HR_COMMAND_REUSED' });
                return { ...(await employmentDetailInTx(db, ctx, prior.id, now)), replayed: true };
            }

            const book = await db.erpBook.findFirst({ where: { id: input.bookId, tenantId: ctx.tenantId }, select: { status: true, timeZone: true } });
            if (!book) throw notFound('Book not found.', { reason: 'ERP_HR_NOT_FOUND' });
            if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
            const elsewhere = await db.erpEmployment.findFirst({
                where: { tenantId: ctx.tenantId, bookId: { not: input.bookId }, status: { not: 'CANCELLED' } },
                select: { id: true },
            });
            if (elsewhere) throw new ConflictError('This workspace employs people through another book. One workspace has one employer.', { reason: 'ERP_HR_ONE_EMPLOYER' });
            const person = await db.employee.findFirst({ where: { id: input.employeeId, tenantId: ctx.tenantId }, select: { id: true } });
            if (!person) throw notFound('That person is not in the HR directory.', { reason: 'ERP_HR_NOT_FOUND' });
            const live = await db.erpEmployment.findFirst({
                where: { tenantId: ctx.tenantId, employeeId: person.id, status: { notIn: FINISHED } },
                select: { id: true },
            });
            if (live) throw new ConflictError('This person already has an employment here.', { reason: 'ERP_HR_EMPLOYMENT_LIVE' });
            if (terms.signedOn > todayIn(book.timeZone, now)) {
                throw badRequest('A contract is recorded once it is signed.', { reason: 'ERP_FIELD_INVALID', field: 'signedOn' });
            }
            assertSignedForRegister(terms.signedOn);
            if (accountUserId !== null) await assertAccountFreeInTx(db, ctx.tenantId, accountUserId, null);
            await refuseApprovedMonthsInTx(db, ctx.tenantId, input.bookId, terms.effectiveFrom);
            if (known && statutory && !sameStatutory(known, statutory)) {
                throw new ConflictError('Other identity details are already recorded for this person. Change them on the employment instead.', {
                    reason: 'ERP_HR_STATUTORY_EXISTS',
                });
            }

            await assertMinorLeaveInTx(db, ctx, person.id, terms, statutory);

            const employmentNumber = await nextNumberInTx(db, ctx.tenantId);
            const employment = await db.erpEmployment.create({
                data: {
                    tenantId: ctx.tenantId, bookId: input.bookId, employeeId: person.id, employmentNumber,
                    scheduledStartOn: dayAsDate(terms.effectiveFrom), timeZone: book.timeZone, accountUserId, createKey, createdByUserId: actorId(ctx),
                },
                select: { id: true },
            });
            const versionId = await insertVersionInTx(db, ctx, {
                employmentId: employment.id, revision: 1, changeKind: 'INITIAL', correctsVersionId: null, terms, pay, commandId: null,
            });
            if (statutory && !known) await writeStatutoryInTx(db, ctx, person.id, null, statutory);
            await recordEmploymentEventInTx(db, ctx, {
                employment: { id: employment.id, employmentNumber }, eventKind: 'HIRE', contractVersionId: versionId,
                occurredOn: terms.signedOn, effectiveOn: terms.effectiveFrom, terminationGround: null,
            });
            await logEvent(db, ctx, {
                action: 'ERP_EMPLOYMENT_OPENED', entityType: 'ErpEmployment', entityId: employment.id,
                detailsJson: {
                    category: 'custom', event: 'erp_employment_opened', employmentNumber, employeeId: person.id, bookId: input.bookId,
                    scheduledStartOn: terms.effectiveFrom, accountUserId, statutoryRecorded: statutory !== null,
                },
            });
            return { ...(await employmentDetailInTx(db, ctx, employment.id, now)), replayed: false };
        }),
    );
    if (!result.replayed) await moduleTasksChanged(ctx);
    return result;
}

interface Change {
    readonly data: Prisma.ErpEmploymentUpdateManyMutationInput;
    readonly action: string;
    readonly details?: Record<string, unknown>;
}

/**
 * One change to an employment: take turns, read it again, hold it to the
 * version the person saw, decide, write. `decide` may write what must exist
 * before the employment moves.
 */
async function changeEmploymentInTx(
    db: PrismaTx,
    ctx: RequestContext,
    employmentId: string,
    expectedVersion: number,
    touchesTime: boolean,
    decide: (e: EmploymentRecord) => Promise<Change | null>,
): Promise<void> {
    if (touchesTime) await lockTimeMonthsInTx(db, ctx.tenantId, (await readEmploymentInTx(db, ctx, employmentId)).bookId);
    await lockEmploymentInTx(db, ctx.tenantId, employmentId);
    const e = await readEmploymentInTx(db, ctx, employmentId);
    if (e.version !== expectedVersion) throw erpStaleVersion('employment', { id: e.id, version: e.version, status: e.status });
    const change = await decide(e);
    if (!change) return;
    await db.erpEmployment.update({ where: { id: e.id, version: e.version }, data: { ...change.data, version: { increment: 1 } }, select: { id: true } });
    await logEvent(db, ctx, {
        action: change.action, entityType: 'ErpEmployment', entityId: e.id,
        detailsJson: { category: 'custom', event: change.action.toLowerCase(), employmentNumber: e.employmentNumber, ...change.details },
    });
}

/** Withdraw an employment the register never accepted, with its open events. */
export async function cancelEmployment(ctx: RequestContext, employmentId: string, input: { expectedVersion: number }): Promise<EmploymentDetail> {
    await assertErpHr(ctx, 'manage', 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const detail = await runInTenantContext(ctx, (db) =>
        asHrRefusal(async () => {
            await changeEmploymentInTx(db, ctx, employmentId, input.expectedVersion, true, async (e) => {
                if (isFinished(e.status)) throw finished();
                const accepted = await db.erpEmploymentSubmission.count({ where: { tenantId: ctx.tenantId, employmentId: e.id, status: 'ACCEPTED' } });
                if (e.status !== 'PREPARING' || accepted > 0) {
                    throw new ConflictError('The register holds this employment. End it instead of cancelling it.', { reason: 'ERP_HR_ALREADY_REGISTERED' });
                }
                await cancelOpenEventsInTx(db, ctx, e.id);
                return { data: { status: 'CANCELLED' }, action: 'ERP_EMPLOYMENT_CANCELLED' };
            });
            return employmentDetailInTx(db, ctx, employmentId, new Date());
        }),
    );
    await moduleTasksChanged(ctx);
    return detail;
}

/** Record the day the person started. Refused until the hire is registered and in their hands. */
export async function startEmployment(
    ctx: RequestContext,
    employmentId: string,
    input: { actualStartOn: string; expectedVersion: number },
): Promise<EmploymentDetail> {
    await assertErpHr(ctx, 'manage', 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const actualStartOn = requireDay(input.actualStartOn, 'actualStartOn');
    return runInTenantContext(ctx, (db) =>
        asHrRefusal(async () => {
            const now = new Date();
            await changeEmploymentInTx(db, ctx, employmentId, input.expectedVersion, true, async (e) => {
                if (isFinished(e.status)) throw finished();
                if (e.status === 'ACTIVE') throw new ConflictError('The start is already recorded.', { reason: 'ERP_HR_ALREADY_STARTED' });
                if (e.status === 'PREPARING' || !e.registeredStartOn) {
                    const blocker = await startBlockerInTx(db, ctx.tenantId, e.id);
                    throw new ConflictError('The person may not start yet. The register must accept the hire, and they must have a copy of its protocol.', {
                        reason: 'ERP_HR_START_BLOCKED', startBlocker: blocker,
                    });
                }
                if (actualStartOn < dateAsDay(e.registeredStartOn)) {
                    throw new ConflictError('The person may not start before the registered day.', { reason: 'ERP_HR_BEFORE_REGISTERED_START' });
                }
                if (actualStartOn > todayIn(e.timeZone, now)) {
                    throw badRequest('Record the start on or after the day it happens.', { reason: 'ERP_FIELD_INVALID', field: 'actualStartOn' });
                }
                if (e.endedOn && actualStartOn > dateAsDay(e.endedOn)) {
                    throw new ConflictError('The employment ends before that day.', { reason: 'ERP_HR_AFTER_END' });
                }
                // Payroll reads no day before the start, so leave taken then would leave the balance and be paid nowhere.
                const early = await db.erpAbsence.findFirst({
                    where: { tenantId: ctx.tenantId, employmentId: e.id, absenceKind: 'PAID_LEAVE', absenceStatus: { in: ['REQUESTED', 'APPROVED'] }, startsOn: { lt: dayAsDate(actualStartOn) } },
                    select: { id: true },
                });
                if (early) throw new ConflictError('Paid leave is recorded before that day. Settle it first.', { reason: 'ERP_HR_LEAVE_BEFORE_START' });
                await refuseApprovedMonthsInTx(db, ctx.tenantId, e.bookId, actualStartOn);
                return { data: { status: 'ACTIVE', actualStartOn: dayAsDate(actualStartOn) }, action: 'ERP_EMPLOYMENT_STARTED', details: { actualStartOn } };
            });
            // The register was told the agreed day: another one is owed a correcting record.
            const hire = await db.erpEmploymentEvent.findFirst({ where: { tenantId: ctx.tenantId, employmentId, eventKind: 'HIRE', status: 'REGISTERED' }, select: { id: true } });
            if (hire) await syncCorrectionOwedInTx(db, ctx.tenantId, { id: hire.id, today: todayIn((await readEmploymentInTx(db, ctx, employmentId)).timeZone, now) });
            return employmentDetailInTx(db, ctx, employmentId, now);
        }),
    );
}

/**
 * Record a termination: the event with its deadline, then the last day. The
 * Employee row is not touched, and no account is.
 */
export async function terminateEmployment(ctx: RequestContext, employmentId: string, input: TerminationInput): Promise<EmploymentDetail> {
    await assertErpHr(ctx, 'manage', 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const occurredOn = requireDay(input.occurredOn, 'occurredOn');
    const effectiveOn = requireDay(input.effectiveOn, 'effectiveOn');
    if (effectiveOn < occurredOn) {
        throw badRequest('The last day is on or after the day of the termination.', { reason: 'ERP_FIELD_INVALID', field: 'effectiveOn' });
    }
    const detail = await runInTenantContext(ctx, (db) =>
        asHrRefusal(async () => {
            const now = new Date();
            await changeEmploymentInTx(db, ctx, employmentId, input.expectedVersion, true, async (e) => {
                if (isFinished(e.status)) throw finished();
                if (e.status === 'PREPARING' && e.registeredStartOn === null) {
                    throw new ConflictError('The register has not accepted this employment. Cancel it instead.', { reason: 'ERP_HR_NOT_REGISTERED' });
                }
                if (e.endedOn) throw new ConflictError('A termination is already recorded.', { reason: 'ERP_HR_TERMINATION_RECORDED' });
                if (occurredOn > todayIn(e.timeZone, now)) {
                    throw badRequest('Record a termination on or after the day it happens.', { reason: 'ERP_FIELD_INVALID', field: 'occurredOn' });
                }
                const [first] = await readVersionsInTx(db, ctx.tenantId, e.id);
                const earliest = e.actualStartOn ? dateAsDay(e.actualStartOn) : (first?.signedOn ?? effectiveOn);
                if (effectiveOn < earliest) throw new ConflictError('The employment had not begun on that day.', { reason: 'ERP_HR_BEFORE_START' });
                await refuseTimeAfterInTx(db, ctx.tenantId, e.id, effectiveOn);
                await refuseApprovedMonthsInTx(db, ctx.tenantId, e.bookId, addCalendarDays(effectiveOn, 1));
                const shiftsVoided = await voidPlannedAfterInTx(db, ctx, e.id, effectiveOn, now);
                const event = await recordEmploymentEventInTx(db, ctx, {
                    employment: { id: e.id, employmentNumber: e.employmentNumber }, eventKind: 'TERMINATION', contractVersionId: null,
                    occurredOn, effectiveOn, terminationGround: input.terminationGround,
                });
                return { data: { endedOn: dayAsDate(effectiveOn) }, action: 'ERP_EMPLOYMENT_TERMINATION_RECORDED', details: { eventId: event.id, endedOn: effectiveOn, shiftsVoided } };
            });
            return employmentDetailInTx(db, ctx, employmentId, now);
        }),
    );
    await moduleTasksChanged(ctx);
    return detail;
}

/** Work or time away recorded past the last day is settled first; which of the two is not said. */
async function refuseTimeAfterInTx(db: PrismaTx, tenantId: string, employmentId: string, lastDay: string): Promise<void> {
    const after = { gt: dayAsDate(lastDay) };
    const worked = await db.erpShift.findFirst({
        where: { tenantId, employmentId, shiftKind: 'WORKED', shiftStatus: { not: 'VOIDED' }, workedOn: after },
        select: { id: true },
    });
    const away = await db.erpAbsence.findFirst({
        where: { tenantId, employmentId, absenceStatus: { in: ['REQUESTED', 'APPROVED'] }, endsOn: after },
        select: { id: true },
    });
    if (worked || away) throw new ConflictError('Time is recorded after that day. Settle it first.', { reason: 'ERP_HR_TIME_AFTER_END' });
}

/** Nobody is planned to work after their last day. */
async function voidPlannedAfterInTx(db: PrismaTx, ctx: RequestContext, employmentId: string, lastDay: string, now: Date): Promise<number> {
    const { count } = await db.erpShift.updateMany({
        where: { tenantId: ctx.tenantId, employmentId, shiftKind: 'PLANNED', shiftStatus: { not: 'VOIDED' }, workedOn: { gt: dayAsDate(lastDay) } },
        data: { shiftStatus: 'VOIDED', voidedByUserId: actorId(ctx), voidedAt: now, version: { increment: 1 } },
    });
    return count;
}

/** Close an employment once its last day has come. */
export async function endEmployment(ctx: RequestContext, employmentId: string, input: { expectedVersion: number }): Promise<EmploymentDetail> {
    await assertErpHr(ctx, 'manage', 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    return runInTenantContext(ctx, (db) =>
        asHrRefusal(async () => {
            const now = new Date();
            await changeEmploymentInTx(db, ctx, employmentId, input.expectedVersion, true, async (e) => {
                if (isFinished(e.status)) throw finished();
                if (!e.endedOn) throw new ConflictError('Record the termination first.', { reason: 'ERP_HR_TERMINATION_REQUIRED' });
                if (todayIn(e.timeZone, now) < dateAsDay(e.endedOn)) {
                    throw new ConflictError('The last day has not come yet.', { reason: 'ERP_HR_LAST_DAY_AHEAD' });
                }
                return { data: { status: 'ENDED' }, action: 'ERP_EMPLOYMENT_ENDED', details: { endedOn: dateAsDay(e.endedOn) } };
            });
            return employmentDetailInTx(db, ctx, employmentId, now);
        }),
    );
}

/** Link the person's own Inflect account, or unlink it with null. */
export async function linkEmploymentAccount(
    ctx: RequestContext,
    employmentId: string,
    input: { accountUserId: string | null; expectedVersion: number },
): Promise<EmploymentDetail> {
    await assertErpHr(ctx, 'manage', 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    await assertNotForSelf(ctx, { accountUserId: input.accountUserId }, employmentId);
    return runInTenantContext(ctx, (db) =>
        asHrRefusal(async () => {
            await changeEmploymentInTx(db, ctx, employmentId, input.expectedVersion, false, async (e) => {
                const { accountUserId } = input;
                if (accountUserId === e.accountUserId) return null;
                if (accountUserId !== null) {
                    if (isFinished(e.status)) throw finished();
                    if (e.restrictedAt) throw new ConflictError('A restricted employment is linked to no account.', { reason: 'ERP_HR_RESTRICTED' });
                    await lockAccountsInTx(db, ctx.tenantId);
                    await assertAccountFreeInTx(db, ctx.tenantId, accountUserId, e.id);
                }
                return { data: { accountUserId }, action: 'ERP_EMPLOYMENT_ACCOUNT_LINKED', details: { accountUserId } };
            });
            return employmentDetailInTx(db, ctx, employmentId, new Date());
        }),
    );
}

/**
 * Restrict an employment for good: from now on only a payroll reader opens
 * it, so whoever restricts one without that key is told no more than that.
 */
export async function restrictEmployment(
    ctx: RequestContext,
    employmentId: string,
    input: { expectedVersion: number },
): Promise<EmploymentDetail | { id: string; restricted: true }> {
    await assertErpHr(ctx, 'manage', 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const result = await runInTenantContext(ctx, (db) =>
        asHrRefusal(async () => {
            const now = new Date();
            await changeEmploymentInTx(db, ctx, employmentId, input.expectedVersion, false, async (e) => {
                if (e.restrictedAt) throw new ConflictError('This employment is already restricted.', { reason: 'ERP_HR_RESTRICTED' });
                return {
                    data: { restrictedAt: now, restrictionBasis: 'HR_REQUEST', restrictedByUserId: actorId(ctx), accountUserId: null },
                    action: 'ERP_EMPLOYMENT_RESTRICTED', details: { basis: 'HR_REQUEST' },
                };
            });
            await restrictStepsInTx(db, ctx, employmentId);
            return holdsPayrollView(ctx) ? employmentDetailInTx(db, ctx, employmentId, now) : { id: employmentId, restricted: true as const };
        }),
    );
    await moduleTasksChanged(ctx);
    return result;
}
