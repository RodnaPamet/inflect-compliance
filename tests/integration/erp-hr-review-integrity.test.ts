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
