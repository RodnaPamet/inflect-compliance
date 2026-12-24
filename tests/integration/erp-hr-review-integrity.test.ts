/**
 * Inflect Business P22 review: CORRECTNESS UNDER TROUBLE. The employment
 * records driven through retries, double clicks, races, backdated changes and
 * paused work, against the real database with row-level security live.
 *
 * Expected figures are counted here from the calendar and the acts made, never
 * read back from the code under test.
 */
import { Role, type PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { isValidEgn } from '@/lib/erp/hr/identifiers';
import type { ContractTermsInput, EmploymentCreateInput } from '@/lib/erp/hr/wire';
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, todayPlus, type EmployInput, type HrWorkspace } from '../helpers/erp-hr-fixtures';

const brake = { handoff: true, approval: true, reminders: true };
jest.mock('@/lib/erp/hr/brakes', () => ({
    get ERP_EMPLOYMENT_HANDOFF_ACTIVE() {
        return brake.handoff;
    },
    get ERP_TIME_APPROVAL_ACTIVE() {
        return brake.approval;
    },
}));
jest.mock('@/lib/tasks/reminder-brake', () => ({
    get TASK_REMINDER_DISPATCH_ACTIVE() {
        return brake.reminders;
    },
}));

import { dispatchTaskReminders } from '@/app-layer/jobs/task-reminder-dispatch';
import { cancelAbsence, decideAbsence, listAbsences, recordAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { changeContract, readPay } from '@/app-layer/usecases/erp/hr/contracts';
import { registeredHiresInTx } from '@/app-layer/usecases/erp/hr/event-views';
import { cancelEmployment, createEmployment, endEmployment, getEmployment, linkEmploymentAccount, restrictEmployment, startEmployment, terminateEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { cancelEmploymentEvent, cancelOpenEventsInTx, escalateEmploymentEvent, listEmploymentEvents } from '@/app-layer/usecases/erp/hr/events';
import { readLeaveBalance, recordOpeningLeave } from '@/app-layer/usecases/erp/hr/leave';
import { readLeaveLedgerInTx } from '@/app-layer/usecases/erp/hr/leave-ledger';
import { approveTimeMonth, getTimeMonth, listTimeMonths, readApprovedTimeForPayroll, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { lockEmploymentInTx } from '@/app-layer/usecases/erp/hr/records';
import { approveShifts, planShifts, recordShift, voidShift, type RecordShiftInput } from '@/app-layer/usecases/erp/hr/shifts';
import { readStatutory } from '@/app-layer/usecases/erp/hr/statutory';
import { listHrSteps } from '@/app-layer/usecases/erp/hr/steps';
import { approveSubmission, prepareSubmission, readSubmissionPayload, stepSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { readTimeEmploymentsInTx } from '@/app-layer/usecases/erp/hr/time-employments';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(270_000);

const TODAY = todayPlus(0);
const NOVEMBER = '2026-11';
const MONDAY = '2026-11-02';
// A list of months ends today and is 12 long unless asked, so it would leave November 2026 behind.
const EVERY_MONTH = { limit: 100 };

const sleep = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

const reasonOf = async (p: Promise<unknown>): Promise<string> => {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; message?: string; details?: { reason?: string } };
        return e.details?.reason ?? `no reason (${e.status ?? 'raw'}): ${e.message}`;
    }
    return 'accepted';
};
const count = (of: readonly string[]): Record<string, number> => of.reduce<Record<string, number>>((n, x) => ({ ...n, [x]: (n[x] ?? 0) + 1 }), {});
const days = (from: string, to: string): string[] => {
    const all: string[] = [];
    for (let d = from; d <= to; d = addCalendarDays(d, 1)) all.push(d);
    return all;
};
const workingDays = (from: string, to: string) => days(from, to).filter(isWorkingDay);

interface Scene {
    ws: HrWorkspace;
    hr: RequestContext;
    second: RequestContext;
    /** Holds the payroll key beside HR's. */
    payroll: RequestContext;
}
const open: HrWorkspace[] = [];
async function scene(label: string): Promise<Scene> {
    const ws = await openHrWorkspace(prisma, label);
    open.push(ws);
    return {
        ws,
        hr: await ws.ctxOf(await ws.addMember('hr', Role.ADMIN)),
        second: await ws.ctxOf(await ws.addMember('second', Role.ADMIN)),
        payroll: await ws.ctxOf(await ws.addMember('payroll', Role.ADMIN, ['erp.payroll_view'])),
    };
}
async function employ(s: Scene, startOn: string, over: Partial<EmployInput> = {}) {
    return s.ws.employ({ employeeId: await s.ws.addEmployee(`Person ${randomUUID().slice(0, 6)}`), startOn, ...over });
}

const shift = (employmentId: string, workedOn: string, over: Partial<RecordShiftInput> = {}): RecordShiftInput => ({
    employmentId, workedOn, shiftKind: 'WORKED', startMinute: 540, endMinute: 1080, breakMinutes: 60, commandId: randomUUID(), ...over,
});
async function work(s: Scene, employmentId: string, on: readonly string[]): Promise<void> {
    const ids: string[] = [];
    for (const day of on) ids.push((await recordShift(s.hr, shift(employmentId, day))).id);
    for (let at = 0; at < ids.length; at += 50) {
        const { items } = await approveShifts(s.second, { shiftIds: ids.slice(at, at + 50) });
        expect(items.map((i) => i.outcome)).toEqual(items.map(() => 'APPROVED'));
    }
}
const leaveOf = (employmentId: string, startsOn: string, endsOn: string, commandId: string = randomUUID()) =>
    ({ employmentId, absenceKind: 'PAID_LEAVE' as const, startsOn, endsOn, commandId });
async function approvedLeave(s: Scene, employmentId: string, from: string, to: string) {
    const a = await recordAbsence(s.hr, leaveOf(employmentId, from, to));
    return decideAbsence(s.second, a.id, { approve: true, expectedVersion: a.version });
}
const approveAsPreviewed = async (ctx: RequestContext, period = NOVEMBER) => {
    const m = await getTimeMonth(ctx, period);
    return approveTimeMonth(ctx, period, { expectedRevision: m.revision, contentHash: m.contentHash ?? '' });
};
const reopen = async (ctx: RequestContext, period = NOVEMBER) => {
    const last = await prisma.erpTimeMonthApproval.findFirstOrThrow({ where: { tenantId: ctx.tenantId, periodCode: period }, orderBy: { revision: 'desc' } });
    return reopenTimeMonth(ctx, period, { expectedVersion: last.version, reopenCause: 'LATE_TIME_ENTRY' });
};
const paid = async (s: Scene, period = NOVEMBER) => {
    const { lines, revision } = await readApprovedTimeForPayroll(s.payroll, { bookId: s.ws.bookId, periodCode: period });
    return { revision, lines: lines.map((l) => [l.payCode, l.minutes, l.days, l.adjustedMinutes, l.adjustedDays]) };
};

const FIXTURE_TERMS: Omit<ContractTermsInput, 'signedOn' | 'effectiveFrom'> = {
    positionTitle: 'Accountant', occupationCode: '24112001', contractBasis: 'INDEFINITE', workDays: [1, 2, 3, 4, 5],
    dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20,
};
async function change(ctx: RequestContext, employmentId: string, terms: Partial<ContractTermsInput> & { signedOn: string; effectiveFrom: string }, corrects?: string, commandId: string = randomUUID()) {
    const e = await getEmployment(ctx, employmentId);
    return changeContract(ctx, employmentId, {
        changeKind: corrects ? 'CORRECTION' : 'AMENDMENT', ...(corrects ? { correctsVersionId: corrects } : {}),
        terms: { ...FIXTURE_TERMS, ...terms }, expectedVersion: e.version, commandId,
    });
}

afterAll(async () => {
    for (const ws of open.reverse()) await ws.cleanup();
    await prisma.$disconnect();
});
afterEach(() => {
    brake.handoff = true;
    brake.approval = true;
    brake.reminders = true;
});

describe('a contract changed after time was counted under it', () => {
    const lineOf = async (s: Scene, code: string) => {
        const l = (await getTimeMonth(s.second, NOVEMBER)).lines.find((x) => x.payCode === code);
        return l ? [l.minutes, l.days] : [0, 0];
    };

    it('pays overtime by the contract in force, not by the one a correction replaced', async () => {
        const s = await scene('stale-ot');
        const e = await employ(s, '2026-11-30');
        await work(s, e.id, ['2026-11-30']);
        // The contract always said four hours a day; it was typed as eight.
        const corrected = { signedOn: '2026-11-27', effectiveFrom: '2026-11-30', dailyMinutes: 240 };
        expect(await reasonOf(change(s.hr, e.id, corrected, e.contractVersionId))).toBe('ERP_HR_TIME_COUNTED');
        // A change that leaves the counted time as it is goes through.
        expect(await reasonOf(change(s.hr, e.id, { ...corrected, dailyMinutes: 480, startMinute: 600 }, e.contractVersionId))).toBe('accepted');
        const live = (await getEmployment(s.hr, e.id)).contracts.find((c) => c.changeKind === 'CORRECTION');
        const recorded = await prisma.erpShift.findFirstOrThrow({ where: { employmentId: e.id } });
        await voidShift(s.hr, recorded.id, { expectedVersion: recorded.version });
        expect(await reasonOf(change(s.hr, e.id, corrected, live?.id))).toBe('accepted');
        await work(s, e.id, ['2026-11-30']);
        expect([await lineOf(s, 'REGULAR'), await lineOf(s, 'OVERTIME')]).toEqual([[240, 1], [240, 0]]);
        expect((await getTimeMonth(s.second, NOVEMBER)).blockers).toEqual([]);
    });

    it('keeps the leave balance and the leave days payroll reads the same', async () => {
        const s = await scene('stale-leave');
        const e = await employ(s, '2026-08-03', { annualLeaveDays: 30 });
        const leave = await approvedLeave(s, e.id, '2026-11-09', '2026-11-13');
        const fourDays = { signedOn: '2026-11-04', effectiveFrom: '2026-11-04', workDays: [1, 2, 3, 4], annualLeaveDays: 30 };
        const first = await reasonOf(change(s.hr, e.id, fourDays));
        const both = async () => ({ payroll: (await lineOf(s, 'ABSENCE'))[1], balance: (await readLeaveBalance(s.hr, e.id)).taken });
        expect({ first, ...(await both()) }).toEqual({ first: 'ERP_HR_TIME_COUNTED', payroll: 5, balance: 5 });
        await cancelAbsence(s.hr, leave.id, { expectedVersion: leave.version });
        expect(await reasonOf(change(s.hr, e.id, fourDays))).toBe('accepted');
        await approvedLeave(s, e.id, '2026-11-09', '2026-11-13');
        expect(await both()).toEqual({ payroll: 4, balance: 4 });
    });

    it('takes no paid leave from the balance for days before the person started', async () => {
        const s = await scene('leave-first');
        const e = await employ(s, MONDAY, { until: 'READY_TO_START' });
        const leave = await approvedLeave(s, e.id, MONDAY, '2026-11-03');
        const start = async (actualStartOn: string) =>
            reasonOf(startEmployment(s.hr, e.id, { actualStartOn, expectedVersion: (await getEmployment(s.hr, e.id)).version }));
        expect(await start('2026-11-09')).toBe('ERP_HR_LEAVE_BEFORE_START');
        await cancelAbsence(s.hr, leave.id, { expectedVersion: leave.version });
        expect(await start('2026-11-09')).toBe('accepted');
        expect((await readLeaveBalance(s.hr, e.id)).taken).toBe(0);
    });
});

let serial = 0;
/** A made-up ЕГН with a right check digit. */
function egnOf(n: number): string {
    const base = `880214${String(n).padStart(3, '0')}`;
    return Array.from({ length: 10 }, (_, c) => `${base}${c}`).find(isValidEgn) ?? '';
}
async function hireInput(s: Scene, terms: Partial<ContractTermsInput> = {}): Promise<EmploymentCreateInput> {
    serial += 1;
    return {
        bookId: s.ws.bookId, employeeId: await s.ws.addEmployee(`Hire ${serial}`), profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: `create-${randomUUID()}`,
        contract: { ...FIXTURE_TERMS, signedOn: TODAY, effectiveFrom: TODAY, baseSalary: '1850.00', ...terms },
        statutory: { statutoryName: `Синтетична Персона ${serial}`, identifierKind: 'EGN', personalIdentifier: egnOf(serial) },
    };
}
const hire = async (s: Scene, terms: Partial<ContractTermsInput> = {}) => createEmployment(s.payroll, await hireInput(s, terms));

type EventView = Awaited<ReturnType<typeof prepareSubmission>>;
type Step = Parameters<typeof stepSubmission>[2] extends infer I ? (I extends unknown ? Omit<I, 'expectedVersion'> : never) : never;
const last = (e: EventView) => e.submissions[e.submissions.length - 1];
const step = (ctx: RequestContext, e: EventView, input: Step) =>
    stepSubmission(ctx, last(e).id, { ...input, expectedVersion: last(e).version } as Parameters<typeof stepSubmission>[2]);
const protocol = (n: number | string, on = TODAY) => ({ protocolReference: `PR-H3-${n}`, protocolOn: on, protocolSha256: 'a1'.repeat(32) });

/** The stages of an ordinary record, each handed to the caller once it is reached. */
async function file(s: Scene, eventId: string, authorityId: string, reached: (stage: string, e: EventView) => Promise<void> = async () => undefined, until = 'RECEIVED'): Promise<EventView> {
    let e = await prepareSubmission(s.hr, eventId);
    const acts: Array<[string, () => Promise<EventView>]> = [
        ['VALIDATED', () => step(s.hr, e, { step: 'VALIDATE' })],
        ['APPROVED', () => approveSubmission(s.second, last(e).id, { expectedVersion: last(e).version })],
        ['READY', () => step(s.hr, e, { step: 'HAND_OFF', authorityId })],
        ['RECEIVED', () => step(s.hr, e, { step: 'RECEIPT', portalReference: `IN-${randomUUID().slice(0, 8)}`, receivedOn: TODAY })],
    ];
    await reached('DRAFT', e);
    for (const [stage, act] of acts) {
        e = await act();
        expect(last(e).status).toBe(stage);
        await reached(stage, e);
        if (stage === until) break;
    }
    return e;
}

describe('the release gate of a hire', () => {
    it('opens no path to work before the accepted protocol and the employee copy are both held', async () => {
        const s = await scene('gate');
        const authorityId = await s.ws.addAuthority();
        const made = await hire(s);
        const seen: Record<string, Record<string, string>> = {};
        const blocked = async (stage: string) => {
            const now = await getEmployment(s.hr, made.id);
            const sql = async (p: Promise<unknown>) => (await reasonOf(p)).startsWith('accepted') ? 'accepted' : 'refused';
            const tried = {
                start: await reasonOf(startEmployment(s.hr, made.id, { actualStartOn: TODAY, expectedVersion: now.version })),
                worked: await reasonOf(recordShift(s.hr, shift(made.id, TODAY, { startMinute: 0, endMinute: 60, breakMinutes: 0 }))),
                planned: await reasonOf(recordShift(s.hr, shift(made.id, todayPlus(8), { shiftKind: 'PLANNED' }))),
                leave: await reasonOf(recordAbsence(s.hr, leaveOf(made.id, todayPlus(8), todayPlus(8)))),
                sickness: await reasonOf(recordAbsence(s.hr, { ...leaveOf(made.id, TODAY, TODAY), absenceKind: 'SICKNESS' })),
                terminate: await reasonOf(terminateEmployment(s.hr, made.id, { occurredOn: TODAY, effectiveOn: TODAY, terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: now.version })),
                // The database holds the same line for a writer that skips the usecase.
                statusBySql: await sql(prisma.erpEmployment.update({ where: { id: made.id }, data: { status: 'ACTIVE', actualStartOn: asDate(TODAY), version: { increment: 1 } } })),
            };
            expect(now.startBlocker).not.toBeNull();
            seen[stage] = tried;
        };
        await blocked('SIGNED');
        let e = await file(s, made.events[0].id, authorityId, (stage) => blocked(stage));
        e = await step(s.hr, e, { step: 'AWAIT_EVIDENCE' });
        await blocked('AWAITING_EVIDENCE');
        e = await step(s.hr, e, { step: 'ACCEPTED', ...protocol('gate') });
        await blocked('ACCEPTED');
        // From here the employment is registered, so ending it is an act of its own (below).
        expect(seen.ACCEPTED.terminate).toBe('accepted');
        delete seen.ACCEPTED.terminate;
        await cancelEmploymentEvent(s.hr, (await prisma.erpEmploymentEvent.findFirstOrThrow({ where: { employmentId: made.id, eventKind: 'TERMINATION' } })).id, { expectedVersion: 1 });
        expect(Object.keys(seen)).toEqual(['SIGNED', 'DRAFT', 'VALIDATED', 'APPROVED', 'READY', 'RECEIVED', 'AWAITING_EVIDENCE', 'ACCEPTED']);
        for (const [stage, tried] of Object.entries(seen)) {
            expect({ stage, start: tried.start, passed: Object.entries(tried).filter(([, r]) => r === 'accepted' || r.startsWith('no reason')) }).toEqual({ stage, start: 'ERP_HR_START_BLOCKED', passed: [] });
        }
        await step(s.hr, e, { step: 'EMPLOYEE_COPY', employeeCopyOn: TODAY });
        const ready = await getEmployment(s.hr, made.id);
        expect([ready.status, ready.startBlocker]).toEqual(['READY_TO_START', null]);
        expect((await startEmployment(s.hr, made.id, { actualStartOn: TODAY, expectedVersion: ready.version })).status).toBe('ACTIVE');
        const read = await runInTenantContext(s.hr, (db) => registeredHiresInTx(db, s.ws.tenantId, [made.id]));
        expect([...read]).toEqual([made.id]);
    });

    it('keeps every settled record as it was through a remediation and a correction', async () => {
        const s = await scene('keep');
        const authorityId = await s.ws.addAuthority();
        const made = await hire(s, { effectiveFrom: todayPlus(6) });
        const rowOf = (id: string) => prisma.$queryRawUnsafe<Array<{ row: string }>>('SELECT to_jsonb(t)::text AS row FROM "ErpEmploymentSubmission" t WHERE "id" = $1', id).then((r) => r[0].row);
        const eventId = made.events[0].id;

        const refused = await step(s.hr, await file(s, eventId, authorityId), { step: 'REJECTED', ...protocol('keep-1'), outcomeCode: 'CONTRACT_DATA_INVALID', registerRefusalText: 'Synthetic refusal' });
        const first = last(refused);
        const firstRow = await rowOf(first.id);
        // The answer to a refusal counts from its protocol.
        const clock = days(todayPlus(3), todayPlus(12)).find(isWorkingDay);
        expect(first.remediateBy).toBe(clock);

        const corrected = await change(s.hr, made.id, { signedOn: TODAY, effectiveFrom: todayPlus(6), positionTitle: 'Senior accountant' }, made.contracts[0].id);
        const answered = await file(s, eventId, authorityId);
        expect([last(answered).submissionKind, last(answered).submitBy, last(answered).correctsAttempt]).toEqual(['REMEDIATION', clock, 1]);
        const accepted = await step(s.hr, answered, { step: 'ACCEPTED', ...protocol('keep-2') });
        const second = last(accepted);
        const secondRow = await rowOf(second.id);
        expect(await rowOf(first.id)).toBe(firstRow);

        const live = corrected.contracts.find((c) => !c.corrected);
        await change(s.hr, made.id, { signedOn: TODAY, effectiveFrom: todayPlus(6), positionTitle: 'Chief accountant' }, live?.id);
        const third = await step(s.hr, await file(s, eventId, authorityId), { step: 'REJECTED', ...protocol('keep-3'), outcomeCode: 'OTHER' });
        expect(last(third).submissionKind).toBe('CORRECTION');
        // A refused correction leaves the accepted record standing.
        expect((await getEmployment(s.hr, made.id)).startBlocker).toBe('NO_EMPLOYEE_COPY');
        expect([await rowOf(first.id), await rowOf(second.id)]).toEqual([firstRow, secondRow]);
        // What was filed first still reads as it was filed.
        const payload = JSON.stringify(await readSubmissionPayload(s.payroll, first.id));
        expect(payload).toContain('Accountant');
        expect(payload).not.toContain('Senior accountant');
    });

    it('takes no acceptance on the protocol that refused the record before it', async () => {
        const s = await scene('same-protocol');
        const authorityId = await s.ws.addAuthority();
        const made = await hire(s, { effectiveFrom: todayPlus(6) });
        await step(s.hr, await file(s, made.events[0].id, authorityId), { step: 'REJECTED', ...protocol('twice'), outcomeCode: 'OTHER' });
        const answered = await file(s, made.events[0].id, authorityId);
        expect(await reasonOf(step(s.hr, answered, { step: 'ACCEPTED', ...protocol('twice') }))).toBe('ERP_HR_PROTOCOL_USED');
        expect(await reasonOf(step(s.hr, answered, { step: 'ACCEPTED', ...protocol('once') }))).toBe('accepted');
    });

    it('starts no directory action and touches no account when a termination is recorded', async () => {
        const s = await scene('leaver');
        const accountUserId = await s.ws.addMember('leaver', Role.EDITOR);
        const e = await employ(s, MONDAY, { accountUserId });
        const t = { tenantId: s.ws.tenantId };
        const around = async () => ({
            journal: await prisma.identityWriteJournal.count({ where: t }),
            passes: await prisma.integrationExecution.count({ where: t }),
            automations: await prisma.automationExecution.count({ where: t }),
            outbox: await prisma.moduleOutboxEvent.count({ where: t }),
            mail: await prisma.notificationOutbox.count({ where: t }),
            membership: await prisma.tenantMembership.findFirstOrThrow({ where: { ...t, userId: accountUserId } }),
            user: await prisma.user.findUniqueOrThrow({ where: { id: accountUserId } }),
            directory: await prisma.employee.findMany({ where: t, take: 10 }),
        });
        const before = await around();
        const now = await getEmployment(s.hr, e.id);
        await terminateEmployment(s.hr, e.id, { occurredOn: TODAY, effectiveOn: TODAY, terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: now.version });
        const ended = await endEmployment(s.hr, e.id, { expectedVersion: (await getEmployment(s.hr, e.id)).version });
        expect(ended.status).toBe('ENDED');
        expect(await around()).toEqual(before);
        expect((await listHrSteps(s.hr, e.id)).map((x) => x.step)).toEqual(expect.arrayContaining(['REGISTER_RECORD', 'ACCESS_REVIEW']));
    });
});

describe('the register rules', () => {
    it('takes a missed first record only after an escalation, and files under a live mandate of the right service only', async () => {
        const s = await scene('mandate');
        const made = await hire(s, { signedOn: '2026-12-01', effectiveFrom: todayPlus(6) });
        const [event] = made.events;
        expect(event.submitBy).toBe('2026-12-04');
        expect(await reasonOf(prepareSubmission(s.hr, event.id))).toBe('ERP_HR_ESCALATION_REQUIRED');
        await escalateEmploymentEvent(s.hr, event.id, { escalationReference: 'GIT-2026-1', expectedVersion: event.version });
        const live = await s.ws.addAuthority();
        const dead = await prisma.erpNapAuthority.findUniqueOrThrow({ where: { id: live } });
        const variant = async (over: object, until: object = {}) => {
            const { id: _id, version: _v, createdAt: _c, updatedAt: _u, ...rest } = dead;
            const made2 = await prisma.erpNapAuthority.create({
                data: { ...rest, status: 'REQUESTED', activatedAt: null, activatedByUserId: null, activationCodeHash: 'b'.repeat(64), activationCodeExpiresAt: new Date(Date.now() + 60_000), ...over } as never,
            });
            await prisma.erpNapAuthority.update({ where: { id: made2.id }, data: { status: 'ACTIVE', activationCodeHash: null, activationCodeExpiresAt: null, activatedByUserId: dead.activatedByUserId, activatedAt: new Date(), version: 2, ...until } });
            return made2.id;
        };
        const e = await file(s, event.id, live, undefined, 'APPROVED');
        const under = (authorityId: string) => reasonOf(step(s.hr, e, { step: 'HAND_OFF', authorityId }));
        const revoked = await variant({});
        await prisma.erpNapAuthority.update({ where: { id: revoked }, data: { status: 'REVOKED', revokedAt: new Date(), revokedByUserId: dead.activatedByUserId, revocationCode: 'WITHDRAWN', version: 3 } });
        expect({
            absent: await under(randomUUID()),
            expired: await under(await variant({ validFrom: asDate(todayPlus(-30)), validTo: asDate(todayPlus(-2)) })),
            notYet: await under(await variant({ validFrom: asDate(todayPlus(2)) })),
            service: await under(await variant({ services: ['VAT_RETURN'] })),
            revoked: await under(revoked),
        }).toEqual({
            absent: 'no reason (404): Authority not found.', expired: 'ERP_NAP_AUTHORITY_EXPIRED',
            notYet: 'ERP_NAP_AUTHORITY_NOT_YET_VALID', service: 'ERP_NAP_AUTHORITY_SERVICE', revoked: 'ERP_NAP_AUTHORITY_REVOKED',
        });
        expect(await under(live)).toBe('accepted');
    });

    it('takes one step when several people take it at once, and one of two different ones', async () => {
        const s = await scene('two-step');
        const authorityId = await s.ws.addAuthority();
        const made = await hire(s, { effectiveFrom: todayPlus(6) });
        const prepared = await Promise.all(Array.from({ length: 10 }, (_, i) => reasonOf(prepareSubmission(i % 2 ? s.hr : s.payroll, made.events[0].id))));
        expect(count(prepared).accepted).toBe(1);
        const [event] = (await getEmployment(s.hr, made.id)).events;
        expect(event.submissions).toHaveLength(1);
        let e = await step(s.hr, event, { step: 'VALIDATE' });
        const approvals = await Promise.all(Array.from({ length: 10 }, () => reasonOf(approveSubmission(s.second, last(e).id, { expectedVersion: last(e).version }))));
        expect(approvals.filter((r) => r.startsWith('no reason'))).toEqual([]);
        e = await step(s.hr, (await getEmployment(s.hr, made.id)).events[0], { step: 'HAND_OFF', authorityId });
        const both = await Promise.all([
            reasonOf(step(s.hr, e, { step: 'RECEIPT', portalReference: 'IN-1', receivedOn: TODAY })),
            reasonOf(step(s.second, e, { step: 'UNKNOWN' })),
            reasonOf(step(s.payroll, e, { step: 'CANCEL', outcomeCode: 'NOT_SENT' })),
        ]);
        expect(count(both)).toEqual({ accepted: 1, ERP_STALE_VERSION: 2 });
        const row = await prisma.erpEmploymentSubmission.findUniqueOrThrow({ where: { id: last(e).id } });
        expect(row.version).toBe(5);
    });

    it('blocks another record while a result is unknown, and settles it one way', async () => {
        const s = await scene('unknown');
        const authorityId = await s.ws.addAuthority();
        const made = await hire(s, { effectiveFrom: todayPlus(6) });
        const handed = await file(s, made.events[0].id, authorityId, undefined, 'READY');
        const lost = await step(s.hr, handed, { step: 'UNKNOWN' });
        expect(await reasonOf(prepareSubmission(s.hr, made.events[0].id))).toBe('ERP_HR_RECORD_UNDER_WAY');
        expect(await reasonOf(step(s.hr, lost, { step: 'CANCEL', outcomeCode: 'PREPARED_WRONG' }))).toBe('ERP_HR_CANCEL_CODE');
        expect(await reasonOf(step(s.hr, lost, { step: 'ACCEPTED', ...protocol('unknown') }))).toBe('ERP_HR_SUBMISSION_STEP');
        expect(await reasonOf(cancelEmployment(s.hr, made.id, { expectedVersion: (await getEmployment(s.hr, made.id)).version }))).toBe('ERP_HR_RECORD_UNDER_WAY');
        const found = await step(s.hr, lost, { step: 'RECEIPT', portalReference: 'IN-FOUND', receivedOn: TODAY });
        expect(last(found).status).toBe('RECEIVED');
        expect(await prisma.erpEmploymentSubmission.count({ where: { employmentId: made.id } })).toBe(1);
    });
});

describe('withdrawing an employment and its events', () => {
    it('withdraws every open event with the employment, or nothing while a record is under way', async () => {
        const s = await scene('withdraw');
        const authorityId = await s.ws.addAuthority();
        const made = await hire(s, { effectiveFrom: todayPlus(6) });
        await change(s.hr, made.id, { signedOn: TODAY, effectiveFrom: todayPlus(20), dailyMinutes: 360 });
        const refused = await step(s.hr, await file(s, made.events[0].id, authorityId), { step: 'REJECTED', ...protocol('wd'), outcomeCode: 'OTHER' });
        const again = await prepareSubmission(s.hr, refused.id);
        const cancel = async () => cancelEmployment(s.hr, made.id, { expectedVersion: (await getEmployment(s.hr, made.id)).version });
        const events = () => prisma.erpEmploymentEvent.findMany({ where: { employmentId: made.id }, orderBy: { eventKind: 'asc' }, select: { eventKind: true, status: true }, take: 10 });
        const openSteps = async () => (await listHrSteps(s.hr, made.id)).filter((x) => !x.done).length;
        expect(await openSteps()).toBeGreaterThan(0);
        expect(await reasonOf(cancel())).toBe('ERP_HR_RECORD_UNDER_WAY');
        expect((await events()).map((x) => x.status)).toEqual(['OPEN', 'OPEN']);
        await step(s.hr, again, { step: 'CANCEL', outcomeCode: 'PREPARED_WRONG' });
        expect((await cancel()).status).toBe('CANCELLED');
        expect((await events()).map((x) => x.status)).toEqual(['CANCELLED', 'CANCELLED']);
        expect(await openSteps()).toBe(0);
        // Nothing left: the same act alone changes nothing and does not fail.
        const audits = () => prisma.auditLog.count({ where: { tenantId: s.ws.tenantId, action: 'ERP_EMPLOYMENT_EVENT_CANCELLED' } });
        expect(await audits()).toBe(2);
        await runInTenantContext(s.hr, async (db) => {
            await lockEmploymentInTx(db, s.ws.tenantId, made.id);
            await cancelOpenEventsInTx(db, s.hr, made.id);
        });
        expect(await audits()).toBe(2);
        // The refused record is evidence and stays.
        expect(await prisma.erpEmploymentSubmission.count({ where: { employmentId: made.id, status: 'REJECTED' } })).toBe(1);
    });
});

describe('an amendment nobody registered, and one corrected after it was', () => {
    /** The event as the register lists it. */
    const eventOf = async (s: Scene, eventId: string) => {
        const { items } = await listEmploymentEvents(s.hr, { limit: 100 });
        const event = items.find((x) => x.id === eventId);
        if (!event) throw new Error('the event is not listed');
        return event;
    };

    it('is withdrawn only once the contract says again what it said before', async () => {
        const s = await scene('undo');
        const e = await employ(s, '2026-08-03');
        const amended = await change(s.hr, e.id, { signedOn: '2026-12-01', effectiveFrom: '2026-12-01', positionTitle: 'Bookkeeper' });
        const event = amended.events.find((x) => x.eventKind === 'AMENDMENT');
        const version = amended.contracts.find((c) => c.changeKind === 'AMENDMENT');
        if (!event || !version) throw new Error('no amendment');
        const discard = async () => reasonOf(cancelEmploymentEvent(s.hr, event.id, { expectedVersion: (await eventOf(s, event.id)).version }));

        // Withdrawing it now would leave terms in force that the register never saw.
        expect([await discard(), (await eventOf(s, event.id)).can.cancel]).toEqual(['ERP_HR_AMENDMENT_STANDS', false]);
        const back = await change(s.hr, e.id, { signedOn: '2026-12-01', effectiveFrom: '2026-12-01' }, version.id);
        expect((await eventOf(s, event.id)).can.cancel).toBe(true);
        expect(await discard()).toBe('accepted');
        // What was withdrawn is corrected no further: that would bring it back unseen.
        const live = back.contracts.find((c) => c.changeKind === 'CORRECTION');
        expect(await reasonOf(change(s.hr, e.id, { signedOn: '2026-12-01', effectiveFrom: '2026-12-01', dailyMinutes: 240 }, live?.id))).toBe('ERP_HR_AMENDMENT_WITHDRAWN');
        expect((await getEmployment(s.hr, e.id)).contracts.filter((c) => !c.corrected).map((c) => c.positionTitle)).toEqual(['Accountant', 'Accountant']);
    });

    it('owes the register a correcting record until the contract and the accepted record agree', async () => {
        const s = await scene('owed');
        const authorityId = await s.ws.addAuthority();
        const made = await hire(s, { effectiveFrom: todayPlus(6) });
        const eventId = made.events[0].id;
        await step(s.hr, await file(s, eventId, authorityId), { step: 'ACCEPTED', ...protocol('owed-1') });
        const clock = days(todayPlus(3), todayPlus(12)).find(isWorkingDay);
        const correctTo = async (positionTitle: string, over: Partial<ContractTermsInput> = {}) => {
            const live = (await getEmployment(s.hr, made.id)).contracts.find((c) => !c.corrected);
            await change(s.hr, made.id, { signedOn: TODAY, effectiveFrom: todayPlus(6), positionTitle, ...over }, live?.id);
            return (await eventOf(s, eventId)).correctBy;
        };
        expect((await eventOf(s, eventId)).correctBy).toBeNull();
        // The break is attendance's own and is in no record.
        expect(await correctTo('Accountant', { breakMinutes: 30 })).toBeNull();
        expect(await correctTo('Senior accountant')).toBe(clock);
        expect(await correctTo('Accountant')).toBeNull();
        expect(await correctTo('Chief accountant')).toBe(clock);

        const sent = await file(s, eventId, authorityId);
        expect([last(sent).submissionKind, last(sent).submitBy]).toEqual(['CORRECTION', clock]);
        const refused = await step(s.hr, sent, { step: 'REJECTED', ...protocol('owed-2'), outcomeCode: 'OTHER' });
        expect(refused.correctBy).toBe(clock);
        const accepted = await step(s.hr, await file(s, eventId, authorityId), { step: 'ACCEPTED', ...protocol('owed-3') });
        expect([accepted.status, accepted.correctBy]).toEqual(['REGISTERED', null]);
    });

    it('is listed as late once the day for the correcting record has passed', async () => {
        const s = await scene('owed-late');
        const e = await employ(s, '2026-08-03');
        const [event] = (await getEmployment(s.hr, e.id)).events;
        const late = async () => (await listEmploymentEvents(s.hr, { deadline: 'LATE', limit: 100 })).items.map((x) => x.id);
        expect(await late()).toEqual([]);
        await prisma.erpEmploymentEvent.update({ where: { id: event.id }, data: { correctBy: asDate(todayPlus(-1)), version: { increment: 1 } } });
        expect(await late()).toEqual([event.id]);
        // Only a registered event can owe one.
        const open = await change(s.hr, e.id, { signedOn: '2026-12-01', effectiveFrom: '2026-12-01', dailyMinutes: 240 });
        const amendment = open.events.find((x) => x.eventKind === 'AMENDMENT');
        await expect(prisma.erpEmploymentEvent.update({ where: { id: amendment?.id }, data: { correctBy: asDate(TODAY), version: { increment: 1 } } })).rejects.toThrow();
    });
});

describe('paid leave, once', () => {
    it('leaves the balance and reaches payroll once through retries, races, a change of mind and a reopened month', async () => {
        const s = await scene('leave-once');
        const e = await employ(s, '2026-08-03', { annualLeaveDays: 30 });
        const ledger = async () => {
            const rows = await prisma.erpLeaveEntry.findMany({ where: { employmentId: e.id }, take: 50 });
            const read = await runInTenantContext(s.hr, (db) => readLeaveLedgerInTx(db, s.ws.tenantId, e.id));
            expect(JSON.stringify(read)).toContain('TAKEN');
            return { ...count(rows.map((r) => r.entryKind)), sum: rows.reduce((n, r) => n + r.days, 0) };
        };
        for (let round = 1; round <= 3; round += 1) {
            const commandId = randomUUID();
            // A double click, ten times over.
            const asked = await Promise.all(Array.from({ length: 10 }, () => recordAbsence(s.hr, leaveOf(e.id, '2026-11-09', '2026-11-13', commandId))));
            expect(new Set(asked.map((a) => a.id)).size).toBe(1);
            expect(await reasonOf(recordAbsence(s.hr, leaveOf(e.id, '2026-11-09', '2026-11-12', commandId)))).toBe('ERP_HR_COMMAND_REUSED');
            const [{ id, version }] = asked;
            const decided = await Promise.all(Array.from({ length: 10 }, () => reasonOf(decideAbsence(s.second, id, { approve: true, expectedVersion: version }))));
            expect(decided).toContain('accepted');
            expect(decided.filter((r) => r.startsWith('no reason'))).toEqual([]);
            expect(await ledger()).toEqual({ TAKEN: round, ...(round > 1 ? { RETURNED: round - 1 } : {}), sum: -5 });
            expect((await readLeaveBalance(s.hr, e.id)).taken).toBe(5);
            if (round === 3) break;
            const now = await prisma.erpAbsence.findUniqueOrThrow({ where: { id } });
            const undone = await Promise.all(Array.from({ length: 10 }, () => reasonOf(cancelAbsence(s.hr, id, { expectedVersion: now.version }))));
            expect(undone.filter((r) => r.startsWith('no reason'))).toEqual([]);
            expect(await ledger()).toEqual({ TAKEN: round, RETURNED: round, sum: 0 });
        }

        await work(s, e.id, workingDays('2026-11-01', '2026-11-30').filter((d) => d < '2026-11-09' || d > '2026-11-13'));
        await approveAsPreviewed(s.second);
        const first = await paid(s);
        // 21 working days in November 2026, five of them on leave.
        expect(first).toEqual({ revision: 1, lines: [['REGULAR', 16 * 480, 16, 0, 0], ['PAID_LEAVE', 5 * 480, 5, 0, 0]] });
        expect(await paid(s)).toEqual(first);
        const away = await prisma.erpAbsence.findFirstOrThrow({ where: { employmentId: e.id, absenceStatus: 'APPROVED' } });
        expect(await reasonOf(cancelAbsence(s.hr, away.id, { expectedVersion: away.version }))).toMatch(/^ERP_(HR|TIME)_/);

        await reopen(s.second);
        expect(await reasonOf(paid(s))).toBe('ERP_HR_MONTH_NOT_APPROVED');
        await approveAsPreviewed(s.second);
        // The same time approved again: the whole figure, and no change to pay a second time.
        expect(await paid(s)).toEqual({ ...first, revision: 2 });
        expect((await readLeaveBalance(s.hr, e.id)).taken).toBe(5);
    });

    it('never approves more leave than there is when requests are decided at once', async () => {
        const s = await scene('leave-race');
        const e = await employ(s, '2026-08-03');
        // 8 of 20 days are earned by the year end; each request takes 5.
        const { available } = await readLeaveBalance(s.hr, e.id, new Date('2026-12-01T10:00:00Z'));
        expect(available).toBe(8);
        const weeks = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'];
        const asked = await Promise.all(weeks.map((w) => createAbsenceAs(s, e.id, w)));
        expect(count(asked)).toEqual({ accepted: 1, ERP_HR_LEAVE_INSUFFICIENT: 3 });
    });
});
const createAbsenceAs = (s: Scene, employmentId: string, monday: string) => reasonOf(recordAbsence(s.hr, leaveOf(employmentId, monday, addCalendarDays(monday, 4))));

describe('backdated changes and duplicates', () => {
    it('places an amendment by its day, wherever in the history it falls', async () => {
        const s = await scene('backdated');
        const e = await employ(s, '2026-08-03');
        await work(s, e.id, ['2026-08-03']);
        const at = (signedOn: string, effectiveFrom: string, dailyMinutes: number) => reasonOf(change(s.hr, e.id, { signedOn, effectiveFrom, dailyMinutes }));
        expect({
            later: await at('2026-12-01', '2026-12-01', 360),
            between: await at('2026-10-01', '2026-10-01', 420),
            onTheStart: await at('2026-08-03', '2026-08-03', 420),
            beforeTheStart: await at('2026-08-01', '2026-08-01', 420),
            beforeTheRegister: await at('2025-05-30', '2025-05-31', 420),
            signedAhead: await at(todayPlus(1), todayPlus(2), 420),
            sameDayTwice: await at('2026-10-01', '2026-10-01', 300),
        }).toMatchObject({ later: 'accepted', between: 'accepted', onTheStart: 'ERP_HR_CONTRACT_ORDER', beforeTheStart: 'ERP_HR_CONTRACT_ORDER', beforeTheRegister: 'ERP_FIELD_INVALID', signedAhead: 'ERP_FIELD_INVALID' });
        expect(await reasonOf(hire(s, { signedOn: '2025-05-31', effectiveFrom: '2025-06-02' }))).toBe('ERP_HR_BEFORE_THE_REGISTER');
        const [seen] = await runInTenantContext(s.hr, (db) => readTimeEmploymentsInTx(db, s.ws.tenantId, { id: e.id }, 2));
        const on = (day: string) => [...seen.versions].filter((v) => v.effectiveFrom <= day).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : a.revision - b.revision)).pop()?.dailyMinutes;
        // The later amendment still holds from its own day.
        expect([on('2026-09-30'), on('2026-10-01'), on('2026-12-01')]).toEqual([480, 300, 360]);
        const events = await prisma.erpEmploymentEvent.findMany({ where: { employmentId: e.id, eventKind: 'AMENDMENT' }, orderBy: { createdAt: 'asc' }, take: 10 });
        // Three days from the signing, off the weekend: 1 December is a Tuesday, 1 October a Thursday.
        expect(events.map((x) => x.submitBy.toISOString().slice(0, 10))).toEqual(['2026-12-04', '2026-10-05', '2026-10-05']);
    });

    it('refuses a change that reaches an approved month, and takes one that starts after it', async () => {
        const s = await scene('approved-reach');
        const e = await employ(s, '2026-11-30');
        await work(s, e.id, ['2026-11-30']);
        await approveAsPreviewed(s.second);
        const at = (day: string, over: Partial<ContractTermsInput> = {}, corrects?: string) => reasonOf(change(s.hr, e.id, { signedOn: '2026-11-30', effectiveFrom: day, ...over }, corrects));
        expect(await at('2026-11-30', { signedOn: '2026-11-27', dailyMinutes: 240 }, e.contractVersionId)).toBe('ERP_TIME_MONTH_APPROVED');
        // A title is not time.
        expect(await at('2026-11-30', { signedOn: '2026-11-27', positionTitle: 'Bookkeeper' }, e.contractVersionId)).toBe('accepted');
        expect(await at('2026-12-01', { dailyMinutes: 240 })).toBe('accepted');
        expect((await paid(s)).lines).toEqual([['REGULAR', 480, 1, 0, 0]]);
    });

    it('takes one of several changes made at once, and one command once', async () => {
        const s = await scene('at-once');
        const e = await employ(s, MONDAY);
        const { version } = await getEmployment(s.hr, e.id);
        const correction = (over: Partial<ContractTermsInput>, commandId: string = randomUUID()) => changeContract(s.hr, e.id, {
            changeKind: 'CORRECTION', correctsVersionId: e.contractVersionId, expectedVersion: version, commandId,
            terms: { ...FIXTURE_TERMS, signedOn: '2026-10-30', effectiveFrom: MONDAY, ...over },
        });
        const raced = await Promise.all([1, 2, 3, 4, 5].map((n) => reasonOf(correction({ positionTitle: `Title ${n}` }))));
        expect(count(raced)).toEqual({ accepted: 1, ERP_STALE_VERSION: 4 });
        expect(await reasonOf(change(s.hr, e.id, { signedOn: '2026-10-30', effectiveFrom: MONDAY }, e.contractVersionId))).toBe('ERP_HR_VERSION_CORRECTED');
        const commandId = randomUUID();
        const same = { signedOn: '2026-12-01', effectiveFrom: '2026-12-01', dailyMinutes: 360 };
        const now = await getEmployment(s.hr, e.id);
        const amend = (dailyMinutes: number) => changeContract(s.hr, e.id, { changeKind: 'AMENDMENT', expectedVersion: now.version, commandId, terms: { ...FIXTURE_TERMS, ...same, dailyMinutes } });
        const clicks = await Promise.all(Array.from({ length: 8 }, () => amend(360).then((r) => r.replayed)));
        expect(clicks.filter((replayed) => !replayed)).toHaveLength(1);
        expect(await reasonOf(amend(300))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await prisma.erpEmploymentContractVersion.count({ where: { employmentId: e.id } })).toBe(3);
        expect(await prisma.erpEmploymentEvent.count({ where: { employmentId: e.id, eventKind: 'AMENDMENT' } })).toBe(1);
    });

    it('opens one employment and one termination however often they are sent', async () => {
        const s = await scene('duplicate');
        const e = await employ(s, MONDAY);
        const input = await hireInput(s, { effectiveFrom: todayPlus(6) });
        const made = await Promise.all(Array.from({ length: 8 }, () => createEmployment(s.payroll, input)));
        expect(new Set(made.map((m) => m.id)).size).toBe(1);
        expect(made.filter((m) => !m.replayed)).toHaveLength(1);
        expect(await reasonOf(createEmployment(s.payroll, { ...input, contract: { ...input.contract, annualLeaveDays: 25 } }))).toMatch(/_REUSED$/);
        expect(await prisma.erpEmploymentEvent.count({ where: { employmentId: made[0].id } })).toBe(1);

        const { version } = await getEmployment(s.hr, e.id);
        const ends = await Promise.all(Array.from({ length: 8 }, (_, i) => reasonOf(terminateEmployment(i % 2 ? s.hr : s.second, e.id, { occurredOn: TODAY, effectiveOn: todayPlus(i), terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: version }))));
        expect(count(ends)).toEqual({ accepted: 1, ERP_STALE_VERSION: 7 });
        expect(await prisma.erpEmploymentEvent.count({ where: { employmentId: e.id, eventKind: 'TERMINATION' } })).toBe(1);
    });
});

