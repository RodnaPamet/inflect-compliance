/**
 * P22.3: SHIFTS AND THE APPROVED MONTH (Inflect Business), against the real
 * database with row-level security live.
 *
 * What the part carries: no two shifts at one time, also when they arrive
 * together; no work before the hire is registered or the person has started;
 * nobody approves their own time; a month closes only when nothing in it
 * waits, exactly as previewed, once; a reopened month keeps what was approved
 * and the next approval says what changed; payroll reads each approved line
 * once; and who was ill is told to nobody without the medical key.
 */
import { Role, type AuditLog } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { eachDay, isoWeekDay } from '@/lib/erp/hr/contracts';
import type { RequestContext } from '@/app-layer/types';

let approvalActive = true;
jest.mock('@/lib/erp/hr/brakes', () => ({
    __esModule: true,
    ERP_EMPLOYMENT_HANDOFF_ACTIVE: true,
    get ERP_TIME_APPROVAL_ACTIVE() {
        return approvalActive;
    },
}));

import { approveShifts, confirmShifts, listShifts, planShifts, recordShift, voidShift, type RecordShiftInput } from '@/app-layer/usecases/erp/hr/shifts';
import { terminateEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { approveTimeMonth, getTimeMonth, listTimeMonths, readApprovedTimeForPayroll, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { ErpShiftRecordBody } from '@/app-layer/schemas/erp/hr-time.schemas';

const prisma = prismaTestClient();
jest.setTimeout(240_000);

const NAME = 'Radka Synthetic';
const NOVEMBER = '2026-11';
// A list of months ends today and is 12 long unless asked, so it would leave November 2026 behind.
const EVERY_MONTH = { limit: 100 };

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const details = (err as { details?: { reason?: string } }).details;
        return details?.reason ?? `no reason: ${(err as Error).message}`;
    }
    return 'accepted';
}

interface Scene {
    ws: HrWorkspace;
    /** HR: every key of the domain, none of the restricted ones. */
    hr: RequestContext;
    second: RequestContext;
    /** Payroll and medical keys beside HR's. */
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
        payroll: await ws.ctxOf(await ws.addMember('payroll', Role.ADMIN, ['erp.payroll_view', 'erp.medical_view'])),
    };
}

const shift = (employmentId: string, workedOn: string, over: Partial<RecordShiftInput> = {}): RecordShiftInput => ({
    employmentId, workedOn, shiftKind: 'WORKED', startMinute: 540, endMinute: 1080, breakMinutes: 60, commandId: randomUUID(), ...over,
});

/** Work every contract day of a span and have it approved by somebody else. */
async function work(s: Scene, employmentId: string, days: string[]): Promise<string[]> {
    const ids: string[] = [];
    for (const day of days) ids.push((await recordShift(s.hr, shift(employmentId, day))).id);
    const { items } = await approveShifts(s.second, { shiftIds: ids });
    expect(items.map((i) => i.outcome)).toEqual(ids.map(() => 'APPROVED'));
    return ids;
}

const weekDays = (from: string, to: string) => eachDay(from, to).filter((d) => isoWeekDay(d) <= 5);

async function addAbsence(s: Scene, employmentId: string, kind: 'PAID_LEAVE' | 'UNPAID_LEAVE' | 'SICKNESS', day: string, decided = true) {
    const base = {
        tenantId: s.ws.tenantId, employmentId, absenceKind: kind, startsOn: asDate(day), endsOn: asDate(day), workingDays: 1,
        requestedByUserId: s.hr.userId as string,
    };
    const decision = { absenceStatus: 'APPROVED' as const, decidedByUserId: s.second.userId as string, decidedAt: new Date() };
    if (kind === 'SICKNESS') return prisma.erpAbsence.create({ data: { ...base, ...decision } });
    const a = await prisma.erpAbsence.create({ data: base });
    return decided ? prisma.erpAbsence.update({ where: { id: a.id }, data: { ...decision, version: 2 } }) : a;
}

const approveAsPreviewed = async (ctx: RequestContext, period = NOVEMBER) => {
    const m = await getTimeMonth(ctx, period);
    return approveTimeMonth(ctx, period, { expectedRevision: m.revision, contentHash: m.contentHash as string });
};

const line = (m: { lines: readonly { payCode: string }[] }, code: string) => m.lines.find((l) => l.payCode === code);

afterEach(() => {
    approvalActive = true;
});
afterAll(async () => {
    for (const ws of open.reverse()) await ws.cleanup();
    await prisma.$disconnect();
});

