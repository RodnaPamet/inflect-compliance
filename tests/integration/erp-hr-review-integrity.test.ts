/**
 * Inflect Business P22 review: CORRECTNESS UNDER TROUBLE. The employment
 * records driven through retries, double clicks, races, backdated changes and
 * paused work, against the real database with row-level security live.
 *
 * Expected figures are counted here from the calendar and the acts made, never
 * read back from the code under test.
 */
import { Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { isValidEgn } from '@/lib/erp/hr/identifiers';
import type { ContractTermsInput, EmploymentCreateInput } from '@/lib/erp/hr/wire';
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, todayPlus, type EmployInput, type HrWorkspace } from '../helpers/erp-hr-fixtures';

const brake = { handoff: true, approval: true };
jest.mock('@/lib/erp/hr/brakes', () => ({
    get ERP_EMPLOYMENT_HANDOFF_ACTIVE() {
        return brake.handoff;
    },
    get ERP_TIME_APPROVAL_ACTIVE() {
        return brake.approval;
    },
}));

import { cancelAbsence, createAbsence, decideAbsence, listAbsences, recordAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { changeContract } from '@/app-layer/usecases/erp/hr/contracts';
import { registeredHiresInTx } from '@/app-layer/usecases/erp/hr/event-views';
import { cancelEmployment, createEmployment, endEmployment, getEmployment, linkEmploymentAccount, startEmployment, terminateEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { cancelEmploymentEvent, cancelOpenEventsInTx, escalateEmploymentEvent } from '@/app-layer/usecases/erp/hr/events';
import { readLeaveBalance, recordOpeningLeave } from '@/app-layer/usecases/erp/hr/leave';
import { readLeaveLedgerInTx } from '@/app-layer/usecases/erp/hr/leave-ledger';
import { approveTimeMonth, getTimeMonth, listTimeMonths, readApprovedTimeForPayroll, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { lockEmploymentInTx } from '@/app-layer/usecases/erp/hr/records';
import { approveShifts, planShifts, recordShift, voidShift, type RecordShiftInput } from '@/app-layer/usecases/erp/hr/shifts';
import { listHrSteps } from '@/app-layer/usecases/erp/hr/steps';
import { approveSubmission, prepareSubmission, readSubmissionPayload, stepSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { readTimeEmploymentsInTx } from '@/app-layer/usecases/erp/hr/time-employments';

const prisma = prismaTestClient();
jest.setTimeout(270_000);

const TODAY = todayPlus(0);
const NOVEMBER = '2026-11';
const MONDAY = '2026-11-02';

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
    return approveTimeMonth(ctx, period, { expectedRevision: m.revision, contentHash: m.contentHash });
};
const reopen = async (ctx: RequestContext, period = NOVEMBER) => {
    const last = await prisma.erpTimeMonthApproval.findFirstOrThrow({ where: { tenantId: ctx.tenantId, periodCode: period }, orderBy: { revision: 'desc' } });
    return reopenTimeMonth(ctx, period, { expectedVersion: last.version, reopenCause: 'A shift was missing' });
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

        const refused = await step(s.hr, await file(s, eventId, authorityId), { step: 'REJECTED', ...protocol('keep-1'), outcomeCode: 'CONTRACT_DATA_INVALID', refusalDetail: 'Synthetic refusal' });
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
        expect({
            absent: await under(randomUUID()),
            expired: await under(await variant({ validFrom: asDate(todayPlus(-30)), validTo: asDate(todayPlus(-1)) })),
            notYet: await under(await variant({ validFrom: asDate(todayPlus(2)) })),
            service: await under(await variant({ services: ['VAT_RETURN'] })),
        }).toEqual({
            absent: 'no reason (404): Authority not found.', expired: 'ERP_NAP_AUTHORITY_EXPIRED',
            notYet: 'ERP_NAP_AUTHORITY_NOT_YET_VALID', service: 'ERP_NAP_AUTHORITY_SERVICE',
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