describe('shifts', () => {
    it('refuses overlaps across midnight and a month end, and counts the night for the month it began in', async () => {
        const s = await scene('midnight');
        const e = await employ(s, '2026-11-30');
        const night = shift(e.id, '2026-11-30', { startMinute: 1320, endMinute: 1860, breakMinutes: 60 });
        const { id } = await recordShift(s.hr, night);
        const over = (workedOn: string, startMinute: number, endMinute: number) => reasonOf(recordShift(s.hr, shift(e.id, workedOn, { startMinute, endMinute, breakMinutes: 0 })));
        expect({
            intoTheMorning: await over('2026-12-01', 419, 600),
            within: await over('2026-12-01', 60, 120),
            eveningBefore: await over('2026-11-30', 1200, 1321),
            touchingAfter: await over('2026-12-01', 420, 480),
            touchingBefore: await over('2026-11-30', 1260, 1320),
        }).toEqual({ intoTheMorning: 'ERP_HR_SHIFT_OVERLAP', within: 'ERP_HR_SHIFT_OVERLAP', eveningBefore: 'ERP_HR_SHIFT_OVERLAP', touchingAfter: 'accepted', touchingBefore: 'accepted' });
        const all = await prisma.erpShift.findMany({ where: { employmentId: e.id, shiftStatus: 'RECORDED' }, take: 10 });
        await approveShifts(s.second, { shiftIds: all.map((x) => x.id) });
        expect(all.map((x) => x.id)).toContain(id);
        await approveAsPreviewed(s.second);
        // 22:00 to 07:00 less an hour, and the hour before it: 540 minutes, 480 of them the contract's.
        expect((await paid(s)).lines).toEqual([['REGULAR', 480, 1, 0, 0], ['OVERTIME', 60, 0, 0, 0], ['NIGHT', 480, 0, 0, 0]]);
    });

    it('records two shifts of one time once when they arrive together', async () => {
        const s = await scene('shift-race');
        const e = await employ(s, MONDAY);
        for (let round = 0; round < 3; round += 1) {
            const day = addCalendarDays(MONDAY, round);
            const raced = await Promise.all(Array.from({ length: 10 }, (_, i) => reasonOf(recordShift(s.hr, shift(e.id, day, { startMinute: 540 + i })))));
            expect(count(raced)).toEqual({ accepted: 1, ERP_HR_SHIFT_OVERLAP: 9 });
            const commandId = randomUUID();
            const again = await Promise.all(Array.from({ length: 10 }, () => recordShift(s.hr, shift(e.id, day, { startMinute: 0, endMinute: 60, breakMinutes: 0, commandId }))));
            expect(new Set(again.map((x) => x.id)).size).toBe(1);
        }
        expect(await prisma.erpShift.count({ where: { employmentId: e.id } })).toBe(6);
    });

    it('counts a weekend and a public holiday, and refuses a break as long as the shift', async () => {
        const s = await scene('weekend');
        const e = await employ(s, '2026-08-31');
        // Saturday; Sunday 6 September is Unification Day and Monday the 7th its day off.
        await work(s, e.id, ['2026-08-31', '2026-09-05', '2026-09-06', '2026-09-07']);
        expect(await reasonOf(recordShift(s.hr, shift(e.id, '2026-09-08', { startMinute: 540, endMinute: 600, breakMinutes: 60 })))).toBe('ERP_HR_SHIFT_TIMES_INVALID');
        const { lines } = await getTimeMonth(s.payroll, '2026-09');
        expect(lines.map((l) => [l.payCode, l.minutes, l.days])).toEqual([['REGULAR', 480, 1], ['OVERTIME', 960, 0], ['HOLIDAY', 960, 0]]);
    });

    it('plans every working day once across a year end, a leap day and both changes of the clocks', async () => {
        const s = await scene('calendar');
        // A winter that is over, with a leap day in it: the same plan whenever this runs.
        const nights = await employ(s, '2023-10-20', { workDays: [1, 2, 3, 4, 5, 6, 7], startMinute: 1320 });
        for (let from = '2023-10-20'; from <= '2024-04-05'; from = addCalendarDays(from, 60)) {
            const to = addCalendarDays(from, 59) < '2024-04-05' ? addCalendarDays(from, 59) : '2024-04-05';
            const commandId = randomUUID();
            const plans = await Promise.all([1, 2, 3].map(() => planShifts(s.hr, { employmentId: nights.id, from, to, commandId })));
            expect(plans.filter((x) => !x.replayed)).toHaveLength(1);
        }
        const rows = await prisma.erpShift.findMany({ where: { employmentId: nights.id }, orderBy: { startsAt: 'asc' }, take: 500 });
        const holidays = (d: string) => !isWorkingDay(d) && new Date(`${d}T00:00:00Z`).getUTCDay() % 6 !== 0;
        const planned = rows.map((r) => r.workedOn.toISOString().slice(0, 10));
        expect(new Set(planned).size).toBe(planned.length);
        for (const d of ['2023-10-28', '2023-10-29', '2023-12-31', '2024-02-28', '2024-02-29', '2024-03-30', '2024-03-31']) expect(planned).toContain(d);
        expect(planned.filter(holidays)).toEqual([]);
        expect(days('2023-10-20', '2024-04-05').filter((d) => !planned.includes(d) && isWorkingDay(d))).toEqual([]);
        const hour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Sofia', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        expect(new Set(rows.map((r) => hour.format(r.startsAt)))).toEqual(new Set(['22:00']));
        expect(new Set(rows.map((r) => (r.endsAt.getTime() - r.startsAt.getTime()) / 60_000))).toEqual(new Set([540]));
    });
});

