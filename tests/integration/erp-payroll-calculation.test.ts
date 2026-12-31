/**
 * What a month's source comes to (Inflect Business P23), end to end against
 * the real database with synthetic people: somebody paid who was not employed
 * after all, somebody paid who turns out to owe, two employments of one
 * person, and sickness carried over a month's end. Every expected figure is
 * worked out by hand in the comments, in euro, and asserted in cents.
 *
 * Everybody earns 1,850.00 a month. Rates, employee / employer: pensions
 * 6.58% / 8.22%, sickness and maternity 1.40% / 2.10%, unemployment 0.40% /
 * 0.60%, universal pension 2.20% / 2.80%, health 3.20% / 4.80%, accident 0.40%.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate } from '../helpers/erp-hr-fixtures';
import { openPayrollShop, PAYROLL_CODES, reasonOf, weekDays, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import { endEmployment, getEmployment, terminateEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { rebuildRunInputsInTx } from '@/app-layer/usecases/erp/hr/payroll/calculation';
import { addErpPayComponent } from '@/app-layer/usecases/erp/hr/payroll/components';
import { getErpPayslip } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import { discardErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { getErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { verifyErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/verify';
import { voidShift } from '@/app-layer/usecases/erp/hr/shifts';
import { runInTenantContext } from '@/lib/db-context';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
const AUGUST = '2026-08';
/**
 * A full month at 1,850.00. Employee: 121.73 + 25.90 + 7.40 + 40.70 + 59.20 =
 * 254.93. Tax on 1,595.07 is 159.51. Employer: 152.07 + 38.85 + 11.10 + 51.80
 * + 88.80 + 7.40 = 350.02.
 */
const FULL = { cash: 185_000, employee: 25_493, tax: 15_951, net: 143_556, employer: 35_002, cost: 220_002 };

const open: PayrollShop[] = [];
afterAll(async () => {
    for (const s of open) await s.close();
    await prisma.$disconnect();
});

const correct = (shop: PayrollShop) =>
    prepareErpPayRunCorrection(shop.preparer, { bookId: shop.ws.bookId, periodCode: AUGUST, paymentOn: '2026-09-04', withholdingOn: '2026-09-04', commandId: randomUUID() });

