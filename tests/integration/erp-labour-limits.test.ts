/**
 * THE LABOUR CODE'S LIMITS ON THE REAL DATABASE (Inflect Business P32.3), with
 * a clock in February 2027 and made-up people: overtime that passes a limit is
 * kept and paid, and holds the month until somebody answers for it; the book
 * and the report say what was approved and paid; leave lapses, and a leaver is
 * paid only what has not.
 *
 * Worked out by hand: 1,850.00 over January's 20 working days of 8 hours is
 * 11.5625 an hour. Four hours of overtime on a working day at +50% are 69.38
 * (11.5625 x 4 x 1.5 = 69.375), five on a Saturday at +75% are 101.17
 * (101.171875), and two on New Year's Day at +100% are 46.25.
 */
import { randomUUID } from 'crypto';
import { Prisma, Role, type PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { prismaTestClient } from '../helpers/db';
import { openHrWorkspace, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { monthDays, openPayrollShop, reasonOf, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import { requestMyLeave, readLeaveBalance, readMyLeave, recordOpeningLeave } from '@/app-layer/usecases/erp/hr/leave';
import { decideAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { readLeaveStatements, recordLeaveStatement } from '@/app-layer/usecases/erp/hr/leave-statements';
import { changeContract } from '@/app-layer/usecases/erp/hr/contracts';
import { createEmployment, getEmployment, terminateEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { labourRecordsInTx } from '@/app-layer/usecases/erp/hr/labour-records';
import { approveTimeMonth, getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { acknowledgeOvertime, readOvertimeMonth, recordOvertimeCase } from '@/app-layer/usecases/erp/hr/overtime';
import { decideErpOvertimeAgreement, listErpOvertimeAgreements, proposeErpOvertimeAgreement } from '@/app-layer/usecases/erp/hr/payroll/overtime-agreements';
import { exportErpOvertimeBook, readErpOvertimeBook } from '@/app-layer/usecases/erp/hr/payroll/overtime-book';
import { getErpPayslip } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import { approveShifts, recordShift, voidShift } from '@/app-layer/usecases/erp/hr/shifts';
import { runInTenantContext } from '@/lib/db-context';
import { scheduledDaysIn } from '@/lib/erp/hr/contracts';
import { isValidEgn } from '@/lib/erp/hr/identifiers';
import type { OvertimeCaseInput } from '@/lib/erp/hr/labour-wire';
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);

const JANUARY = '2027-01';
const NOW = new Date('2027-02-08T09:00:00Z');
const REAL_TIMERS = [
    'setTimeout', 'setInterval', 'setImmediate', 'nextTick', 'queueMicrotask', 'clearTimeout', 'clearInterval', 'clearImmediate', 'performance', 'hrtime',
] as const;
const NEW_YEAR = '2027-01-01';
const TUESDAY = '2027-01-05';
const SATURDAY = '2027-01-16';
const command = () => `cmd-${randomUUID()}`;

let shop: PayrollShop;
let worker: PaidPerson;
let account: string;
let leaver: PaidPerson;
let shifts: Record<string, string>;
/** Another workspace: leave only. */
let home: HrWorkspace;
let hr: RequestContext;
let second: RequestContext;
interface Hired { readonly id: string; readonly ctx: RequestContext; readonly employeeId: string }
let veteran: Hired;
let firstJob: Hired;
let broughtIn: Hired;
let young: Hired;
/** One person, hired again after they left. */
let returned: readonly [Hired, { readonly id: string }];

/** A valid ЕГН of somebody born on 9 March 2010, who turns 18 in 2028. */
function minorEgn(serial: number): string {
    const base = `104309${String(serial).padStart(3, '0')}`;
    return Array.from({ length: 10 }, (_, c) => `${base}${c}`).filter(isValidEgn)[0];
}
const order = (over: Partial<OvertimeCaseInput> = {}): OvertimeCaseInput => ({
    overtimeCase: 6, orderNumber: 'З-1', orderedOn: '2027-01-01', person: 'NOT_PROTECTED', agreedOn: null, restDayOn: null, expectedNo: 0, ...over,
});
const month = async (ctx = shop.preparer) => readOvertimeMonth(ctx, JANUARY, { bookId: shop.ws.bookId });
const of = async (who: PaidPerson, ctx = shop.preparer) => {
    const found = (await month(ctx)).people.filter((p) => p.employmentId === who.id)[0];
    return { ...found, codes: found?.findings.map((f) => `${f.code} ${f.day}`) };
};
const blockers = async () => (await getTimeMonth(shop.preparer, JANUARY, { bookId: shop.ws.bookId })).blockers.map((b) => b.code);
const approve = async () => {
    const m = await getTimeMonth(shop.preparer, JANUARY, { bookId: shop.ws.bookId });
    return approveTimeMonth(shop.preparer, JANUARY, { bookId: shop.ws.bookId, expectedRevision: m.revision, contentHash: m.contentHash ?? '0'.repeat(64) });
};
const answer = async (who: PaidPerson, ctx = shop.preparer) => {
    const at = await of(who);
    return acknowledgeOvertime(ctx, JANUARY, who.id, { findingsHash: at.findingsHash, reason: 'Broken machine; no other shift could take it', expectedNo: at.acknowledgement?.recordNo ?? 0 });
};

beforeAll(async () => {
    shop = await openPayrollShop(prisma, 'labour', [JANUARY, '2027-02']);
    account = await shop.ws.addMember('worker', Role.ADMIN, ['erp.payroll_view']);
    worker = await shop.person('Synthetic Worker', { startOn: '2026-07-01', accountUserId: account });
    leaver = await shop.person('Synthetic Leaver', { startOn: '2024-01-08' });
    home = await openHrWorkspace(prisma, 'labour-leave');
    hr = await home.ctxOf(await home.addMember('hr', Role.ADMIN, ['erp.medical_view']));
    second = await home.ctxOf(await home.addMember('second', Role.ADMIN));
    const hire = async (label: string, startOn: string): Promise<Hired> => {
        const userId = await home.addMember(label, Role.READER);
        const employeeId = await home.addEmployee(`Synthetic ${label}`);
        const e = await home.employ({ employeeId, startOn, accountUserId: userId });
        return { id: e.id, ctx: await home.ctxOf(userId), employeeId };
    };
    veteran = await hire('veteran', '2024-01-08');
    firstJob = await hire('first job', '2026-12-01');
    broughtIn = await hire('brought in', '2026-01-05');
    young = await hire('young', '2026-12-01');
    const first = await hire('returned', '2026-12-01');
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.$executeRaw`UPDATE "ErpEmployment" SET "endedOn" = '2027-02-02', "status" = 'ENDED', "version" = "version" + 1 WHERE "id" = ${first.id}`;
    });
    returned = [first, await home.employ({ employeeId: first.employeeId, startOn: '2027-02-03' })];
    const by = hr.userId as string;
    await prisma.erpEmployeeStatutoryRecord.create({
        data: {
            tenantId: home.tenantId, employeeId: young.employeeId, statutoryName: 'Измислено Младо Лице', identifierKind: 'EGN', personalIdentifier: minorEgn(2),
            personalIdentifierHash: 'f'.repeat(64), createdByUserId: by, updatedByUserId: by,
        },
    });
    // Hired on the real clock, which the database holds an authority to.
    jest.useFakeTimers({ now: NOW, advanceTimers: true, doNotFake: [...REAL_TIMERS] });
    const off = monthDays(JANUARY).filter((d) => !isWorkingDay(d));
    await shop.work([leaver], JANUARY, off);
    await shop.work([worker], JANUARY, [...off, TUESDAY]);
    shifts = {};
    // 09:00 to 22:00, 09:00 to 14:00 on a day of rest, and 09:00 to 20:00 on New Year's Day; an hour's break but on the Saturday.
    for (const [day, endMinute, breakMinutes] of [[NEW_YEAR, 1200, 60], [TUESDAY, 1320, 60], [SATURDAY, 840, 0]] as const) {
        shifts[day] = (await recordShift(shop.hr, { employmentId: worker.id, shiftKind: 'WORKED', workedOn: day, startMinute: 540, endMinute, breakMinutes, commandId: command() })).id;
    }
    await approveShifts(shop.approver, { shiftIds: Object.values(shifts) });
});
afterAll(async () => {
    await shop?.close();
    await home?.cleanup();
    jest.useRealTimers();
    await prisma.$disconnect();
});

describe('a month with overtime past a limit', () => {
    it('keeps every hour, says what was found, and waits', async () => {
        const at = await of(worker);
        expect(at.codes).toEqual([`CASE_NOT_RECORDED ${NEW_YEAR}`, `CASE_NOT_RECORDED ${TUESDAY}`, `TWO_DAYS ${TUESDAY}`, `CASE_NOT_RECORDED ${SATURDAY}`]);
        expect(at.shifts.map((s) => [s.workedOn, s.workingDayMinutes, s.restDayMinutes, s.holidayMinutes, s.nightMinutes])).toEqual([
            [NEW_YEAR, 0, 0, 120, 0], [TUESDAY, 240, 0, 0, 0], [SATURDAY, 0, 300, 0, 0],
        ]);
        expect(at.use).toMatchObject({ yearMinutes: 660, monthMinutes: 660, yearLimitMinutes: 9_000, twoDaysMinutes: 240 });
        expect(await blockers()).toEqual(['OVERTIME_NOT_ACKNOWLEDGED']);
        expect(await reasonOf(approve())).toBe('ERP_HR_MONTH_BLOCKED');
    });

    it('takes the case and the order of each shift once, from somebody else', async () => {
        const made = await recordOvertimeCase(shop.hr, shifts[TUESDAY], order());
        expect(made).toMatchObject({ caseNo: 1, replayed: false });
        expect(await recordOvertimeCase(shop.hr, shifts[TUESDAY], order())).toMatchObject({ caseNo: 1, replayed: true });
        expect(await reasonOf(recordOvertimeCase(shop.hr, shifts[TUESDAY], order({ overtimeCase: 5 })))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(recordOvertimeCase(await shop.ws.ctxOf(account), shifts[SATURDAY], order()))).toBe('ERP_HR_OWN_RECORD');
        for (const wrong of [
            { orderedOn: '2027-01-17' }, { person: 'AGREED_IN_WRITING' as const }, { agreedOn: '2027-01-04' }, { person: 'AGREED_IN_WRITING' as const, agreedOn: '2027-01-18' },
            { restDayOn: '2027-01-17' }, { restDayOn: '2027-01-25' }, { orderNumber: '   ' },
        ]) expect([wrong, await reasonOf(recordOvertimeCase(shop.hr, shifts[SATURDAY], order(wrong)))]).toEqual([wrong, 'ERP_FIELD_INVALID']);
        await recordOvertimeCase(shop.hr, shifts[SATURDAY], order({ orderNumber: 'З-2', orderedOn: '2027-01-15', restDayOn: '2027-01-18' }));
        await recordOvertimeCase(shop.hr, shifts[NEW_YEAR], order({ orderNumber: 'З-0', orderedOn: '2026-12-30' }));
        expect((await of(worker)).codes).toEqual([`TWO_DAYS ${TUESDAY}`]);
        // No audit row says which order, and none says what was stated of the person.
        const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, action: 'ERP_OVERTIME_CASE_RECORDED' }, select: { details: true, detailsJson: true } }));
        expect(audit).not.toMatch(/З-|NOT_PROTECTED/);
    });

    it('leaves the limits out for urgent public work, and only then', async () => {
        await recordOvertimeCase(shop.hr, shifts[TUESDAY], order({ overtimeCase: 4, expectedNo: 1 }));
        expect((await of(worker))).toMatchObject({ codes: [], use: { monthMinutes: 420, outsideLimitsMinutes: 240 } });
        expect(await blockers()).toEqual([]);
        await recordOvertimeCase(shop.hr, shifts[TUESDAY], order({ expectedNo: 2 }));
        expect((await of(worker)).codes).toEqual([`TWO_DAYS ${TUESDAY}`]);
    });

    it('finds the same last record when a year of shifts is asked about at once', async () => {
        const read = (keys: string[]) => runInTenantContext(shop.hr, (db) => labourRecordsInTx(db, shop.ws.tenantId, 'OVERTIME_CASE', [worker.id], keys));
        const few = await read(Object.values(shifts));
        expect([few.get(worker.id)?.size, few.get(worker.id)?.get(shifts[TUESDAY])?.recordNo]).toEqual([3, 3]);
        expect(await read([...Object.values(shifts), ...Array.from({ length: 40_000 }, (_, i) => `no-such-shift-${i}`)])).toEqual(few);
    });

    it('goes on once somebody else answers with a reason, for these findings alone', async () => {
        const at = await of(worker);
        const mine = await shop.ws.ctxOf(account);
        expect(at.can).toEqual({ recordCase: true, acknowledge: true, needsCase: false });
        expect((await of(worker, mine)).can).toEqual({ recordCase: false, acknowledge: false, needsCase: false });
        expect(await reasonOf(answer(worker, mine))).toBe('ERP_HR_OWN_RECORD');
        expect(await reasonOf(acknowledgeOvertime(shop.preparer, JANUARY, worker.id, { findingsHash: 'a'.repeat(64), reason: 'x', expectedNo: 0 }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(acknowledgeOvertime(shop.preparer, JANUARY, worker.id, { findingsHash: at.findingsHash, reason: '  ', expectedNo: 0 }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(acknowledgeOvertime(shop.preparer, JANUARY, leaver.id, { findingsHash: at.findingsHash, reason: 'x', expectedNo: 0 }))).toBe('ERP_LABOUR_NOTHING_TO_ANSWER');
        expect(await answer(worker)).toMatchObject({ replayed: false, acknowledgement: { recordNo: 1, current: true }, can: { acknowledge: false } });
        expect(await blockers()).toEqual([]);

        // Something else is found, so the answer no longer covers the month.
        await recordOvertimeCase(shop.hr, shifts[SATURDAY], order({ orderNumber: 'З-2', orderedOn: '2027-01-15', person: 'NOT_ALLOWED', expectedNo: 1 }));
        expect(await of(worker)).toMatchObject({ codes: [`TWO_DAYS ${TUESDAY}`, `PERSON_NOT_ALLOWED ${SATURDAY}`], acknowledgement: { current: false } });
        expect(await blockers()).toEqual(['OVERTIME_NOT_ACKNOWLEDGED']);
        await recordOvertimeCase(shop.hr, shifts[SATURDAY], order({ orderNumber: 'З-2', orderedOn: '2027-01-15', restDayOn: '2027-01-18', expectedNo: 2 }));
        expect(await blockers()).toEqual([]);

        // The reason is stored sealed.
        const [row] = await prisma.$queryRaw<Array<{ f: string }>>`SELECT "labourFacts" AS f FROM "ErpLabourRecord" WHERE "tenantId" = ${shop.ws.tenantId} AND "recordKind" = 'OVERTIME_ACKNOWLEDGED'`;
        expect(row.f).toMatch(/^v[12]:/);
    });
});

it('pays each kind of day its own rate, and a leaver only the leave that did not lapse', async () => {
    await terminateEmployment(shop.hr, leaver.id, {
        occurredOn: '2027-01-29', effectiveOn: '2027-01-29', terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: (await getEmployment(shop.hr, leaver.id)).version,
    });
    await approve();
    const { runId } = await shop.pay(JANUARY);
    const slipOf = async (who: PaidPerson) => getErpPayslip(shop.preparer, (await prisma.erpPayslip.findFirstOrThrow({ where: { runId, employmentId: who.id }, select: { id: true } })).id);
    const paid = await slipOf(worker);
    expect(paid.isolation).toBeNull();
    expect((paid.lines ?? []).filter((l) => l.key.startsWith('overtime')).map((l) => [l.code, l.amountMinor])).toEqual([
        ['OVERTIME', 6_938], ['OVERTIME_REST_DAY', 10_117], ['OVERTIME_HOLIDAY', 4_625],
    ]);
    // 20 days of 2025, 20 of 2026 and one twelfth of 2027's; the days of 2024 lapsed on 31 December 2026.
    const left = await slipOf(leaver);
    expect(left.input).toMatchObject({ unusedLeaveDays: 42, yearScheduledDays: 249 });
    expect(left.lines?.some((l) => l.code === 'UNUSED_LEAVE' && l.amountMinor > 0)).toBe(true);
});

describe('the book and the report', () => {
    const query = { year: 2027 } as const;

    it('says who, by which order, when, and what was paid', async () => {
        const book = await readErpOvertimeBook(shop.preparer, shop.ws.bookId, 2027);
        expect(book.rows.map((r) => [r.statutoryName, r.orderNumber, r.overtimeCase, r.startsAt, r.endsAt, r.minutes, r.dayKind, r.amountMinor, r.restDayOn])).toEqual([
            ['Synthetic Worker', 'З-0', 6, '2027-01-01T16:00:00.000Z', '2027-01-01T18:00:00.000Z', 120, 'HOLIDAY', 4_625, null],
            ['Synthetic Worker', 'З-1', 6, '2027-01-05T16:00:00.000Z', '2027-01-05T20:00:00.000Z', 240, 'WORKING_DAY', 6_938, null],
            ['Synthetic Worker', 'З-2', 6, '2027-01-16T07:00:00.000Z', '2027-01-16T12:00:00.000Z', 300, 'REST_DAY', 10_117, '2027-01-18'],
        ]);
        expect(book.report).toMatchObject({
            dueOn: '2028-01-31', people: 1, minutes: 660, workingDayMinutes: 240, restDayMinutes: 300, holidayMinutes: 120, nightMinutes: 0,
            byCase: [{ overtimeCase: 6, people: 1, minutes: 660 }], overYearLimit: 0, yearHours: 150, openMonths: [], withoutOrder: 0, withoutAmount: 0,
        });
        expect((await readErpOvertimeBook(shop.preparer, shop.ws.bookId, 2026)).rows).toEqual([]);
    });

    it('comes as a table and on paper, each reading on record, to nobody without the payroll key', async () => {
        const csv = await exportErpOvertimeBook(shop.preparer, shop.ws.bookId, { ...query, form: 'BOOK_CSV' }, 'bg', NOW);
        const lines = String(csv.body).split('\n');
        expect(lines).toHaveLength(4);
        expect(lines[2]).toBe('"Synthetic Worker","З-1 / 01.01.2027 г.","т. 6, довършване на започната работа","05.01.2027 г. 18:00","05.01.2027 г. 22:00","4:00","работен ден","69.38",""');
        for (const form of ['BOOK_PDF', 'REPORT_PDF'] as const) {
            const pdf = await exportErpOvertimeBook(shop.preparer, shop.ws.bookId, { ...query, form }, 'bg', NOW);
            expect([pdf.mimeType, (pdf.body as Buffer).subarray(0, 5).toString()]).toEqual(['application/pdf', '%PDF-']);
        }
        const reads = await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, action: 'ERP_OVERTIME_BOOK_READ' }, select: { detailsJson: true }, orderBy: { createdAt: 'asc' } });
        expect(reads.map((r) => (r.detailsJson as { form: string }).form)).toEqual(['SCREEN', 'SCREEN', 'BOOK_CSV', 'BOOK_PDF', 'REPORT_PDF']);
        expect(await reasonOf(readErpOvertimeBook(shop.hr, shop.ws.bookId, 2027))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
        expect(await reasonOf(readErpOvertimeBook(shop.preparer, shop.ws.bookId, 27))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(readErpOvertimeBook(shop.preparer, home.bookId, 2027))).toBe('ERP_HR_NOT_FOUND');
    });

    it('names a month that was opened again, and leaves it out', async () => {
        const at = await prisma.erpTimeMonthApproval.findFirstOrThrow({ where: { tenantId: shop.ws.tenantId, periodCode: JANUARY }, orderBy: { revision: 'desc' } });
        await reopenTimeMonth(shop.preparer, JANUARY, { bookId: shop.ws.bookId, expectedVersion: at.version, reopenCause: 'PAYROLL_QUERY' });
        expect(await readErpOvertimeBook(shop.preparer, shop.ws.bookId, 2027)).toMatchObject({ rows: [], report: { minutes: 0, openMonths: [JANUARY] } });
        await approve();
        expect((await readErpOvertimeBook(shop.preparer, shop.ws.bookId, 2027)).rows).toHaveLength(3);
    });
});

it('raises the yearly limit by a collective agreement two people agreed on, from its year', async () => {
    const { bookId } = shop.ws;
    const input = { fromYear: 2027, yearHours: 200, sourceReference: 'SYN-AGREEMENT', expectedNumber: 0 };
    for (const yearHours of [149, 301]) expect(await reasonOf(proposeErpOvertimeAgreement(shop.preparer, bookId, { ...input, yearHours }))).toBe('ERP_FIELD_INVALID');
    const [made] = (await proposeErpOvertimeAgreement(shop.preparer, bookId, input)).agreements;
    expect((await proposeErpOvertimeAgreement(shop.preparer, bookId, input)).replayed).toBe(true);
    expect(await reasonOf(proposeErpOvertimeAgreement(shop.preparer, bookId, { ...input, yearHours: 250 }))).toBe('ERP_STALE_VERSION');
    expect((await month()).yearHours).toBe(150);
    expect(await reasonOf(decideErpOvertimeAgreement(shop.preparer, made.id, { expectedVersion: 1, decision: 'APPROVED' }))).toBe('ERP_PAYROLL_SELF_APPROVAL');
    await decideErpOvertimeAgreement(shop.approver, made.id, { expectedVersion: 1, decision: 'APPROVED' });
    expect((await month()).yearHours).toBe(200);
    expect((await readOvertimeMonth(shop.preparer, '2026-12', { bookId })).yearHours).toBe(150);
    expect((await readOvertimeMonth(shop.preparer, JANUARY, {})).bookId).toBe(bookId);
    // An agreement that ended is a proposal of 150 hours.
    const [ended] = (await proposeErpOvertimeAgreement(shop.preparer, bookId, { ...input, yearHours: 150, expectedNumber: 1 })).agreements;
    await decideErpOvertimeAgreement(shop.approver, ended.id, { expectedVersion: 1, decision: 'APPROVED' });
    expect((await month()).yearHours).toBe(150);
    expect((await listErpOvertimeAgreements(shop.preparer, bookId)).agreements.map((a) => [a.agreementNumber, a.status])).toEqual([[2, 'APPROVED'], [1, 'APPROVED']]);
    await expect(prisma.erpOvertimeAgreement.update({ where: { id: made.id }, data: { yearHours: 300 } })).rejects.toThrow('ERP_LABOUR_RECORD_FIXED');
});

it('counts on for somebody hired again, under the contract of the day', async () => {
    const [first, second] = returned;
    for (const [e, workedOn] of [[first, '2027-02-02'], [second, '2027-02-03']] as const) {
        const s = await recordShift(hr, { employmentId: e.id, shiftKind: 'WORKED', workedOn, startMinute: 540, endMinute: 1_180, breakMinutes: 60, commandId: command() });
        await recordOvertimeCase(hr, s.id, order({ orderedOn: '2027-02-01' }));
    }
    const people = (await readOvertimeMonth(hr, '2027-02', { bookId: home.bookId })).people;
    expect([first, second].map((e) => people.filter((p) => p.employmentId === e.id)[0]).map((p) => [p.findings.map((f) => `${f.code} ${f.day} ${f.minutes}`), p.use.monthMinutes])).toEqual([[[], 200], [['TWO_DAYS 2027-02-03 200'], 200]]);
});

describe('somebody under 18', () => {
    const contract = (annualLeaveDays: number, effectiveFrom = '2027-02-09') => ({
        signedOn: '2027-02-08', effectiveFrom, positionTitle: 'Helper', occupationCode: '43212005', contractBasis: 'INDEFINITE' as const, workDays: [1, 2, 3, 4, 5],
        dailyMinutes: 420, startMinute: 540, breakMinutes: 60, annualLeaveDays,
    });

    it('has at least 26 days of leave, and the year they turn 18 too', async () => {
        const employeeId = await shop.ws.addEmployee('Synthetic Minor');
        const create = (days: number) => createEmployment(shop.preparer, {
            bookId: shop.ws.bookId, employeeId, profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: command(),
            contract: { ...contract(days), baseSalary: '900.00', salaryCurrency: 'EUR' },
            statutory: { statutoryName: 'Измислено Малолетно Лице', identifierKind: 'EGN', personalIdentifier: minorEgn(1) },
        });
        expect(await reasonOf(create(25))).toBe('ERP_HR_LEAVE_DAYS_MINOR');
        const made = await create(26);
        const change = (ctx: RequestContext, days: number, from: string) =>
            changeContract(ctx, made.id, { changeKind: 'AMENDMENT', terms: contract(days, from), commandId: command(), expectedVersion: made.version });
        expect(await reasonOf(change(shop.preparer, 20, '2028-12-31'))).toBe('ERP_HR_LEAVE_DAYS_MINOR');
        // Whoever may not read the identity is not told an age.
        expect(await reasonOf(change(shop.hr, 20, '2029-01-01'))).toBe('accepted');
    });

    it('may work no overtime, whatever was stated', async () => {
        const s = await recordShift(hr, { employmentId: young.id, shiftKind: 'WORKED', workedOn: '2027-02-02', startMinute: 540, endMinute: 1_140, breakMinutes: 60, commandId: command() });
        const payroll = await home.ctxOf(await home.addMember('payroll', Role.ADMIN, ['erp.payroll_view']));
        const as = async (ctx: RequestContext) => (await readOvertimeMonth(ctx, '2027-02', { bookId: home.bookId })).people.filter((p) => p.employmentId === young.id)[0];
        // Whoever may not read an ЕГН is told of no age: nothing was stated, so a case is asked for first.
        const before = await as(hr);
        expect([before.findings.map((f) => f.code), before.can]).toEqual([['CASE_NOT_RECORDED'], { recordCase: true, acknowledge: false, needsCase: true }]);
        expect((await as(payroll)).findings.map((f) => f.code)).toEqual(['CASE_NOT_RECORDED', 'PERSON_NOT_ALLOWED']);
        expect((await as(payroll)).can).toMatchObject({ acknowledge: true, needsCase: false });
        expect(await reasonOf(acknowledgeOvertime(hr, '2027-02', young.id, { findingsHash: before.findingsHash, reason: 'x', expectedNo: 0 }))).toBe('ERP_LABOUR_CASE_FIRST');
        await recordOvertimeCase(hr, s.id, order({ orderedOn: '2027-02-01' }));
        // And then it reads as it would of anybody somebody stated this about.
        for (const [ctx, said] of [[hr, 'NOT_ALLOWED'], [payroll, 'NOT_PROTECTED']] as const) {
            const after = await as(ctx);
            expect([after.findings.map((f) => f.code), after.shifts[0].stated?.person]).toEqual([['PERSON_NOT_ALLOWED'], said]);
        }
    });
});

describe('paid leave by its year', () => {
    const ask = (ctx: RequestContext, startsOn: string, endsOn: string) =>
        requestMyLeave(ctx, { absenceKind: 'PAID_LEAVE', startsOn, endsOn, commandId: command() }, NOW);

    it('lapses two years after its year, unless it was postponed', async () => {
        const e = veteran;
        const at = await readLeaveBalance(hr, e.id, NOW);
        // 20 days a year, rounded to a whole day for 2024, which began on 8 January.
        expect(at.years.map((y) => [y.year, y.given, y.lapsed, y.left, y.lapsesAfter])).toEqual([
            [2024, 20, 20, 0, null], [2025, 20, 0, 20, '2027-12-31'], [2026, 20, 0, 20, '2028-12-31'], [2027, 20, 0, 20, '2029-12-31'],
        ]);
        expect(at).toMatchObject({ available: 60, lapsed: 20 });
        expect(at.notices.map((n) => [n.code, n.year, n.days])).toEqual(expect.arrayContaining([['LAPSES_THIS_YEAR', 2025, 20], ['USE_BY_JUNE', 2026, 20], ['HALF_NOT_USED', 2026, 10]]));

        // 60 working days fit, and one more does not.
        const terms = (await prisma.erpEmploymentContractVersion.findMany({ where: { employmentId: e.id } })).map((v) => ({ ...v, effectiveFrom: '2024-01-08', termEndsOn: null }));
        const lastOf = (days: number) => {
            let end = '2027-03-01';
            while (scheduledDaysIn(terms, '2027-03-01', end) < days) end = addCalendarDays(end, 1);
            return end;
        };
        expect(await reasonOf(ask(e.ctx, '2027-03-01', lastOf(61)))).toBe('ERP_HR_LEAVE_INSUFFICIENT');
        const long = await ask(e.ctx, '2027-03-01', lastOf(60));
        expect(await reasonOf(decideAbsence(second, long.id, { approve: true, expectedVersion: 1 }, NOW))).toBe('accepted');

        const state = (over: object = {}) => recordLeaveStatement(hr, e.id, { statement: 'LEAVE_POSTPONED', year: 2024, days: 10, reasonEndedIn: 2026, postponedFor: 'EMPLOYER', expectedNo: 0, ...over } as Parameters<typeof recordLeaveStatement>[2]);
        expect(await reasonOf(state({ reasonEndedIn: 2023 }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(state({ year: 2023 }))).toBe('ERP_FIELD_INVALID');
        expect(await state()).toMatchObject({ replayed: false, postponed: [{ year: 2024, recordNo: 1, days: 10, reasonEndedIn: 2026 }] });
        expect(await readLeaveBalance(hr, e.id, NOW)).toMatchObject({ available: 10 });
        // The ledger holds what was taken and nothing about years.
        expect(await prisma.erpLeaveEntry.count({ where: { employmentId: e.id } })).toBe(1);
        const mine = await readMyLeave(e.ctx, NOW);
        expect(mine.balance?.years.filter((y) => y.left > 0).map((y) => [y.year, y.left, y.lapsesAfter])).toEqual([[2027, 10, '2029-12-31']]);
    });

    it('waits for four months of service in a first job, once somebody said it is one', async () => {
        const e = firstJob;
        expect((await readLeaveBalance(hr, e.id, NOW)).notices).toContainEqual({ code: 'SERVICE_NOT_STATED', year: null, days: null, day: '2027-04-01' });
        await recordLeaveStatement(hr, e.id, { statement: 'SERVICE_BEFORE', months: 0, evidence: 'Declaration on hiring', expectedNo: 0 });
        expect(await reasonOf(ask(e.ctx, '2027-03-31', '2027-03-31'))).toBe('ERP_HR_LEAVE_BEFORE_SERVICE');
        expect(await reasonOf(ask(e.ctx, '2027-04-01', '2027-04-01'))).toBe('accepted');
        await recordLeaveStatement(hr, e.id, { statement: 'SERVICE_BEFORE', months: 4, evidence: 'Service book', expectedNo: 1 });
        expect(await reasonOf(ask(e.ctx, '2027-02-15', '2027-02-15'))).toBe('accepted');
        expect(await readLeaveStatements(hr, e.id)).toMatchObject({ service: { recordNo: 2, months: 4, evidence: 'Service book' } });
        // Not even HR states their own.
        expect(await reasonOf(recordLeaveStatement(e.ctx, e.id, { statement: 'SERVICE_BEFORE', months: 9, evidence: 'x', expectedNo: 2 }))).not.toBe('accepted');
    });

    it('asks of which years the days brought in are', async () => {
        const e = broughtIn;
        const years = (of: ReadonlyArray<{ year: number; days: number }>) => recordLeaveStatement(hr, e.id, { statement: 'OPENING_YEARS', years: of, evidence: 'Former register', expectedNo: 0 });
        expect(await reasonOf(years([{ year: 2025, days: 10 }]))).toBe('ERP_LABOUR_NO_OPENING');
        await recordOpeningLeave(hr, e.id, { openingDays: 10, asOf: '2026-02-01' }, NOW);
        expect((await readLeaveBalance(hr, e.id, NOW)).notices.map((n) => n.code)).toContain('OPENING_YEARS_NOT_STATED');
        expect(await reasonOf(years([{ year: 2024, days: 6 }, { year: 2025, days: 3 }]))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(years([{ year: 2027, days: 10 }]))).toBe('ERP_FIELD_INVALID');
        await years([{ year: 2024, days: 6 }, { year: 2025, days: 4 }]);
        expect((await readLeaveBalance(hr, e.id, NOW)).years.slice(0, 2).map((y) => [y.year, y.given, y.lapsed, y.left])).toEqual([[2024, 6, 6, 0], [2025, 4, 0, 4]]);
    });
});

describe('two approved months', () => {
    const FEBRUARY = '2027-02';
    const FRIDAY = '2027-01-29';
    const MONDAY = '2027-02-01';
    const late = { shiftKind: 'WORKED' as const, startMinute: 540, endMinute: 1_200, breakMinutes: 60 };
    const waiting = async (period: string) => (await getTimeMonth(shop.preparer, period, { bookId: shop.ws.bookId })).blockers.map((b) => `${b.code} ${b.day}`);
    const reopen = async (period: string) => {
        const at = await prisma.erpTimeMonthApproval.findFirstOrThrow({ where: { tenantId: shop.ws.tenantId, periodCode: period }, orderBy: { revision: 'desc' } });
        await reopenTimeMonth(shop.preparer, period, { bookId: shop.ws.bookId, expectedVersion: at.version, reopenCause: 'PAYROLL_QUERY' });
    };
    const overtimeOn = async (workedOn: string, of: Partial<OvertimeCaseInput>) => {
        const s = await recordShift(shop.hr, { ...late, employmentId: worker.id, workedOn, commandId: command() });
        await approveShifts(shop.approver, { shiftIds: [s.id] });
        await recordOvertimeCase(shop.hr, s.id, order(of));
        return s.id;
    };

    it('asks again about the later one, which a change in the earlier one put past a limit', async () => {
        await reopen(JANUARY);
        const plain = await prisma.erpShift.findFirstOrThrow({ where: { employmentId: worker.id, workedOn: new Date(FRIDAY), shiftStatus: 'APPROVED' }, select: { id: true, version: true } });
        await voidShift(shop.hr, plain.id, { expectedVersion: plain.version });
        // Two hours of urgent public work, which no limit counts.
        const friday = await overtimeOn(FRIDAY, { overtimeCase: 4, orderNumber: 'З-3' });
        await approve();
        jest.setSystemTime(new Date('2027-03-08T09:00:00Z'));
        await shop.work([worker], FEBRUARY, [MONDAY]);
        await overtimeOn(MONDAY, { orderNumber: 'З-4' });
        expect(await waiting(FEBRUARY)).toEqual([]);
        await shop.approveMonth(FEBRUARY);

        // Friday and Monday are two working days in a row: four hours, were Friday's to count.
        const counted = order({ orderNumber: 'З-3', expectedNo: 1 });
        expect(await reasonOf(recordOvertimeCase(shop.hr, friday, counted))).toBe('ERP_TIME_MONTH_APPROVED');
        // Another order number finds nothing new.
        expect(await recordOvertimeCase(shop.hr, friday, order({ overtimeCase: 4, orderNumber: 'З-3а', expectedNo: 1 }))).toMatchObject({ caseNo: 2 });
        await reopen(JANUARY);
        await recordOvertimeCase(shop.hr, friday, { ...counted, expectedNo: 2 });
        expect(await waiting(JANUARY)).toEqual([`OVERTIME_OTHER_MONTH_NOT_ACKNOWLEDGED ${MONDAY}`]);
        expect(await reasonOf(approve())).toBe('ERP_HR_MONTH_BLOCKED');
        const [person] = (await readOvertimeMonth(shop.preparer, FEBRUARY, { bookId: shop.ws.bookId })).people;
        expect(person.findings.map((f) => f.code)).toEqual(['TWO_DAYS']);
        await acknowledgeOvertime(shop.preparer, FEBRUARY, worker.id, { findingsHash: person.findingsHash, reason: 'The same breakdown', expectedNo: 0 });
        expect(await waiting(JANUARY)).toEqual([]);
        await approve();
    });
});

describe('the two tables', () => {
    it.each(['ErpLabourRecord', 'ErpOvertimeAgreement'])('%s is its own workspace\'s alone, and only with ERP', async (table) => {
        const count = (ctx: RequestContext) => runInTenantContext(ctx, (db) => db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM ${Prisma.raw(`"${table}"`)} WHERE "tenantId" = ${shop.ws.tenantId}`);
        expect(Number((await count(shop.preparer))[0].n)).toBeGreaterThan(0);
        expect(Number((await count(hr))[0].n)).toBe(0);
        expect(Number((await count({ ...shop.preparer, heldModules: [] }))[0].n)).toBe(0);
    });

    it('takes no record in another workspace\'s name, and never changes one', async () => {
        const row = await prisma.erpLabourRecord.findFirstOrThrow({ where: { tenantId: shop.ws.tenantId, recordKind: 'OVERTIME_CASE' }, orderBy: { recordNo: 'desc' } });
        const { id: _id, recordedAt: _at, ...data } = row;
        await expect(runInTenantContext(hr, (db) => db.erpLabourRecord.create({ data: { ...data, recordNo: row.recordNo + 1 } }))).rejects.toThrow();
        await expect(prisma.erpLabourRecord.create({ data: { ...data, recordNo: row.recordNo + 2 } })).rejects.toThrow('ERP_LABOUR_RECORD_STEP');
        await expect(prisma.erpLabourRecord.update({ where: { id: row.id }, data: { subjectKey: 'other' } })).rejects.toThrow();
    });
});