describe('termination', () => {
    it('waits for leave and work after the last day, gives leave back once, and can be withdrawn until it ended', async () => {
        const s = await scene('ending');
        const e = await employ(s, '2026-08-03');
        const away = await approvedLeave(s, e.id, '2026-12-29', '2026-12-31');
        const worked = await recordShift(s.hr, shift(e.id, '2026-12-19'));
        await recordShift(s.hr, shift(e.id, '2027-01-05', { shiftKind: 'PLANNED' }));
        const version = async () => (await getEmployment(s.hr, e.id)).version;
        const end = async (effectiveOn: string) => reasonOf(terminateEmployment(s.hr, e.id, { occurredOn: '2026-12-18', effectiveOn, terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: await version() }));
        const before = await readLeaveBalance(s.hr, e.id);

        expect(await end('2026-12-30')).toBe('ERP_HR_TIME_AFTER_END');
        await cancelAbsence(s.hr, away.id, { expectedVersion: away.version });
        expect((await readLeaveBalance(s.hr, e.id)).taken).toBe(before.taken - 3);
        expect(await end('2026-12-18')).toBe('ERP_HR_TIME_AFTER_END');
        await voidShift(s.hr, worked.id, { expectedVersion: worked.version });
        expect(await end('2026-12-18')).toBe('accepted');
        // The shift planned for January goes with the last day, and the act says how many went.
        expect(await prisma.erpShift.findMany({ where: { employmentId: e.id, shiftKind: 'PLANNED' }, select: { shiftStatus: true, voidedByUserId: true }, take: 5 })).toEqual([{ shiftStatus: 'VOIDED', voidedByUserId: s.hr.userId }]);
        const [act] = await prisma.auditLog.findMany({ where: { tenantId: s.ws.tenantId, action: 'ERP_EMPLOYMENT_TERMINATION_RECORDED' }, take: 1 });
        expect(JSON.stringify(act.detailsJson)).toContain('"shiftsVoided":1');
        const ending = await prisma.erpEmploymentEvent.findFirstOrThrow({ where: { employmentId: e.id, eventKind: 'TERMINATION' } });
        // Seven days from Friday 18 December are Christmas Day; Monday the 28th stands in for Saturday's holiday.
        expect(ending.submitBy.toISOString().slice(0, 10)).toBe('2026-12-29');
        expect({
            worked: await reasonOf(recordShift(s.hr, shift(e.id, '2026-12-21'))),
            planned: await reasonOf(recordShift(s.hr, shift(e.id, '2027-01-06', { shiftKind: 'PLANNED' }))),
            away: await reasonOf(recordAbsence(s.hr, leaveOf(e.id, '2026-12-21', '2026-12-21'))),
            amended: await reasonOf(change(s.hr, e.id, { signedOn: '2026-12-21', effectiveFrom: '2026-12-21', dailyMinutes: 240 })),
        }).toEqual({ worked: 'ERP_HR_SHIFT_AFTER_END', planned: 'ERP_HR_SHIFT_AFTER_END', away: 'ERP_HR_ABSENCE_OUTSIDE_EMPLOYMENT', amended: 'ERP_HR_AFTER_END' });

        const undone = await Promise.all(Array.from({ length: 6 }, () => reasonOf(cancelEmploymentEvent(s.hr, ending.id, { expectedVersion: ending.version }))));
        expect(count(undone)).toEqual({ accepted: 6 });
        expect(await prisma.auditLog.count({ where: { tenantId: s.ws.tenantId, action: 'ERP_EMPLOYMENT_EVENT_CANCELLED' } })).toBe(1);
        expect(await getEmployment(s.hr, e.id)).toMatchObject({ status: 'ACTIVE', endedOn: null });
        expect(await reasonOf(recordShift(s.hr, shift(e.id, '2026-12-21')))).toBe('accepted');

        expect(await end('2026-12-21')).toBe('accepted');
        await endEmployment(s.hr, e.id, { expectedVersion: await version() });
        const second = await prisma.erpEmploymentEvent.findFirstOrThrow({ where: { employmentId: e.id, eventKind: 'TERMINATION', status: 'OPEN' } });
        expect(await reasonOf(cancelEmploymentEvent(s.hr, second.id, { expectedVersion: second.version }))).toBe('ERP_HR_EMPLOYMENT_ENDED');
        expect(await getEmployment(s.hr, e.id)).toMatchObject({ status: 'ENDED', endedOn: '2026-12-21' });
    });
});