async function reopen(shop: PayrollShop) {
    const { bookId } = shop.ws;
    const { version } = await getTimeMonth(shop.preparer, AUGUST, { bookId });
    await reopenTimeMonth(shop.preparer, AUGUST, { bookId, expectedVersion: version as number, reopenCause: 'LATE_ABSENCE' });
}
async function voidAugust(shop: PayrollShop, employmentId: string) {
    const shifts = await prisma.erpShift.findMany({ where: { employmentId, workedOn: { gte: asDate(`${AUGUST}-01`) } } });
    expect(shifts).toHaveLength(21);
    for (const s of shifts) await voidShift(shop.hr, s.id, { expectedVersion: s.version });
}
/** Unpaid leave is asked for and then approved; a sickness is recorded as it is. */
async function away(shop: PayrollShop, employmentId: string, absenceKind: 'UNPAID_LEAVE' | 'SICKNESS', from: string, to: string, workingDays: number) {
    const asked = { tenantId: shop.ws.tenantId, employmentId, absenceKind, startsOn: asDate(from), endsOn: asDate(to), workingDays, requestedByUserId: shop.hr.userId as string };
    const decision = { absenceStatus: 'APPROVED' as const, decidedByUserId: shop.preparer.userId as string, decidedAt: new Date() };
    if (absenceKind === 'SICKNESS') {
        await prisma.erpAbsence.create({ data: { ...asked, ...decision } });
        return;
    }
    const { id } = await prisma.erpAbsence.create({ data: asked });
    await prisma.erpAbsence.update({ where: { id }, data: { ...decision, version: 2 } });
}
async function owedOn(shop: PayrollShop, code: string, journalId?: string): Promise<number> {
    const lines = await prisma.erpJournalLine.findMany({
        where: { tenantId: shop.ws.tenantId, account: { code }, ...(journalId ? { journalId } : {}) }, select: { debitMinor: true, creditMinor: true },
    });
    return lines.reduce((sum, l) => sum + Number(l.creditMinor) - Number(l.debitMinor), 0);
}
/** Everything the run changes in a liability is what its own journal says. */
async function tiesToJournal(shop: PayrollShop, runId: string, journalId: string) {
    const owed = await prisma.erpPayrollObligation.findMany({ where: { runId } });
    expect(owed.length).toBeGreaterThan(0);
    const changed = new Map(owed.map((o) => [PAYROLL_CODES[o.liability], o.amountMinor]));
    for (const [role, code] of Object.entries(PAYROLL_CODES)) {
        if (!role.endsWith('EXPENSE')) expect([role, await owedOn(shop, code, journalId)]).toEqual([role, changed.get(code) ?? 0]);
    }
}
/** What the run would freeze now, beside what it froze. */
async function rebuilt(shop: PayrollShop, runId: string) {
    const run = await prisma.erpPayRun.findUniqueOrThrow({ where: { id: runId } });
    const slips = await prisma.erpPayslip.findMany({ where: { runId }, select: { employmentId: true, inputHash: true, isolationCode: true } });
    const now = await runInTenantContext(shop.preparer, (db) => rebuildRunInputsInTx(db, shop.preparer, run));
    return { run, now, frozen: new Map(slips.map((s) => [s.employmentId, { inputHash: s.inputHash, isolationCode: s.isolationCode }])) };
}
async function expectUnchanged(shop: PayrollShop, runId: string) {
    const { run, now, frozen } = await rebuilt(shop, runId);
    expect(new Map([...now.people].map(([id, p]) => [id, { inputHash: p.inputHash, isolationCode: p.isolationCode }]))).toEqual(frozen);
    expect(now).toMatchObject({ rulesetHash: run.rulesetHash, profileId: run.profileId });
}
async function slipOf(shop: PayrollShop, runId: string, employmentId: string) {
    const { id } = await prisma.erpPayslip.findFirstOrThrow({ where: { runId, employmentId }, select: { id: true } });
    return getErpPayslip(shop.preparer, id);
}