describe('shifts', () => {
    let s: Scene;
    let work1: string;
    beforeAll(async () => {
        s = await scene('shift');
        work1 = (await s.ws.employ({ employeeId: await s.ws.addEmployee(NAME), startOn: '2026-03-02' })).id;
    });

    it('records once per command, and refuses the command for anything else', async () => {
        const input = shift(work1, '2026-03-02');
        const first = await recordShift(s.hr, input);
        expect(first).toMatchObject({
            replayed: false, employeeName: NAME, shiftStatus: 'RECORDED', workedOn: '2026-03-02', overtimeMinutes: 0,
            startsAt: '2026-03-02T07:00:00.000Z', endsAt: '2026-03-02T16:00:00.000Z', can: { approve: true, void: true },
        });
        const again = await recordShift(s.hr, input);
        expect(again).toMatchObject({ id: first.id, replayed: true });
        expect(await reasonOf(recordShift(s.hr, { ...input, breakMinutes: 30 }))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await reasonOf(recordShift(s.second, input))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await prisma.erpShift.count({ where: { employmentId: work1, workedOn: asDate('2026-03-02') } })).toBe(1);
    });

    it('refuses a shift over another, and leaves one when six arrive together', async () => {
        expect(await reasonOf(recordShift(s.hr, shift(work1, '2026-03-02', { startMinute: 1020, endMinute: 1200, breakMinutes: 0 })))).toBe('ERP_HR_SHIFT_OVERLAP');
        // A plan does not collide with the work done under it, and touching ends do not overlap.
        expect(await reasonOf(recordShift(s.hr, shift(work1, '2026-03-02', { shiftKind: 'PLANNED' })))).toBe('accepted');
        expect(await reasonOf(recordShift(s.hr, shift(work1, '2026-03-02', { startMinute: 1080, endMinute: 1140, breakMinutes: 0 })))).toBe('accepted');
        for (const day of ['2026-04-01', '2026-04-02', '2026-04-07', '2026-04-08', '2026-04-15']) {
            const answers = await Promise.all(
                [0, 1, 2, 3, 4, 5].map((n) => reasonOf(recordShift(n % 2 ? s.hr : s.second, shift(work1, day, { startMinute: 540 + n * 10 })))),
            );
            expect(answers.filter((a) => a === 'accepted')).toHaveLength(1);
            expect(new Set(answers.filter((a) => a !== 'accepted'))).toEqual(new Set(['ERP_HR_SHIFT_OVERLAP']));
            expect(await prisma.erpShift.count({ where: { employmentId: work1, workedOn: asDate(day) } })).toBe(1);
        }
    });

    it('holds the overlap in the database, past the usecase', async () => {
        const row = (startsAt: string) => prisma.erpShift.create({
            data: {
                tenantId: s.ws.tenantId, employmentId: work1, shiftKind: 'WORKED', workedOn: asDate('2026-04-20'), startsAt: new Date(startsAt),
                endsAt: new Date('2026-04-20T15:00:00Z'), breakMinutes: 0, recordedByUserId: s.hr.userId as string,
            },
        });
        const settled = await Promise.allSettled(['06', '07', '08', '09'].map((h) => row(`2026-04-20T${h}:00:00Z`)));
        expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    });

    it('refuses time outside the employment, each with its reason', async () => {
        const start = todayPlus(20);
        const waiting = (await s.ws.employ({ employeeId: await s.ws.addEmployee('Waiting Synthetic'), startOn: start, until: 'READY_TO_START' })).id;
        const preparing = (await s.ws.employ({ employeeId: await s.ws.addEmployee('Preparing Synthetic'), startOn: start, until: 'PREPARING' })).id;
        expect(await reasonOf(recordShift(s.hr, shift(preparing, start, { shiftKind: 'PLANNED' })))).toBe('ERP_HR_NOT_REGISTERED');
        expect(await reasonOf(planShifts(s.hr, { employmentId: preparing, from: start, to: start, commandId: randomUUID() }))).toBe('ERP_HR_NOT_REGISTERED');
        expect(await reasonOf(recordShift(s.hr, shift(waiting, todayPlus(19), { shiftKind: 'PLANNED' })))).toBe('ERP_HR_SHIFT_BEFORE_REGISTERED_START');
        expect(await reasonOf(recordShift(s.hr, shift(waiting, start, { shiftKind: 'PLANNED' })))).toBe('accepted');
        // Registered and planned, but not at work: nothing was worked yet.
        expect(await reasonOf(recordShift(s.hr, shift(waiting, start)))).toBe('ERP_HR_SHIFT_BEFORE_START');
        expect(await reasonOf(recordShift(s.hr, shift(work1, '2026-03-01')))).toBe('ERP_HR_SHIFT_BEFORE_REGISTERED_START');
        expect(await reasonOf(recordShift(s.hr, shift(work1, todayPlus(3))))).toBe('ERP_HR_SHIFT_IN_FUTURE');
        await addAbsence(s, work1, 'PAID_LEAVE', '2026-05-13');
        expect(await reasonOf(recordShift(s.hr, shift(work1, '2026-05-13')))).toBe('ERP_HR_SHIFT_DURING_ABSENCE');
        expect(await reasonOf(recordShift(s.hr, shift(work1, '2026-05-14', { endMinute: 590 })))).toBe('ERP_HR_SHIFT_TIMES_INVALID');
        // And the database, asked directly.
        await expect(prisma.erpShift.create({
            data: {
                tenantId: s.ws.tenantId, employmentId: waiting, shiftKind: 'WORKED', workedOn: asDate(start), startsAt: new Date(`${start}T07:00:00Z`),
                endsAt: new Date(`${start}T15:00:00Z`), breakMinutes: 0, recordedByUserId: s.hr.userId as string,
            },
        })).rejects.toThrow('ERP_TIME_OUTSIDE_EMPLOYMENT');
    });

    it('counts overtime past the contract day, a weekend whole and a second shift after the first', async () => {
        const nine = await recordShift(s.hr, shift(work1, '2026-06-02', { endMinute: 1170 }));
        expect(nine.overtimeMinutes).toBe(90);
        expect((await recordShift(s.hr, shift(work1, '2026-06-06', { startMinute: 600, endMinute: 840, breakMinutes: 0 }))).overtimeMinutes).toBe(240);
        // Two shifts of five hours are ten hours of an eight-hour day.
        const early = await recordShift(s.hr, shift(work1, '2026-06-03', { startMinute: 480, endMinute: 780, breakMinutes: 0 }));
        const late = await recordShift(s.hr, shift(work1, '2026-06-03', { startMinute: 840, endMinute: 1140, breakMinutes: 0 }));
        expect([early.overtimeMinutes, late.overtimeMinutes]).toEqual([0, 120]);
        expect(await reasonOf(voidShift(s.hr, early.id, { expectedVersion: 1 }))).toBe('ERP_HR_SHIFT_LATER_COUNTED');
        expect((await voidShift(s.hr, late.id, { expectedVersion: 1 })).shiftStatus).toBe('VOIDED');
        expect((await voidShift(s.hr, early.id, { expectedVersion: 1 })).can).toEqual({ approve: false, void: false, confirm: false });
        expect(await reasonOf(voidShift(s.hr, early.id, { expectedVersion: 1 }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(voidShift(s.hr, early.id, { expectedVersion: 2 }))).toBe('ERP_HR_SHIFT_VOIDED');
        // The time a voided shift held is free again.
        expect(await reasonOf(recordShift(s.hr, shift(work1, '2026-06-03')))).toBe('accepted');
    });

    it('gives holiday work its own units beside the regular ones', async () => {
        // 22 September 2026 is a Tuesday and a public holiday.
        const holiday = (await s.ws.employ({ employeeId: await s.ws.addEmployee('Holiday Synthetic'), startOn: '2026-09-22' })).id;
        const made = await recordShift(s.hr, shift(holiday, '2026-09-22', { endMinute: 1140 }));
        expect(made.overtimeMinutes).toBe(60);
        await approveShifts(s.second, { shiftIds: [made.id] });
        const month = await getTimeMonth(s.hr, '2026-09');
        const mine = { lines: month.lines.filter((l) => l.employmentId === holiday) };
        expect(line(mine, 'REGULAR')).toMatchObject({ minutes: 480, days: 1 });
        expect(line(mine, 'OVERTIME')).toMatchObject({ minutes: 60, days: 0 });
        expect(line(mine, 'HOLIDAY')).toMatchObject({ minutes: 540, days: 0 });
    });

    it('counts the hours that passed on the nights the clocks change', async () => {
        const night = { startMinute: 22 * 60, endMinute: 30 * 60, breakMinutes: 0 };
        const spring = await recordShift(s.hr, shift(work1, '2026-03-28', night));
        expect(spring).toMatchObject({
            workedOn: '2026-03-28', startsAt: '2026-03-28T20:00:00.000Z', endsAt: '2026-03-29T03:00:00.000Z', overtimeMinutes: 7 * 60,
        });
        const autumn = await recordShift(s.hr, shift(work1, '2026-10-24', night));
        expect(autumn).toMatchObject({
            workedOn: '2026-10-24', startsAt: '2026-10-24T19:00:00.000Z', endsAt: '2026-10-25T04:00:00.000Z', overtimeMinutes: 9 * 60,
        });
        // A plan keeps nine o'clock on both sides of the change.
        const { items } = await planShifts(s.hr, { employmentId: work1, from: '2026-10-23', to: '2026-10-26', commandId: randomUUID() });
        expect(items.map((i) => i.startsAt)).toEqual(['2026-10-23T06:00:00.000Z', '2026-10-26T07:00:00.000Z']);
        // Across midnight a further shift that morning still collides.
        expect(await reasonOf(recordShift(s.hr, shift(work1, '2026-03-29', { startMinute: 300, endMinute: 420, breakMinutes: 0 })))).toBe('ERP_HR_SHIFT_OVERLAP');
    });

    it('plans the contract days once, without holidays, leave or what is planned already', async () => {
        await recordShift(s.hr, shift(work1, '2026-05-05', { shiftKind: 'PLANNED' }));
        const command = { employmentId: work1, from: '2026-05-01', to: '2026-05-15', commandId: randomUUID() };
        const made = await planShifts(s.hr, command);
        // 1 May and 6 May are holidays, 5 May is planned, 13 May is leave.
        expect(made.items.map((i) => i.workedOn)).toEqual(['2026-05-04', '2026-05-07', '2026-05-08', '2026-05-11', '2026-05-12', '2026-05-14', '2026-05-15']);
        expect(made.items.every((i) => i.shiftKind === 'PLANNED' && i.overtimeMinutes === 0 && !i.can.approve)).toBe(true);
        const again = await planShifts(s.hr, command);
        expect(again.replayed).toBe(true);
        expect(again.items.map((i) => i.id)).toEqual(made.items.map((i) => i.id));
        expect(await reasonOf(planShifts(s.hr, { ...command, to: '2026-05-16' }))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await reasonOf(planShifts(s.hr, { ...command, commandId: randomUUID() }))).toBe('ERP_HR_NOTHING_TO_PLAN');
        expect(await reasonOf(planShifts(s.hr, { ...command, to: '2026-07-02', commandId: randomUUID() }))).toBe('ERP_HR_PLAN_RANGE_INVALID');
    });

    it('lets nobody approve their own time, and answers each shift on its own', async () => {
        const selfId = await s.ws.addMember('self', Role.ADMIN);
        const self = await s.ws.ctxOf(selfId);
        const own = (await s.ws.employ({ employeeId: await s.ws.addEmployee('Self Synthetic'), startOn: '2026-08-03', accountUserId: selfId })).id;
        // Nobody records, plans, confirms or voids their own time either.
        expect(await reasonOf(recordShift(self, shift(own, '2026-08-03')))).toBe('ERP_HR_OWN_RECORD');
        expect(await reasonOf(planShifts(self, { employmentId: own, from: '2026-08-04', to: '2026-08-04', commandId: randomUUID() }))).toBe('ERP_HR_OWN_RECORD');
        const { items: [ownPlan] } = await planShifts(s.hr, { employmentId: own, from: '2026-08-05', to: '2026-08-05', commandId: randomUUID() });
        expect((await confirmShifts(self, { shiftIds: [ownPlan.id] })).items).toEqual([{ shiftId: ownPlan.id, outcome: 'REFUSED', code: 'ERP_HR_OWN_RECORD' }]);
        const recorded = await recordShift(s.hr, shift(own, '2026-08-03'));
        expect(await reasonOf(voidShift(self, recorded.id, { expectedVersion: recorded.version }))).toBe('ERP_HR_OWN_RECORD');
        const mine = (await listShifts(self, { employmentId: own, kind: 'WORKED' })).items[0];
        expect(mine).toMatchObject({ id: recorded.id, can: { approve: false, void: false, confirm: false } });
        const other = await recordShift(self, shift(work1, '2026-08-03'));
        const plan = await recordShift(self, shift(work1, '2026-08-04', { shiftKind: 'PLANNED' }));
        const answer = await approveShifts(self, { shiftIds: [mine.id, other.id, plan.id, 'no-such-shift'] });
        expect(answer.items).toEqual([
            { shiftId: mine.id, outcome: 'REFUSED', code: 'ERP_HR_SHIFT_OWN' },
            { shiftId: other.id, outcome: 'APPROVED', code: null },
            { shiftId: plan.id, outcome: 'REFUSED', code: 'ERP_HR_SHIFT_NOT_WORKED' },
            { shiftId: 'no-such-shift', outcome: 'REFUSED', code: 'ERP_HR_NOT_FOUND' },
        ]);
        expect(await prisma.auditLog.count({ where: { tenantId: s.ws.tenantId, action: 'AUTHZ_DENIED', userId: selfId, entityId: own } })).toBe(4);
        await expect(prisma.erpShift.update({
            where: { id: mine.id }, data: { shiftStatus: 'APPROVED', approvedByUserId: selfId, approvedAt: new Date(), version: 2 },
        })).rejects.toThrow('ERP_TIME_SELF_APPROVAL');
        expect((await approveShifts(s.second, { shiftIds: [mine.id] })).items[0].outcome).toBe('APPROVED');
        expect((await approveShifts(s.second, { shiftIds: [mine.id] })).items[0].outcome).toBe('UNCHANGED');
    });

    it('confirms a plan as worked once, for somebody else to approve', async () => {
        const e = (await s.ws.employ({ employeeId: await s.ws.addEmployee('Planned Synthetic'), startOn: '2026-08-03' })).id;
        const { items: plans } = await planShifts(s.hr, { employmentId: e, from: '2026-08-10', to: '2026-08-12', commandId: randomUUID() });
        expect(plans.map((p) => [p.can.confirm, p.can.approve])).toEqual([[true, false], [true, false], [true, false]]);
        await addAbsence(s, e, 'PAID_LEAVE', '2026-08-11');
        const worked = await recordShift(s.hr, shift(e, '2026-08-12', { startMinute: 600, endMinute: 900, breakMinutes: 0 }));
        const ids = plans.map((p) => p.id);
        const answer = await confirmShifts(s.hr, { shiftIds: [...ids, worked.id, 'no-such-shift'] });
        expect(answer.items).toEqual([
            { shiftId: ids[0], outcome: 'CONFIRMED', code: null },
            { shiftId: ids[1], outcome: 'REFUSED', code: 'ERP_HR_SHIFT_DURING_ABSENCE' },
            { shiftId: ids[2], outcome: 'REFUSED', code: 'ERP_HR_SHIFT_OVERLAP' },
            { shiftId: worked.id, outcome: 'REFUSED', code: 'ERP_HR_SHIFT_NOT_PLANNED' },
            { shiftId: 'no-such-shift', outcome: 'REFUSED', code: 'ERP_HR_NOT_FOUND' },
        ]);
        // Two people pressing at once, or one twice, leave one worked shift.
        const again = await Promise.all([s.hr, s.second].map((ctx) => confirmShifts(ctx, { shiftIds: [ids[0]] })));
        expect(again.map((a) => a.items[0].outcome)).toEqual(['UNCHANGED', 'UNCHANGED']);
        const made = await prisma.erpShift.findMany({ where: { plannedShiftId: ids[0] } });
        expect(made).toEqual([expect.objectContaining({
            shiftKind: 'WORKED', shiftStatus: 'RECORDED', recordedByUserId: s.hr.userId, employmentId: e,
            startsAt: new Date(plans[0].startsAt), endsAt: new Date(plans[0].endsAt), breakMinutes: plans[0].breakMinutes,
        })]);
        const read = (await listShifts(s.hr, { employmentId: e, from: '2026-08-10', to: '2026-08-10' })).items;
        expect(read.map((x) => [x.shiftKind, x.can.confirm, x.can.approve]).sort()).toEqual([['PLANNED', false, false], ['WORKED', false, false]]);

        // Whoever confirmed it typed nothing, so somebody else approves it: the usecase and the database both say so.
        expect((await approveShifts(s.hr, { shiftIds: [made[0].id] })).items).toEqual([{ shiftId: made[0].id, outcome: 'REFUSED', code: 'ERP_HR_SELF_APPROVAL' }]);
        await expect(prisma.erpShift.update({
            where: { id: made[0].id }, data: { shiftStatus: 'APPROVED', approvedByUserId: s.hr.userId, approvedAt: new Date(), version: 2 },
        })).rejects.toThrow('ERP_TIME_SELF_APPROVAL');
        expect((await approveShifts(s.second, { shiftIds: [made[0].id] })).items[0].outcome).toBe('APPROVED');
        // A voided confirmation counts for nothing, so the plan waits again.
        await voidShift(s.hr, made[0].id, { expectedVersion: 2 });
        expect((await confirmShifts(s.second, { shiftIds: [ids[0]] })).items[0].outcome).toBe('CONFIRMED');
    });

    it('confirms a plan with corrected times, and names only a waiting plan of that person and day', async () => {
        const e = (await s.ws.employ({ employeeId: await s.ws.addEmployee('Corrected Synthetic'), startOn: '2026-08-03' })).id;
        const { items: [first, next] } = await planShifts(s.hr, { employmentId: e, from: '2026-08-10', to: '2026-08-11', commandId: randomUUID() });
        const input = shift(e, '2026-08-10', { endMinute: 1140, plannedShiftId: first.id });
        const made = await recordShift(s.hr, input);
        expect(made).toMatchObject({ shiftKind: 'WORKED', overtimeMinutes: 60, can: { approve: false, void: true, confirm: false } });
        expect((await recordShift(s.hr, input)).replayed).toBe(true);
        const elsewhere = { startMinute: 0, endMinute: 60, breakMinutes: 0 };
        expect(await reasonOf(recordShift(s.hr, { ...input, plannedShiftId: null }))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await reasonOf(recordShift(s.hr, shift(e, '2026-08-10', { ...elsewhere, plannedShiftId: first.id })))).toBe('ERP_HR_SHIFT_CONFIRMED');
        expect(await reasonOf(recordShift(s.hr, shift(e, '2026-08-10', { ...elsewhere, plannedShiftId: next.id })))).toBe('ERP_HR_SHIFT_NOT_PLANNED');
        expect(await reasonOf(recordShift(s.hr, shift(work1, '2026-08-11', { ...elsewhere, plannedShiftId: next.id })))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(recordShift(s.hr, shift(e, '2026-08-13', { shiftKind: 'PLANNED', plannedShiftId: next.id })))).toBe('ERP_FIELD_INVALID');
        // The database holds the same for any writer.
        const row = { tenantId: s.ws.tenantId, shiftKind: 'WORKED' as const, breakMinutes: 0, recordedByUserId: s.hr.userId as string };
        const at = (day: string) => ({ workedOn: asDate(day), startsAt: new Date(`${day}T00:00:00.000Z`), endsAt: new Date(`${day}T01:00:00.000Z`) });
        await expect(prisma.erpShift.create({ data: { ...row, ...at('2026-08-12'), employmentId: e, plannedShiftId: next.id } })).rejects.toThrow('ERP_SHIFT_PLAN');
        await expect(prisma.erpShift.create({ data: { ...row, ...at('2026-08-11'), employmentId: work1, plannedShiftId: next.id } })).rejects.toThrow('ERP_SHIFT_PLAN');
        await expect(prisma.erpShift.create({ data: { ...row, ...at('2026-08-10'), employmentId: e, plannedShiftId: first.id } })).rejects.toThrow();
        expect(await prisma.erpShift.count({ where: { plannedShiftId: next.id } })).toBe(0);
    });

    it('asks the key first, and pages the list without a gap', async () => {
        const reader = await s.ws.ctxOf(await s.ws.addMember('reader', Role.READER));
        expect(await reasonOf(listShifts(reader))).toBe('ERP_HR_VIEW_REQUIRED');
        expect(await reasonOf(recordShift(reader, shift(work1, '2026-06-10')))).toBe('ERP_HR_MANAGE_REQUIRED');
        expect(await reasonOf(approveShifts(reader, { shiftIds: ['x'] }))).toBe('ERP_HR_APPROVE_REQUIRED');
        const query = { employmentId: work1, from: '2026-05-01', to: '2026-06-30' };
        const whole = await listShifts(s.hr, { ...query, limit: 100 });
        const paged: string[] = [];
        let cursor: string | undefined;
        do {
            const page = await listShifts(s.hr, { ...query, limit: 3, cursor });
            paged.push(...page.items.map((i) => i.id));
            cursor = page.nextCursor ?? undefined;
        } while (cursor);
        expect(paged.length).toBeGreaterThan(6);
        expect(paged).toEqual(whole.items.map((i) => i.id));
        expect((await listShifts(s.hr, { ...query, kind: 'WORKED', status: 'VOIDED' })).items).toHaveLength(2);
    });

    it('takes no status, approver or overtime from a request body', () => {
        for (const extra of [{ overtimeMinutes: 0 }, { shiftStatus: 'APPROVED' }, { tenantId: 'x' }]) {
            expect(ErpShiftRecordBody.safeParse({ ...shift(work1, '2026-06-10'), ...extra }).success).toBe(false);
        }
        expect(ErpShiftRecordBody.safeParse(shift(work1, '2026-06-10')).success).toBe(true);
    });
});

describe('the month', () => {
    it('is not approved while anything in it waits, and names what', async () => {
        const s = await scene('block');
        const e = await s.ws.employ({ employeeId: await s.ws.addEmployee(NAME), startOn: '2026-11-26' });
        const waiting = await recordShift(s.hr, shift(e.id, '2026-11-26'));
        const leave = await addAbsence(s, e.id, 'PAID_LEAVE', '2026-11-27', false);
        const preview = await getTimeMonth(s.hr, NOVEMBER);
        const named = (code: string, day: string) => ({ code, day, employmentId: e.id, employmentNumber: e.employmentNumber });
        expect(preview).toMatchObject({ state: 'OPEN', revision: 0, version: null, can: { approve: false, reopen: false } });
        expect(preview.blockers).toEqual([
            named('SHIFT_NOT_APPROVED', '2026-11-26'), named('LEAVE_NOT_DECIDED', '2026-11-27'), named('DAY_UNACCOUNTED', '2026-11-30'),
        ]);
        const attempt = approveTimeMonth(s.second, NOVEMBER, { expectedRevision: 0, contentHash: 'a'.repeat(64) });
        await expect(attempt).rejects.toMatchObject({ status: 409, details: { reason: 'ERP_HR_MONTH_BLOCKED', blockers: preview.blockers } });
        // The database refuses the same approval written past the usecase.
        await expect(prisma.erpTimeMonthApproval.create({
            data: { tenantId: s.ws.tenantId, bookId: s.ws.bookId, periodCode: NOVEMBER, revision: 1, contentHash: 'a'.repeat(64), approvedByUserId: s.hr.userId as string },
        })).rejects.toThrow('ERP_TIME_MONTH_STEP');

        await approveShifts(s.second, { shiftIds: [waiting.id] });
        await prisma.erpAbsence.update({
            where: { id: leave.id }, data: { absenceStatus: 'APPROVED', decidedByUserId: s.second.userId, decidedAt: new Date(), version: 2 },
        });
        await work(s, e.id, ['2026-11-30']);
        const ready = await getTimeMonth(s.second, NOVEMBER);
        expect(ready).toMatchObject({ blockers: [], can: { approve: true } });
        // Work under approved leave blocks too.
        const thisMonth = todayPlus(0).slice(0, 7);
        const current = await getTimeMonth(s.hr, thisMonth);
        if (todayPlus(0) < current.blockers[0].day!) expect(current.blockers[0]).toMatchObject({ code: 'MONTH_NOT_OVER', employmentId: null });
        expect(await reasonOf(approveTimeMonth(s.second, NOVEMBER, { expectedRevision: 1, contentHash: ready.contentHash as string }))).toBe('ERP_HR_MONTH_PREVIEW_CHANGED');
        expect(await reasonOf(getTimeMonth(s.hr, '2026-13'))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(approveTimeMonth(s.second, '2026-10', { expectedRevision: 0, contentHash: 'a'.repeat(64) }))).toBe('ERP_HR_MONTH_EMPTY');
    });

    it('freezes the month, and refuses an approval of figures that moved', async () => {
        const s = await scene('freeze');
        const e = (await s.ws.employ({ employeeId: await s.ws.addEmployee(NAME), startOn: '2026-11-26' })).id;
        const [first] = await work(s, e, weekDays('2026-11-26', '2026-11-30'));
        const preview = await getTimeMonth(s.second, NOVEMBER);
        const saturday = await recordShift(s.hr, shift(e, '2026-11-28', { startMinute: 600, endMinute: 720, breakMinutes: 0 }));
        await approveShifts(s.second, { shiftIds: [saturday.id] });
        const stale = approveTimeMonth(s.second, NOVEMBER, { expectedRevision: 0, contentHash: preview.contentHash as string });
        await expect(stale).rejects.toMatchObject({ details: { reason: 'ERP_HR_MONTH_PREVIEW_CHANGED' } });
        await expect(stale).rejects.not.toHaveProperty('details.lines');

        const approved = await approveAsPreviewed(s.second);
        expect(approved).toMatchObject({ state: 'APPROVED', revision: 1, version: 1, approvedByName: 'HR second', blockers: [], can: { approve: false, reopen: true } });
        expect(approved.lines.map((l) => [l.payCode, l.minutes, l.days, l.adjustedMinutes])).toEqual([['REGULAR', 1440, 3, 0], ['OVERTIME', 120, 0, 0]]);
        expect((await getTimeMonth(s.hr, NOVEMBER)).contentHash).toBe(approved.contentHash);

        expect(await reasonOf(recordShift(s.hr, shift(e, '2026-11-29')))).toBe('ERP_TIME_MONTH_APPROVED');
        expect(await reasonOf(voidShift(s.hr, first, { expectedVersion: 2 }))).toBe('ERP_TIME_MONTH_APPROVED');
        expect(await reasonOf(planShifts(s.hr, { employmentId: e, from: '2026-11-30', to: '2026-12-02', commandId: randomUUID() }))).toBe('ERP_TIME_MONTH_APPROVED');
        expect((await listShifts(s.hr, { employmentId: e })).items.every((i) => !i.can.void && !i.can.approve)).toBe(true);
        // The database holds each of them for any writer.
        await expect(prisma.erpShift.update({
            where: { id: first }, data: { shiftStatus: 'VOIDED', voidedByUserId: s.hr.userId, voidedAt: new Date(), version: 3 },
        })).rejects.toThrow('ERP_TIME_MONTH_APPROVED');
        const stored = await prisma.erpTimeMonthLine.findFirstOrThrow({ where: { tenantId: s.ws.tenantId } });
        await expect(prisma.erpTimeMonthLine.update({ where: { id: stored.id }, data: { minutes: 1 } })).rejects.toThrow('ERP_TIME_MONTH_FIXED');
        const months = await listTimeMonths(s.hr, EVERY_MONTH);
        expect(months.items.find((m) => m.periodCode === NOVEMBER)).toMatchObject({ state: 'APPROVED', revision: 1 });
        expect(months.items.map((m) => m.periodCode)).not.toContain('2026-10');
    });

    it('leaves one approval when several arrive together, and never one beside a late shift', async () => {
        const s = await scene('race');
        const e = (await s.ws.employ({ employeeId: await s.ws.addEmployee(NAME), startOn: '2026-11-26' })).id;
        await work(s, e, weekDays('2026-11-26', '2026-11-30'));
        for (let round = 1; round <= 4; round += 1) {
            const m = await getTimeMonth(s.second, NOVEMBER);
            const ask = (ctx: RequestContext) => reasonOf(approveTimeMonth(ctx, NOVEMBER, { expectedRevision: m.revision, contentHash: m.contentHash as string }));
            const late = shift(e, '2026-11-28', { startMinute: 60 * round, endMinute: 60 * round + 30, breakMinutes: 0 });
            const [a, b, c, recorded] = await Promise.all([ask(s.hr), ask(s.second), ask(s.payroll), reasonOf(recordShift(s.hr, late))]);
            const won = [a, b, c].filter((x) => x === 'accepted').length;
            const live = await prisma.erpTimeMonthApproval.count({ where: { tenantId: s.ws.tenantId, periodCode: NOVEMBER, approvalStatus: 'APPROVED' } });
            expect(live).toBe(won);
            // Either the month closed first and the shift was refused, or the shift came first and holds the month.
            expect([won, recorded]).toEqual(won === 1 ? [1, 'ERP_TIME_MONTH_APPROVED'] : [0, 'accepted']);
            if (won === 0) {
                expect([a, b, c]).toEqual(['ERP_HR_MONTH_BLOCKED', 'ERP_HR_MONTH_BLOCKED', 'ERP_HR_MONTH_BLOCKED']);
                const waiting = await listShifts(s.hr, { employmentId: e, status: 'RECORDED' });
                await voidShift(s.hr, waiting.items[0].id, { expectedVersion: 1 });
            } else {
                expect([a, b, c].filter((x) => x === 'ERP_HR_MONTH_ALREADY_APPROVED')).toHaveLength(2);
                await reopenTimeMonth(s.second, NOVEMBER, { expectedVersion: 1, reopenCause: 'PAYROLL_QUERY' });
            }
        }
        // Without the late shift the winner is certain.
        const m = await getTimeMonth(s.second, NOVEMBER);
        const only = await Promise.all([s.hr, s.second, s.payroll].map((ctx) =>
            reasonOf(approveTimeMonth(ctx, NOVEMBER, { expectedRevision: m.revision, contentHash: m.contentHash as string }))));
        expect(only.sort()).toEqual(['ERP_HR_MONTH_ALREADY_APPROVED', 'ERP_HR_MONTH_ALREADY_APPROVED', 'accepted']);
    });

    it('reopens for a cause, keeps what was approved, and says what changed next time', async () => {
        const s = await scene('reopen');
        const e = (await s.ws.employ({ employeeId: await s.ws.addEmployee(NAME), startOn: '2026-11-26' })).id;
        const [, friday] = await work(s, e, weekDays('2026-11-26', '2026-11-30'));
        const first = await approveAsPreviewed(s.second);
        expect(await reasonOf(reopenTimeMonth(s.second, NOVEMBER, { expectedVersion: 9, reopenCause: 'LATE_ABSENCE' }))).toBe('ERP_STALE_VERSION');
        const reopened = await reopenTimeMonth(s.second, NOVEMBER, { expectedVersion: 1, reopenCause: 'LATE_ABSENCE' });
        expect(reopened).toMatchObject({ state: 'REOPENED', revision: 1, version: 2, reopenCause: 'LATE_ABSENCE', can: { approve: true, reopen: false } });
        expect(await reasonOf(reopenTimeMonth(s.second, NOVEMBER, { expectedVersion: 2, reopenCause: 'LATE_ABSENCE' }))).toBe('ERP_HR_MONTH_NOT_APPROVED');

        // Friday turns out to have been a day of unpaid leave, and Saturday two hours of work.
        await voidShift(s.hr, friday, { expectedVersion: 2 });
        await addAbsence(s, e, 'UNPAID_LEAVE', '2026-11-27');
        const saturday = await recordShift(s.hr, shift(e, '2026-11-28', { startMinute: 600, endMinute: 720, breakMinutes: 0 }));
        await approveShifts(s.second, { shiftIds: [saturday.id] });
        const second = await approveAsPreviewed(s.second);
        expect(second).toMatchObject({ state: 'APPROVED', revision: 2, version: 1 });
        const figures = (m: typeof second) => m.lines.map((l) => [l.payCode, l.minutes, l.days, l.adjustedMinutes, l.adjustedDays]);
        expect(figures(second)).toEqual([['REGULAR', 960, 2, -480, -1], ['OVERTIME', 120, 0, 120, 0], ['ABSENCE', 480, 1, 480, 1]]);
        const old = await getTimeMonth(s.hr, NOVEMBER, { revision: 1 });
        expect(old).toMatchObject({ state: 'REOPENED', revision: 1, contentHash: first.contentHash, can: { approve: false, reopen: false } });
        expect(figures(old)).toEqual([['REGULAR', 1440, 3, 0, 0]]);
        expect(await reasonOf(getTimeMonth(s.hr, NOVEMBER, { revision: 7 }))).toBe('ERP_HR_NOT_FOUND');

        // Payroll takes the live revision only, each line once.
        const pay = await readApprovedTimeForPayroll(s.payroll, { bookId: s.ws.bookId, periodCode: NOVEMBER });
        expect(pay).toMatchObject({ revision: 2, contentHash: second.contentHash });
        expect(pay.lines.map((l) => [l.payCode, l.minutes, l.adjustedMinutes])).toEqual([['REGULAR', 960, -480], ['OVERTIME', 120, 120], ['UNPAID_LEAVE', 480, 480]]);
        expect(new Set(pay.lines.map((l) => `${l.employmentId}:${l.payCode}`)).size).toBe(pay.lines.length);
        expect(Object.keys(pay.lines[0]).sort()).toEqual(['adjustedDays', 'adjustedMinutes', 'days', 'employmentId', 'minutes', 'payCode']);
        expect(await reasonOf(readApprovedTimeForPayroll(s.hr, { bookId: s.ws.bookId, periodCode: NOVEMBER }))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
        await reopenTimeMonth(s.second, NOVEMBER, { expectedVersion: 1, reopenCause: 'WRONG_SCHEDULE' });
        expect(await reasonOf(readApprovedTimeForPayroll(s.payroll, { bookId: s.ws.bookId, periodCode: NOVEMBER }))).toBe('ERP_HR_MONTH_NOT_APPROVED');
    });

    it('stops approving under the brake, and nothing else', async () => {
        const s = await scene('brake');
        const e = (await s.ws.employ({ employeeId: await s.ws.addEmployee(NAME), startOn: '2026-10-29' })).id;
        await work(s, e, weekDays('2026-10-29', '2026-11-30'));
        await approveAsPreviewed(s.second, '2026-10');
        const ready = await getTimeMonth(s.second, NOVEMBER);
        expect(ready.can.approve).toBe(true);
        approvalActive = false;
        expect(await reasonOf(approveTimeMonth(s.second, NOVEMBER, { expectedRevision: 0, contentHash: ready.contentHash as string }))).toBe('ERP_HR_MONTH_APPROVAL_PAUSED');
        expect(await getTimeMonth(s.second, NOVEMBER)).toMatchObject({ state: 'OPEN', contentHash: ready.contentHash, can: { approve: false } });
        expect((await readApprovedTimeForPayroll(s.payroll, { bookId: s.ws.bookId, periodCode: '2026-10' })).lines).toHaveLength(1);
        const listed = (await listTimeMonths(s.hr, EVERY_MONTH)).items.filter((m) => m.periodCode <= NOVEMBER);
        expect(listed.map((m) => m.state)).toEqual(['OPEN', 'APPROVED']);
        expect(await prisma.erpTimeMonthApproval.count({ where: { tenantId: s.ws.tenantId, periodCode: NOVEMBER } })).toBe(0);
        approvalActive = true;
        expect((await approveAsPreviewed(s.second)).state).toBe('APPROVED');
    });

    it('tells nobody without the medical key who was ill, in a line, a count or the trail', async () => {
        const s = await scene('medical');
        const ill = (await s.ws.employ({ employeeId: await s.ws.addEmployee(NAME), startOn: '2026-11-25' })).id;
        const away = (await s.ws.employ({ employeeId: await s.ws.addEmployee('Leave Synthetic'), startOn: '2026-11-25' })).id;
        await work(s, ill, ['2026-11-25', '2026-11-26']);
        await work(s, away, ['2026-11-25', '2026-11-26']);
        // One person has two kinds of absence, the other one: both must read the same.
        await addAbsence(s, ill, 'SICKNESS', '2026-11-27');
        await addAbsence(s, ill, 'PAID_LEAVE', '2026-11-30');
        await addAbsence(s, away, 'PAID_LEAVE', '2026-11-27');
        await addAbsence(s, away, 'PAID_LEAVE', '2026-11-30');
        const shapes = (m: { lines: readonly { employmentId: string; payCode: string; minutes: number; days: number; adjustedMinutes: number }[] }, id: string) =>
            m.lines.filter((l) => l.employmentId === id).map((l) => [l.payCode, l.minutes, l.days, l.adjustedMinutes]);
        const preview = await getTimeMonth(s.second, NOVEMBER);
        const approved = await approveAsPreviewed(s.second);
        for (const m of [preview, approved]) {
            expect(shapes(m, ill)).toEqual([['REGULAR', 960, 2, 0], ['ABSENCE', 960, 2, 0]]);
            expect(shapes(m, ill)).toEqual(shapes(m, away));
            expect(JSON.stringify(m)).not.toMatch(/SICK|PAID_LEAVE/);
        }
        const medical = await getTimeMonth(s.payroll, NOVEMBER);
        expect(shapes(medical, ill)).toEqual([['REGULAR', 960, 2, 0], ['PAID_LEAVE', 480, 1, 0], ['SICKNESS', 480, 1, 0]]);

        const trail: AuditLog[] = await prisma.auditLog.findMany({ where: { tenantId: s.ws.tenantId } });
        expect(trail.map((r) => r.action)).toEqual(expect.arrayContaining(['ERP_SHIFT_RECORDED', 'ERP_SHIFTS_APPROVED', 'ERP_TIME_MONTH_APPROVED']));
        const text = JSON.stringify(trail);
        for (const secret of [NAME, 'Radka', 'Leave Synthetic', 'SICKNESS', 'PAID_LEAVE']) expect(text).not.toContain(secret);
        // The pay as a whole number: four digits turn up inside a random entry hash.
        expect(text).not.toMatch(/\b1850\b/);
        // Five lines were written where four are shown: no row may say how many.
        expect(await prisma.erpTimeMonthLine.count({ where: { tenantId: s.ws.tenantId } })).toBe(5);
        expect(trail.filter((r) => r.entity === 'ErpTimeMonthLine')).toEqual([]);
        expect(trail.find((r) => r.action === 'ERP_TIME_MONTH_APPROVED')?.detailsJson).toMatchObject({ employments: 2, revision: 1 });
    });

    it('counts a restricted employment without naming it to anybody but payroll', async () => {
        const s = await scene('restrict');
        const kept = (await s.ws.employ({ employeeId: await s.ws.addEmployee(NAME), startOn: '2026-11-27' })).id;
        const hidden = await s.ws.employ({ employeeId: await s.ws.addEmployee('Hidden Synthetic'), startOn: '2026-11-27' });
        await work(s, kept, ['2026-11-27', '2026-11-30']);
        const [seen] = await work(s, hidden.id, ['2026-11-27']);
        await prisma.erpEmployment.update({
            where: { id: hidden.id }, data: { restrictedAt: new Date(), restrictionBasis: 'DSAR_ERASURE', version: { increment: 1 } },
        });
        const m = await getTimeMonth(s.hr, NOVEMBER);
        expect(m.blockers).toEqual([{ code: 'DAY_UNACCOUNTED', employmentId: null, employmentNumber: null, day: null }]);
        expect(JSON.stringify(m)).not.toMatch(new RegExp(`Hidden|${hidden.employmentNumber}|${hidden.id}`));
        expect((await getTimeMonth(s.payroll, NOVEMBER)).blockers).toEqual([
            { code: 'DAY_UNACCOUNTED', employmentId: hidden.id, employmentNumber: hidden.employmentNumber, day: '2026-11-30' },
        ]);
        expect((await listShifts(s.hr)).items.map((i) => i.employmentId)).not.toContain(hidden.id);
        expect(await reasonOf(voidShift(s.hr, seen, { expectedVersion: 2 }))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(recordShift(s.hr, shift(hidden.id, '2026-11-30')))).toBe('ERP_HR_NOT_FOUND');
        const last = await recordShift(s.payroll, shift(hidden.id, '2026-11-30'));
        expect((await approveShifts(s.second, { shiftIds: [last.id] })).items[0]).toMatchObject({ outcome: 'REFUSED', code: 'ERP_HR_NOT_FOUND' });
        const other = await s.ws.ctxOf(await s.ws.addMember('payroll-two', Role.ADMIN, ['erp.payroll_view']));
        await approveShifts(other, { shiftIds: [last.id] });
        expect((await getTimeMonth(s.second, NOVEMBER)).lines.map((l) => l.employmentId)).toEqual([kept]);
        expect(await reasonOf(approveAsPreviewed(s.second))).toBe('ERP_HR_MONTH_NEEDS_PAYROLL_VIEW');
        await approveAsPreviewed(s.payroll);
        const pay = await readApprovedTimeForPayroll(s.payroll, { bookId: s.ws.bookId, periodCode: NOVEMBER });
        expect(new Set(pay.lines.map((l) => l.employmentId))).toEqual(new Set([kept, hidden.id]));
    });

    it('warns of a hire whose record is not registered, in the months they were to be in, without holding one', async () => {
        const s = await scene('unregistered');
        const kept = (await s.ws.employ({ employeeId: await s.ws.addEmployee(NAME), startOn: '2026-11-27' })).id;
        await work(s, kept, ['2026-11-27', '2026-11-30']);
        const waiting = async (startOn: string) => s.ws.employ({ employeeId: await s.ws.addEmployee('Waiting Synthetic'), startOn, until: 'PREPARING' });
        const [named, , hidden] = [await waiting('2026-11-30'), await waiting('2026-12-01'), await waiting('2026-11-16')];
        const before = await getTimeMonth(s.hr, NOVEMBER);
        expect(before.warnings.map((w) => [w.code, w.employmentId, w.day])).toEqual([
            ['HIRE_NOT_REGISTERED', named.id, '2026-11-30'], ['HIRE_NOT_REGISTERED', hidden.id, '2026-11-16'],
        ]);
        await prisma.erpEmployment.update({
            where: { id: hidden.id }, data: { restrictedAt: new Date(), restrictionBasis: 'DSAR_ERASURE', version: { increment: 1 } },
        });
        // Nothing waits for a restricted hire here, so nobody but payroll is told that there is one.
        const m = await getTimeMonth(s.hr, NOVEMBER);
        expect(m.warnings).toEqual([{ code: 'HIRE_NOT_REGISTERED', employmentId: named.id, employmentNumber: named.employmentNumber, day: '2026-11-30' }]);
        expect(JSON.stringify(m)).not.toMatch(new RegExp(`${hidden.employmentNumber}|${hidden.id}`));
        expect((await getTimeMonth(s.payroll, NOVEMBER)).warnings.map((w) => w.employmentId)).toEqual([named.id, hidden.id]);
        // It is no part of what is approved: the hash is the same with them and without them.
        expect([m.blockers, m.contentHash]).toEqual([[], before.contentHash]);
        expect((await approveAsPreviewed(s.second)).state).toBe('APPROVED');
    });

    it('no longer warns of a registered hire whose employment ended before it began', async () => {
        const s = await scene('never-came');
        const hire = await s.ws.employ({ employeeId: await s.ws.addEmployee('Never Came Synthetic'), startOn: '2026-11-30', until: 'REGISTERED' });
        const codes = async () => (await getTimeMonth(s.hr, NOVEMBER)).warnings.map((w) => w.code);
        expect(await codes()).toEqual(['HIRE_COPY_NOT_GIVEN']);
        const { version } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: hire.id } });
        const ended = await terminateEmployment(s.hr, hire.id, { occurredOn: '2026-11-28', effectiveOn: '2026-11-28', terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: version });
        expect([ended.status, ended.endedOn]).toEqual(['PREPARING', '2026-11-28']);
        expect(await codes()).toEqual([]);
    });

    it('warns of a hire only once their start has passed', async () => {
        const s = await scene('start-ahead');
        const starts = [-1, 0, 1].map(todayPlus);
        const hires = [];
        for (const startOn of starts) hires.push((await s.ws.employ({ employeeId: await s.ws.addEmployee('Waiting Synthetic'), startOn, until: 'PREPARING' })).id);
        const warned = new Set<string>();
        for (const month of new Set(starts.map((d) => d.slice(0, 7)))) for (const w of (await getTimeMonth(s.hr, month)).warnings) warned.add(w.employmentId as string);
        expect([...warned]).toEqual([hires[0]]);
    });

    it('shows another workspace nothing, and a workspace without ERP no door', async () => {
        const a = await scene('iso-a');
        const b = await scene('iso-b');
        const e = (await a.ws.employ({ employeeId: await a.ws.addEmployee(NAME), startOn: '2026-11-27' })).id;
        const [id] = await work(a, e, ['2026-11-27', '2026-11-30']);
        await approveAsPreviewed(a.second);
        expect((await listShifts(b.payroll)).items).toEqual([]);
        expect((await listTimeMonths(b.payroll)).items).toEqual([]);
        expect(await reasonOf(recordShift(b.payroll, shift(e, '2026-11-28')))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(voidShift(b.payroll, id, { expectedVersion: 2 }))).toBe('ERP_HR_NOT_FOUND');
        expect((await approveShifts(b.payroll, { shiftIds: [id] })).items[0].code).toBe('ERP_HR_NOT_FOUND');
        const theirs = { bookId: a.ws.bookId };
        expect(await reasonOf(getTimeMonth(b.payroll, NOVEMBER, theirs))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(reopenTimeMonth(b.payroll, NOVEMBER, { ...theirs, expectedVersion: 1, reopenCause: 'PAYROLL_QUERY' }))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(readApprovedTimeForPayroll(b.payroll, { ...theirs, periodCode: NOVEMBER }))).toBe('ERP_HR_NOT_FOUND');
        const off = await openHrWorkspace(prisma, 'iso-off', { erpOff: true });
        open.push(off);
        const outside = await off.ctxOf(await off.addMember('hr', Role.OWNER, ['erp.payroll_view']));
        await expect(listShifts(outside)).rejects.toMatchObject({ status: 404 });
        await expect(getTimeMonth(outside, NOVEMBER)).rejects.toMatchObject({ status: 404 });
        // No key reaches these records, whatever it carries.
        const key = { ...a.payroll, apiKeyId: 'key-1', actorType: 'API_KEY' as const };
        await expect(listShifts(key)).rejects.toMatchObject({ status: 403 });
    });
});