describe('somebody the register accepted who never starts', () => {
    it('is terminated and closed, and is not cancelled', async () => {
        const s = await scene('never-came');
        const authorityId = await s.ws.addAuthority();
        const made = await hire(s);
        const now = () => getEmployment(s.hr, made.id);
        const terminate = async () => reasonOf(terminateEmployment(s.hr, made.id, { occurredOn: TODAY, effectiveOn: TODAY, terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: (await now()).version }));
        expect([await terminate(), (await now()).can.terminate]).toEqual(['ERP_HR_NOT_REGISTERED', false]);
        await step(s.hr, await file(s, made.events[0].id, authorityId), { step: 'ACCEPTED', ...protocol('never') });
        // The employee's copy was never handed over, so nothing but this ends it.
        const accepted = await now();
        expect([accepted.status, accepted.can.terminate, accepted.can.cancel]).toEqual(['PREPARING', true, false]);
        expect(await reasonOf(cancelEmployment(s.hr, made.id, { expectedVersion: accepted.version }))).not.toBe('accepted');
        expect(await terminate()).toBe('accepted');
        const ending = await now();
        expect([ending.can.end, ending.can.amend]).toEqual([true, expect.any(Boolean)]);
        expect((await endEmployment(s.hr, made.id, { expectedVersion: ending.version })).status).toBe('ENDED');
        const termination = ending.events.find((x) => x.eventKind === 'TERMINATION');
        expect(await reasonOf(prepareSubmission(s.hr, termination?.id ?? ''))).toBe('accepted');
    });
});