it('corrects somebody paid to nothing, and somebody else to what they owe', async () => {
    const shop = await openPayrollShop(prisma, 'pay-zero');
    open.push(shop);
    const [gone, onLeave, steady] = [await shop.person('Synthetic Gone'), await shop.person('Synthetic Leave'), await shop.person('Synthetic Steady')];
    for (const month of [JULY, AUGUST]) {
        await shop.work([gone, onLeave, steady], month);
        await shop.approveMonth(month);
    }
    const prepared = await shop.prepare(AUGUST);
    await expectUnchanged(shop, prepared.id);
    const regular = await shop.decide(prepared);
    await postErpPayRun(shop.preparer, regular.id);
    expect(await owedOn(shop, PAYROLL_CODES.NET_PAY)).toBe(3 * FULL.net);

    // The employment had ended on 31 July: August was never owed.
    await reopen(shop);
    await voidAugust(shop, gone.id);
    await terminateEmployment(shop.hr, gone.id, {
        expectedVersion: (await getEmployment(shop.hr, gone.id)).version, occurredOn: '2026-07-31', effectiveOn: '2026-07-31', terminationGround: 'MUTUAL_AGREEMENT',
    });
    await shop.approveMonth(AUGUST);
    const back = await correct(shop);
    await expectUnchanged(shop, back.id);
    const view = await getErpPayRun(shop.approver, back.id);
    expect(view).toMatchObject({ peopleCount: 1, isolatedCount: 0, reconciled: true, recoveries: [gone.id] });
    expect(view.totals).toMatchObject({
        cashGrossMinor: 0 - FULL.cash, employeeContributionsMinor: 0 - FULL.employee, incomeTaxMinor: 0 - FULL.tax, netPayMinor: 0 - FULL.net,
        employerContributionsMinor: 0 - FULL.employer, employerCostMinor: 0 - FULL.cost,
    });
    const slip = await slipOf(shop, back.id, gone.id);
    expect(slip.isolation).toBeNull();
    expect(Object.values(slip.totals ?? { none: 1 }).filter((n) => n !== 0)).toEqual([]);
    const decided = await shop.decide(back, { acknowledgeSmallGroup: true });
    const posted = await postErpPayRun(shop.preparer, decided.id);
    await tiesToJournal(shop, back.id, posted.journalId as string);
    expect(await owedOn(shop, PAYROLL_CODES.NET_PAY)).toBe(2 * FULL.net);
    expect(await owedOn(shop, PAYROLL_CODES.INCOME_TAX)).toBe(2 * FULL.tax);
    expect(await prisma.erpSalaryInstruction.count({ where: { runId: back.id } })).toBe(0);
    // Nothing is left to take back a second time.
    expect(await reasonOf(correct(shop))).toBe('ERP_PAYROLL_NOTHING_TO_CORRECT');

    // The second person was on unpaid leave for the whole month.
    await reopen(shop);
    await voidAugust(shop, onLeave.id);
    await away(shop, onLeave.id, 'UNPAID_LEAVE', '2026-08-01', '2026-08-31', 21);
    await shop.approveMonth(AUGUST);
    const owes = await correct(shop);
    const owing = await slipOf(shop, owes.id, onLeave.id);
    // Health on half the minimum of 620.20: 310.10 x 8% = 24.808, and all of it is the employee's
    expect(owing.totals).toMatchObject({ cashGrossMinor: 0, employeeContributionsMinor: 2_481, incomeTaxMinor: 0, netPayMinor: -2_481, employerCostMinor: 0 });
    expect(await getErpPayRun(shop.approver, owes.id)).toMatchObject({
        sequence: 2, peopleCount: 1, isolatedCount: 0, reconciled: true, recoveries: [onLeave.id],
        totals: { netPayMinor: 0 - FULL.net - 2_481, employerCostMinor: 0 - FULL.cost },
    });
    const settled = await postErpPayRun(shop.preparer, (await shop.decide(owes, { acknowledgeSmallGroup: true })).id);
    await tiesToJournal(shop, owes.id, settled.journalId as string);
    expect(await owedOn(shop, PAYROLL_CODES.NET_PAY)).toBe(FULL.net - 2_481);
    for (const id of [regular.id, back.id, owes.id]) expect(await verifyErpPayRun(shop.approver, id)).toMatchObject({ outcome: 'REPRODUCED', rulesSame: true });
});