describe('reading what only payroll reads', () => {
    it('leaves a row that says who read whose, and nothing of what was read', async () => {
        const s = await scene('reads');
        const made = await hire(s);
        const rows = () => prisma.auditLog.findMany({
            where: { tenantId: s.ws.tenantId, action: { in: ['ERP_PAY_READ', 'ERP_STATUTORY_RECORD_READ'] } },
            orderBy: { action: 'asc' }, select: { action: true, userId: true, entityId: true, details: true, detailsJson: true }, take: 10,
        });
        expect(await reasonOf(readPay(s.hr, made.id))).not.toBe('accepted');
        expect(await rows()).toEqual([]);
        await readPay(s.payroll, made.id);
        await readStatutory(s.payroll, made.id);
        const read = await rows();
        expect(read.map((x) => [x.action, x.userId, x.entityId])).toEqual([
            ['ERP_PAY_READ', s.payroll.userId, made.id], ['ERP_STATUTORY_RECORD_READ', s.payroll.userId, made.id],
        ]);
        expect(JSON.stringify(read)).not.toMatch(/\b1850\b|880214|Синтетична/);
    });

    it('closes a restricted employment to the person it was linked to', async () => {
        const s = await scene('unlinked');
        const accountUserId = await s.ws.addMember('self', Role.READER);
        const e = await employ(s, '2026-08-03', { accountUserId });
        await restrictEmployment(s.payroll, e.id, { expectedVersion: (await getEmployment(s.payroll, e.id)).version });
        expect(await prisma.erpEmployment.findUniqueOrThrow({ where: { id: e.id }, select: { accountUserId: true, restrictionBasis: true } })).toEqual({ accountUserId: null, restrictionBasis: 'HR_REQUEST' });
        const link = async () => reasonOf(linkEmploymentAccount(s.payroll, e.id, { accountUserId, expectedVersion: (await getEmployment(s.payroll, e.id)).version }));
        expect(await link()).toBe('ERP_HR_RESTRICTED');
    });
});

describe('months', () => {
    /** Six working days, Monday 23 to Monday 30 November, all worked. */
    const WEEK = workingDays('2026-11-23', '2026-11-30');
    const SATURDAY = '2026-11-28';

    it('pays a late change as an adjustment of the revision before it, each once', async () => {
        const s = await scene('late');
        const e = await employ(s, WEEK[0]);
        await work(s, e.id, WEEK);
        await approveAsPreviewed(s.second);
        expect((await paid(s)).lines).toEqual([['REGULAR', 6 * 480, 6, 0, 0]]);
        const late = shift(e.id, SATURDAY);
        expect(await reasonOf(recordShift(s.hr, late))).toBe('ERP_TIME_MONTH_APPROVED');
        const first = await prisma.erpShift.findFirstOrThrow({ where: { employmentId: e.id }, orderBy: { startsAt: 'asc' } });
        expect(await reasonOf(voidShift(s.hr, first.id, { expectedVersion: first.version }))).toBe('ERP_TIME_MONTH_APPROVED');

        await reopen(s.second);
        const stale = await getTimeMonth(s.second, NOVEMBER);
        const added = await recordShift(s.hr, late);
        await approveShifts(s.second, { shiftIds: [added.id] });
        expect(await reasonOf(approveTimeMonth(s.second, NOVEMBER, { expectedRevision: stale.revision, contentHash: stale.contentHash ?? '' }))).toBe('ERP_HR_MONTH_PREVIEW_CHANGED');
        await approveAsPreviewed(s.second);
        const second = [['REGULAR', 6 * 480, 6, 0, 0], ['OVERTIME', 480, 0, 480, 0]];
        expect(await paid(s)).toEqual({ revision: 2, lines: second });

        // Saturday was not worked, and Monday was leave after all.
        await reopen(s.second);
        const { version } = await prisma.erpShift.findUniqueOrThrow({ where: { id: added.id } });
        await voidShift(s.hr, added.id, { expectedVersion: version });
        await voidShift(s.hr, first.id, { expectedVersion: first.version });
        await approvedLeave(s, e.id, WEEK[0], WEEK[0]);
        await approveAsPreviewed(s.second);
        expect(await paid(s)).toEqual({ revision: 3, lines: [['REGULAR', 5 * 480, 5, -480, -1], ['OVERTIME', 0, 0, -480, 0], ['PAID_LEAVE', 480, 1, 480, 1]] });
        const written = (await getTimeMonth(s.payroll, NOVEMBER, { revision: 2 })).lines.map((l) => [l.payCode, l.minutes, l.days, l.adjustedMinutes, l.adjustedDays]);
        expect(written).toEqual(second);
    });

    it('approves nothing for a month nobody was employed in', async () => {
        const s = await scene('nobody');
        await employ(s, '2026-12-01');
        const m = await getTimeMonth(s.second, NOVEMBER);
        expect({ lines: m.lines, blockers: m.blockers, hash: m.contentHash, can: m.can.approve }).toEqual({ lines: [], blockers: [], hash: null, can: false });
        expect(await reasonOf(approveTimeMonth(s.second, NOVEMBER, { expectedRevision: 0, contentHash: 'x'.repeat(64) }))).toBe('ERP_HR_MONTH_EMPTY');
        expect(await reasonOf(paid(s))).toBe('ERP_HR_MONTH_NOT_APPROVED');
        expect(await prisma.erpTimeMonthApproval.count({ where: { tenantId: s.ws.tenantId } })).toBe(0);
    });

    it('approves exactly what was previewed while a shift is recorded, or not at all', async () => {
        const s = await scene('approve-race');
        const e = await employ(s, WEEK[0]);
        await work(s, e.id, WEEK);
        const wins = { month: 0, shift: 0 };
        for (let round = 0; round < 40 && (round < 8 || wins.month * wins.shift === 0); round += 1) {
            const seen = await getTimeMonth(s.second, NOVEMBER);
            expect(seen.can.approve).toBe(true);
            const approve = (ctx: RequestContext) => reasonOf(approveTimeMonth(ctx, NOVEMBER, { expectedRevision: seen.revision, contentHash: seen.contentHash ?? '' }));
            const evening = shift(e.id, WEEK[round % 6], { startMinute: 1100 + round * 5, endMinute: 1105 + round * 5, breakMinutes: 0 });
            const add = () => reasonOf(recordShift(s.hr, evening));
            // A shift asks whose record it is before it takes its turn, so every other round gives it a longer start.
            const start = round % 2 ? sleep(round * 3) : Promise.resolve();
            const [added, ...approved] = await Promise.all([add(), start.then(() => approve(s.second)), start.then(() => approve(s.hr))]);
            const shifts = await prisma.erpShift.findMany({ where: { employmentId: e.id }, take: 50 });
            if (added === 'accepted') {
                wins.shift += 1;
                expect(count(approved)).toEqual({ ERP_HR_MONTH_BLOCKED: 2 });
                await approveShifts(s.second, { shiftIds: shifts.filter((x) => x.shiftStatus === 'RECORDED').map((x) => x.id) });
            } else {
                wins.month += 1;
                expect(added).toBe('ERP_TIME_MONTH_APPROVED');
                expect(count(approved)).toEqual({ accepted: 1, ERP_HR_MONTH_ALREADY_APPROVED: 1 });
                expect((await paid(s)).lines.reduce((n, [, minutes]) => n + Number(minutes), 0)).toBe(6 * 480 + 5 * (shifts.length - 6));
                await reopen(s.second);
            }
        }
        expect(wins.month).toBeGreaterThan(0);
        expect(wins.shift).toBeGreaterThan(0);
    });

    it('is approved by nobody who is not shown all of it', async () => {
        const s = await scene('hidden');
        const plain = await employ(s, '2026-11-30');
        const hidden = await employ(s, '2026-11-27');
        await work(s, plain.id, ['2026-11-30']);
        await work(s, hidden.id, ['2026-11-27', '2026-11-30']);
        await restrictEmployment(s.payroll, hidden.id, { expectedVersion: (await getEmployment(s.payroll, hidden.id)).version });
        const seen = await getTimeMonth(s.second, NOVEMBER);
        expect([seen.lines.map((l) => l.employmentId), seen.can.approve]).toEqual([[plain.id], false]);
        expect(await reasonOf(approveAsPreviewed(s.second))).toBe('ERP_HR_MONTH_NEEDS_PAYROLL_VIEW');
        expect(await prisma.erpTimeMonthApproval.count({ where: { tenantId: s.ws.tenantId } })).toBe(0);
        expect((await getTimeMonth(s.payroll, NOVEMBER)).can.approve).toBe(true);
        await approveAsPreviewed(s.payroll);
        expect((await paid(s)).lines).toEqual([['REGULAR', 480, 1, 0, 0], ['REGULAR', 960, 2, 0, 0]]);
    });
});