it('asks about a second employment, and measures sickness by the month it began in', async () => {
    const shop = await openPayrollShop(prisma, 'pay-source');
    open.push(shop);
    const [ill, twice] = [await shop.person('Synthetic Ill'), await shop.person('Synthetic Twice')];
    // Left on 15 July and came back the next day: two employments share July's maximum.
    const left = await terminateEmployment(shop.hr, twice.id, {
        expectedVersion: (await getEmployment(shop.hr, twice.id)).version, occurredOn: '2026-07-15', effectiveOn: '2026-07-15', terminationGround: 'MUTUAL_AGREEMENT',
    });
    await endEmployment(shop.hr, twice.id, { expectedVersion: left.version });
    const second = await shop.ws.employ({ employeeId: twice.employeeId, startOn: '2026-07-16' });
    await shop.terms(second.id);
    const other = { id: second.id, name: twice.name, employeeId: twice.employeeId };

    // Ill from Friday 31 July to Wednesday 5 August: the employer owes Friday and Monday.
    await shop.work([ill], JULY, ['2026-07-31']);
    await shop.work([twice], JULY, weekDays(JULY).filter((d) => d > '2026-07-15'));
    await shop.work([other], JULY, weekDays(JULY).filter((d) => d <= '2026-07-15'));
    await away(shop, ill.id, 'SICKNESS', '2026-07-31', '2026-08-05', 4);
    await shop.approveMonth(JULY);
    const component = (employmentId: string, period: string, componentKind: 'PERMANENT_ALLOWANCE' | 'INSURABLE_ELSEWHERE' | 'BONUS', amount: string) =>
        addErpPayComponent(shop.preparer, employmentId, {
            componentKind, label: 'Synthetic', amount, fromPeriod: period, toPeriod: period, sourceReference: 'SYN-COMP', commandId: randomUUID(),
        });
    const isolated = async (runId: string) =>
        new Map((await prisma.erpPayslip.findMany({ where: { runId, isolationCode: { not: null } } })).map((x) => [x.employmentId, x.isolationCode]));
    const asked = await shop.prepare(JULY);
    expect(await isolated(asked.id)).toEqual(new Map([[twice.id, 'SECOND_EMPLOYMENT'], [other.id, 'SECOND_EMPLOYMENT']]));
    await expectUnchanged(shop, asked.id);
    await discardErpPayRun(shop.preparer, asked.id, { expectedVersion: 1, discardCode: 'DATES_WRONG' });
    // 11 and 12 of July's 23 days: 1,850.00 x 11 / 23 = 884.78 and x 12 / 23 = 965.22
    await component(twice.id, JULY, 'INSURABLE_ELSEWHERE', '965.22');
    await component(other.id, JULY, 'INSURABLE_ELSEWHERE', '884.78');
    const july = await shop.pay(JULY);
    expect((await isolated(july.runId)).size).toBe(0);
    expect((await slipOf(shop, july.runId, other.id)).totals?.insurableBaseMinor).toBe(96_522);

    // August pays the ill person 200.00 more a month.
    await shop.work([ill], AUGUST, weekDays(AUGUST).slice(0, 3));
    await shop.work([other], AUGUST);
    await shop.approveMonth(AUGUST);
    await component(ill.id, AUGUST, 'PERMANENT_ALLOWANCE', '200.00');
    const august = await shop.prepare(AUGUST);
    // August holds only the second one, so nothing is asked.
    expect((await isolated(august.id)).size).toBe(0);
    // July: 1,850.00 x 22 / 23 = 1,769.57 over 22 days, 80.44 a day; agreed 1,850.00 / 23 = 80.43.
    // Monday 3 August: 80.44 x 70% = 56.308. August's own agreed day, 2,050.00 / 21, would give 68.33.
    const sickPay = (await slipOf(shop, august.id, ill.id)).lines.find((l) => l.code === 'EMPLOYER_SICK_PAY');
    expect(sickPay).toMatchObject({ key: 'sick-pay:2026-07-31', amountMinor: 5_631 });

    // Before it is approved, somebody adds a bonus: one person moved, by a component and nothing else.
    await expectUnchanged(shop, august.id);
    const before = await rebuilt(shop, august.id);
    await component(ill.id, AUGUST, 'BONUS', '10.00');
    const after = await rebuilt(shop, august.id);
    const moved = [...after.now.people].filter(([id, p]) => p.inputHash !== before.frozen.get(id)?.inputHash).map(([id]) => id);
    expect(moved).toEqual([ill.id]);
    const parts = (of: typeof before) => of.now.people.get(ill.id)?.parts;
    expect(parts(after)).toEqual({ ...parts(before), components: expect.any(String) });
    expect(parts(after)?.components).not.toBe(parts(before)?.components);

    // A reopened month has nothing approved to compare with.
    await reopen(shop);
    expect(await reasonOf(rebuilt(shop, august.id))).toBe('ERP_HR_MONTH_NOT_APPROVED');
});