describe('pausing and coming back', () => {
    it('keeps protocols, records and approved hours readable while paused, and gives the same rows after', async () => {
        const s = await scene('recovery');
        const authorityId = await s.ws.addAuthority();
        const e = await employ(s, '2026-11-30');
        await work(s, e.id, ['2026-11-30']);
        await approveAsPreviewed(s.second);
        const approved = await paid(s);
        const done = await hire(s, { effectiveFrom: todayPlus(6) });
        await step(s.hr, await file(s, done.events[0].id, authorityId), { step: 'ACCEPTED', ...protocol('kept') });
        const waiting = await hire(s, { effectiveFrom: todayPlus(6) });
        const ready = await file(s, waiting.events[0].id, authorityId, undefined, 'APPROVED');
        const other = await hire(s, { effectiveFrom: todayPlus(6) });
        const out = await file(s, other.events[0].id, authorityId, undefined, 'READY');

        brake.handoff = false;
        brake.approval = false;
        brake.reminders = false;
        const kept = (await getEmployment(s.hr, done.id)).events[0].submissions[0];
        expect(kept).toMatchObject({ status: 'ACCEPTED', protocolReference: 'PR-H3-kept' });
        expect((await readSubmissionPayload(s.payroll, kept.id)).intact).toBe(true);
        expect(await runInTenantContext(s.hr, (db) => registeredHiresInTx(db, s.ws.tenantId, [done.id, waiting.id]))).toEqual(new Set([done.id]));
        expect(await paid(s)).toEqual(approved);
        expect((await listTimeMonths(s.hr, EVERY_MONTH)).items.find((m) => m.periodCode === NOVEMBER)).toMatchObject({ state: 'APPROVED', revision: 1 });
        expect((await listAbsences(s.hr)).items).toEqual([]);
        // New work stops by name; a result that arrives for a record already out is still taken.
        expect(await reasonOf(step(s.hr, ready, { step: 'HAND_OFF', authorityId }))).toBe('ERP_HR_HANDOFF_PAUSED');
        const received = await step(s.hr, out, { step: 'RECEIPT', portalReference: 'IN-PAUSED', receivedOn: TODAY });
        await step(s.hr, received, { step: 'ACCEPTED', ...protocol('while-paused') });

        // Reopening is a recorded act with a named cause; approving again waits.
        await reopen(s.second);
        const row = await prisma.erpTimeMonthApproval.findFirstOrThrow({ where: { tenantId: s.ws.tenantId } });
        expect(row).toMatchObject({ approvalStatus: 'REOPENED', reopenCause: 'LATE_TIME_ENTRY', reopenedByUserId: s.second.userId });
        await expect(prisma.erpTimeMonthApproval.create({
            data: { tenantId: row.tenantId, bookId: row.bookId, periodCode: '2026-10', revision: 1, contentHash: 'a'.repeat(64), approvedByUserId: s.second.userId, approvalStatus: 'REOPENED' },
        })).rejects.toThrow();
        expect(await reasonOf(approveAsPreviewed(s.second))).toBe('ERP_HR_MONTH_APPROVAL_PAUSED');
        expect(await prisma.erpTimeMonthApproval.count({ where: { tenantId: s.ws.tenantId } })).toBe(1);

        // Reminders waiting through the pause ring once after it.
        const rings = () => prisma.notification.count({ where: { tenantId: s.ws.tenantId } });
        const next = await prisma.taskReminder.findFirstOrThrow({ where: { tenantId: s.ws.tenantId, status: 'PENDING' }, orderBy: { fireAt: 'asc' } });
        const later = new Date(next.fireAt.getTime() + 60_000);
        const reminders = await prisma.taskReminder.count({ where: { tenantId: s.ws.tenantId, status: 'PENDING', fireAt: { lte: later } } });
        expect(reminders).toBeGreaterThan(0);
        await dispatchTaskReminders({ tenantId: s.ws.tenantId, now: later });
        expect(await rings()).toBe(0);

        brake.handoff = true;
        brake.approval = true;
        brake.reminders = true;
        const again = await getTimeMonth(s.second, NOVEMBER);
        const clicks = await Promise.all(Array.from({ length: 6 }, () => reasonOf(approveTimeMonth(s.second, NOVEMBER, { expectedRevision: again.revision, contentHash: again.contentHash ?? '' }))));
        expect(count(clicks)).toEqual({ accepted: 1, ERP_HR_MONTH_ALREADY_APPROVED: 5 });
        expect(await paid(s)).toEqual({ ...approved, revision: 2 });
        const handed = await Promise.all(Array.from({ length: 6 }, () => step(s.hr, ready, { step: 'HAND_OFF', authorityId })));
        expect(new Set(handed.map((h) => `${last(h).id} ${last(h).status} ${last(h).version}`)).size).toBe(1);
        expect(await prisma.erpEmploymentSubmission.count({ where: { employmentId: waiting.id } })).toBe(1);
        await Promise.all([1, 2, 3].map(() => dispatchTaskReminders({ tenantId: s.ws.tenantId, now: later })));
        const rung = await rings();
        await dispatchTaskReminders({ tenantId: s.ws.tenantId, now: later });
        expect(rung).toBeGreaterThan(0);
        expect(rung).toBeLessThanOrEqual(reminders);
        expect(await rings()).toBe(rung);
        await prisma.notification.deleteMany({ where: { tenantId: s.ws.tenantId } });
    });
});

describe('writers against each other', () => {
    it('finish or refuse by name, and never deadlock', async () => {
        const s = await scene('locks');
        const authorityId = await s.ws.addAuthority();
        const account = await s.ws.addMember('employee', Role.READER);
        const seen: string[] = [];
        const people: Array<Awaited<ReturnType<typeof employ>>> = [];
        while (people.length < 6) people.push(await employ(s, '2026-11-27', { annualLeaveDays: 60 }));
        for (const e of people) await work(s, e.id, ['2026-11-27', '2026-11-30']);
        for (const [round, e] of people.entries()) {
            const made = await hire(s);
            const accepted = await step(s.hr, await file(s, made.events[0].id, authorityId), { step: 'ACCEPTED', ...protocol(`lock-${round}`) });
            if (round % 2) await step(s.hr, accepted, { step: 'EMPLOYEE_COPY', employeeCopyOn: TODAY });
            const asked = await recordAbsence(s.hr, leaveOf(e.id, '2026-12-29', '2026-12-29'));
            const now = await getEmployment(s.hr, e.id);
            const hired = await getEmployment(s.hr, made.id);
            const m = await getTimeMonth(s.second, NOVEMBER);
            expect(m.can.approve).toBe(true);
            const acts = [
                () => recordShift(s.hr, shift(e.id, '2026-11-28')),
                () => recordShift(s.second, shift(e.id, '2026-12-21')),
                () => recordAbsence(s.hr, leaveOf(e.id, '2026-12-22', '2026-12-23')),
                () => decideAbsence(s.second, asked.id, { approve: true, expectedVersion: asked.version }),
                () => cancelAbsence(s.hr, asked.id, { expectedVersion: asked.version }),
                () => recordOpeningLeave(s.hr, e.id, { openingDays: 3, asOf: '2026-11-27' }),
                () => change(s.hr, e.id, { signedOn: '2026-12-01', effectiveFrom: '2026-12-01', dailyMinutes: 360 }),
                () => terminateEmployment(s.hr, e.id, { occurredOn: TODAY, effectiveOn: TODAY, terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: now.version }),
                () => linkEmploymentAccount(s.hr, e.id, { accountUserId: account, expectedVersion: now.version }),
                () => step(s.hr, accepted, { step: 'EMPLOYEE_COPY', employeeCopyOn: TODAY }),
                () => startEmployment(s.hr, made.id, { actualStartOn: TODAY, expectedVersion: hired.version }),
                () => change(s.hr, made.id, { signedOn: TODAY, effectiveFrom: todayPlus(20), dailyMinutes: 360 }),
                () => approveTimeMonth(s.second, NOVEMBER, { expectedRevision: m.revision, contentHash: m.contentHash ?? '' }),
                () => reopenTimeMonth(s.second, NOVEMBER, { expectedVersion: 1, reopenCause: 'PAYROLL_QUERY' }),
            ];
            const order = acts.map((_, i) => acts[(i * 3 + round) % acts.length]);
            seen.push(...await Promise.all(order.map((act) => reasonOf(act()))));
            const ending = await prisma.erpEmploymentEvent.findFirst({ where: { employmentId: e.id, eventKind: 'TERMINATION', status: 'OPEN' } });
            if (ending) {
                seen.push(...await Promise.all([
                    reasonOf(cancelEmploymentEvent(s.hr, ending.id, { expectedVersion: ending.version })),
                    reasonOf(prepareSubmission(s.hr, ending.id)),
                    reasonOf(recordShift(s.hr, shift(e.id, TODAY))),
                    reasonOf(recordShift(s.hr, shift(e.id, todayPlus(6), { shiftKind: 'PLANNED' }))),
                ]));
            }
            if ((await getTimeMonth(s.second, NOVEMBER)).state === 'APPROVED') await reopen(s.second);
            const waiting = await prisma.erpShift.findMany({ where: { employmentId: e.id, shiftStatus: 'RECORDED', shiftKind: 'WORKED' }, take: 20 });
            if (waiting.length > 0) await approveShifts(s.second, { shiftIds: waiting.map((x) => x.id) });
        }
        const tally = count(seen);
        expect(Object.keys(tally).filter((r) => r.startsWith('no reason'))).toEqual([]);
        // Who wins differs by run; that work still gets done does not.
        expect(tally.accepted).toBeGreaterThan(20);
    });
});
