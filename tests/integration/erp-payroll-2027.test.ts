/**
 * JANUARY 2027 ON THE REAL DATABASE (Inflect Business P29), with a clock in
 * February and made-up people: a month paid by the new rules from the hours to
 * the ledger, and the two corrections the phase names. December 2026, corrected
 * after the new rules are in use, is still worked out by December's rules from
 * inputs nobody touched; a child's birth day, corrected for January, changes
 * January alone.
 *
 * The figures were worked out by hand, apart from the engine: 1,850.00 a month
 * at an accident rate of 0.4%. The working is in the implementation note.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate } from '../helpers/erp-hr-fixtures';
import { openPayrollShop, PAYROLL_CODES, reasonOf, weekDays, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import { getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { addErpPayComponent } from '@/app-layer/usecases/erp/hr/payroll/components';
import { getErpPayslip } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import { recordErpReliefStatement } from '@/app-layer/usecases/erp/hr/payroll/reliefs';
import { listErpPayrollRulesets, reviewErpPayrollRuleset } from '@/app-layer/usecases/erp/hr/payroll/rule-reviews';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { getErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { readPayRunDeclarationSource } from '@/app-layer/usecases/erp/hr/payroll/shared-totals';
import { verifyErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/verify';
import { voidShift } from '@/app-layer/usecases/erp/hr/shifts';
import { isWorkingDay } from '@/lib/working-days';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);

const DECEMBER = '2026-12';
const JANUARY = '2027-01';
const AFTER_JANUARY = new Date('2027-02-08T09:00:00Z');
const REAL_TIMERS = [
    'setTimeout', 'setInterval', 'setImmediate', 'nextTick', 'queueMicrotask', 'clearTimeout', 'clearInterval', 'clearImmediate', 'performance', 'hrtime',
] as const;
const ACK = { acknowledgeSmallGroup: true, acknowledgeIsolated: true };
/** Gross, tax, voucher tax, net: 1,850.00 in January, by hand. */
const HAND = {
    children: [185_000, 7_617, 0, 151_890], vouchers: [185_000, 15_951, 684, 142_872], plain: [185_000, 15_951, 0, 143_556],
} as const;

let shop: PayrollShop;
let parent: PaidPerson;
let withVouchers: PaidPerson;
let plain: PaidPerson;
let december: { runId: string; journalId: string };
let january: { runId: string; journalId: string };
/** December as it was approved: the run and each payslip, byte for byte. */
let decemberAsPaid: unknown;

const holidays = (month: string) => weekDays(month).filter((d) => !isWorkingDay(d));
const asStored = async (runId: string) => ({
    run: await prisma.$queryRaw<unknown[]>`
        SELECT "rulesetCode", "rulesetHash", "rulesJson", "engineVersion", "profileJson", "inputsHash", "resultsHash", "totalsJson", "version" FROM "ErpPayRun" WHERE "id" = ${runId}`,
    slips: await prisma.$queryRaw<unknown[]>`
        SELECT "id", "frozenInput", "inputHash", "payslipFigures", "figuresHash" FROM "ErpPayslip" WHERE "runId" = ${runId} ORDER BY "id"`,
});
const figuresOf = async (runId: string, who: PaidPerson) => {
    const slip = await prisma.erpPayslip.findFirstOrThrow({ where: { runId, employmentId: who.id }, select: { id: true } });
    const { totals } = await getErpPayslip(shop.preparer, slip.id);
    return [totals?.cashGrossMinor, totals?.incomeTaxMinor, totals?.voucherTaxMinor, totals?.netPayMinor];
};
const creditOn = async (code: string, journalId: string) => {
    const lines = await prisma.erpJournalLine.findMany({ where: { tenantId: shop.ws.tenantId, journalId, account: { code } }, select: { debitMinor: true, creditMinor: true } });
    return lines.reduce((n, l) => n + Number(l.creditMinor) - Number(l.debitMinor), 0);
};
const correct = (periodCode: string) =>
    prepareErpPayRunCorrection(shop.preparer, { bookId: shop.ws.bookId, periodCode, paymentOn: '2027-02-08', withholdingOn: '2027-02-08', commandId: randomUUID() });
const voucher = (amount: string) => addErpPayComponent(shop.preparer, withVouchers.id, {
    componentKind: 'FOOD_VOUCHER', label: 'Synthetic vouchers', amount, fromPeriod: JANUARY, toPeriod: JANUARY, sourceReference: 'SYN-VOUCHERS', commandId: randomUUID(),
});
const children = (bornOn: string[], expectedNumber: number) => recordErpReliefStatement(shop.preparer, parent.id, {
    effectiveFrom: JANUARY, children: bornOn.map((day) => ({ bornOn: day, disabled: false })), reducedCapacity: null, sourceReference: `SYN-RELIEFS-${expectedNumber + 1}`, expectedNumber,
});
const reviewJanuary = async (verdict: 'APPROVED' | 'REJECTED') => {
    const { rulesets } = await listErpPayrollRulesets(shop.approver, shop.ws.bookId);
    const of = rulesets.find((r) => r.rules.code === 'BG-2027-01-R2');
    await reviewErpPayrollRuleset(shop.approver, shop.ws.bookId, { rulesetCode: 'BG-2027-01-R2', rulesetHash: of?.rulesetHash as string, verdict, evidenceReference: `SYN-${randomUUID().slice(0, 8)}` });
};

beforeAll(async () => {
    shop = await openPayrollShop(prisma, 'pay-2027', [DECEMBER, JANUARY, '2027-02']);
    parent = await shop.person('Synthetic Parent', { startOn: '2026-07-01' });
    withVouchers = await shop.person('Synthetic Vouchers', { startOn: '2026-07-01' });
    plain = await shop.person('Synthetic Plain', { startOn: '2026-07-01' });
    // Hired on the real clock, which the database holds an authority to; paid in February.
    jest.useFakeTimers({ now: AFTER_JANUARY, advanceTimers: true, doNotFake: [...REAL_TIMERS] });
    for (const month of [DECEMBER, JANUARY]) {
        await shop.work([parent, withVouchers, plain], month, holidays(month));
        await shop.approveMonth(month);
    }
    december = await shop.pay(DECEMBER);
    decemberAsPaid = await asStored(december.runId);
});
afterAll(async () => {
    await shop?.close();
    jest.useRealTimers();
    await prisma.$disconnect();
});

it('refuses a month whose rules nobody approved, or that has none', async () => {
    await reviewJanuary('REJECTED');
    expect(await reasonOf(shop.prepare(JANUARY))).toBe('ERP_PAYROLL_RULES_NOT_REVIEWED');
    await reviewJanuary('APPROVED');
    expect(await prisma.erpPayRun.count({ where: { tenantId: shop.ws.tenantId, periodCode: JANUARY } })).toBe(0);
    // 2028 has no rules in the product at all.
    expect(await reasonOf(shop.prepare('2028-01'))).toBe('ERP_PAYROLL_NO_RULES');
});

it('pays January by its own rules, from the hours to the ledger', async () => {
    const { bookId, tenantId } = shop.ws;
    await children(['2015-03-09', '2018-11-20'], 0);
    await voucher('200.00');

    // The tax on vouchers needs an account before a run that withholds it can be made.
    const { id: _id, mapNumber: _number, preparedAt: _at, voucherTaxAccountId, ...before2027 } = await prisma.erpPayrollPostingMap.findFirstOrThrow({ where: { tenantId, bookId } });
    await prisma.erpPayrollPostingMap.create({ data: { ...before2027, mapNumber: 2 } });
    expect(await reasonOf(shop.prepare(JANUARY))).toBe('ERP_PAYROLL_VOUCHER_ACCOUNT_MISSING');
    await prisma.erpPayrollPostingMap.create({ data: { ...before2027, voucherTaxAccountId, mapNumber: 3 } });

    january = await shop.pay(JANUARY);
    const run = await getErpPayRun(shop.approver, january.runId);
    expect(run).toMatchObject({ rulesetCode: 'BG-2027-01-R2', peopleCount: 3, isolatedCount: 0, reconciled: true });
    expect([await figuresOf(january.runId, parent), await figuresOf(january.runId, withVouchers), await figuresOf(january.runId, plain)])
        .toEqual([HAND.children, HAND.vouchers, HAND.plain]);

    // Owed by: the 25th for contributions; the month's tax and the vouchers' by the end of February, a Sunday, so Monday 1 March.
    const owed = await prisma.erpPayrollObligation.findMany({ where: { tenantId, runId: january.runId } });
    const due = Object.fromEntries(owed.map((o) => [o.liability, [o.amountMinor, o.dueOn?.toISOString().slice(0, 10)]]));
    expect(due.VOUCHER_TAX).toEqual([684, '2027-03-01']);
    expect(due.STATE_INSURANCE[1]).toBe('2027-02-25');
    expect(due.INCOME_TAX[0]).toBe(7_617 + 15_951 + 15_951);
    for (const o of owed) expect([o.liability, await creditOn(PAYROLL_CODES[o.liability], january.journalId)]).toEqual([o.liability, o.amountMinor]);

    expect(await verifyErpPayRun(shop.preparer, january.runId)).toMatchObject({ outcome: 'REPRODUCED', rulesSame: true, totalsSame: true });
    // Declarations 1 and 6 of January, by themselves: no line of either holds the vouchers' tax.
    const source = await readPayRunDeclarationSource(shop.preparer, january.runId);
    expect(source.d1.map((d) => [d.serviceMonth, d.insurableBaseMinor])).toEqual([[JANUARY, 185_000], [JANUARY, 185_000], [JANUARY, 185_000]]);
    expect(source.d6.map((d) => d.liability)).not.toContain('VOUCHER_TAX');
    expect(source.d6.find((d) => d.liability === 'INCOME_TAX')?.amountMinor).toBe(39_519);
});

it('A NEW RATE NEVER REWRITES AN OLD MONTH: December is corrected by December\'s rules', async () => {
    const { bookId, tenantId } = shop.ws;
    expect(await reasonOf(correct(DECEMBER))).toBe('ERP_PAYROLL_NOTHING_TO_CORRECT'); // what was stated and added since is January's
    const day = '2026-12-16';
    const { version } = await getTimeMonth(shop.preparer, DECEMBER, { bookId });
    await reopenTimeMonth(shop.preparer, DECEMBER, { bookId, expectedVersion: version as number, reopenCause: 'LATE_ABSENCE' });
    const shift = await prisma.erpShift.findFirstOrThrow({ where: { employmentId: parent.id, workedOn: asDate(day) } });
    await voidShift(shop.hr, shift.id, { expectedVersion: shift.version });
    const asked = await prisma.erpAbsence.create({
        data: { tenantId, employmentId: parent.id, absenceKind: 'UNPAID_LEAVE', startsOn: asDate(day), endsOn: asDate(day), workingDays: 1, requestedByUserId: shop.hr.userId as string },
    });
    await prisma.erpAbsence.update({ where: { id: asked.id }, data: { absenceStatus: 'APPROVED', decidedByUserId: shop.preparer.userId as string, decidedAt: new Date(), version: 2 } });
    await shop.approveMonth(DECEMBER);

    const made = await correct(DECEMBER);
    const run = await shop.decide(made, ACK);
    const view = await getErpPayRun(shop.approver, run.id);
    expect(view).toMatchObject({ rulesetCode: 'BG-2026-08', peopleCount: 1, originalRunId: december.runId });
    // By hand, one day of December's 20 is 92.50. Contributions on 1,757.50: 147.28 + 38.67 + 56.24 = 242.19, and 8% of half the
    // self-insured minimum for the day (620.20 / 2 / 20 = 15.51) is 1.24. Tax: 10% of 1,514.07 is 151.41. Net: 1,362.66.
    expect(await figuresOf(run.id, parent)).toEqual([175_750, 15_141, undefined, 136_266]);
    expect(view.totals.cashGrossMinor).toBe(-9_250);
    expect(view.totals.netPayMinor).toBe(136_266 - 143_556);
    const stored = await prisma.erpPayRun.findUniqueOrThrow({ where: { id: run.id } });
    const original = await prisma.erpPayRun.findUniqueOrThrow({ where: { id: december.runId } });
    expect([stored.engineVersion, stored.rulesetHash, stored.rulesJson]).toEqual(['payroll-engine/1', original.rulesetHash, original.rulesJson]);
    await postErpPayRun(shop.preparer, run.id);

    // December as it was paid did not move, and still comes out of its frozen inputs.
    expect(await asStored(december.runId)).toEqual(decemberAsPaid);
    expect(await verifyErpPayRun(shop.preparer, december.runId)).toMatchObject({ outcome: 'REPRODUCED' });
    expect(await verifyErpPayRun(shop.preparer, run.id)).toMatchObject({ outcome: 'REPRODUCED' });
});

it('a child\'s birth day, corrected, changes January alone', async () => {
    const januaryAsPaid = await asStored(january.runId);
    // The second child turned 18 in December 2026: one child is left, 416.66 in place of 833.33.
    await children(['2015-03-09', '2008-12-31'], 1);
    expect(await reasonOf(correct(DECEMBER))).toBe('ERP_PAYROLL_NOTHING_TO_CORRECT');
    const run = await shop.decide(await correct(JANUARY), ACK);
    const view = await getErpPayRun(shop.approver, run.id);
    expect(view).toMatchObject({ rulesetCode: 'BG-2027-01-R2', peopleCount: 1, originalRunId: january.runId });
    // By hand: 1,595.07 less 416.66 is 1,178.41, and its tax 117.84 where 76.17 was withheld.
    expect(await figuresOf(run.id, parent)).toEqual([185_000, 11_784, 0, 147_723]);
    expect([view.totals.incomeTaxMinor, view.totals.netPayMinor, view.totals.cashGrossMinor]).toEqual([4_167, -4_167, 0]);
    expect(await asStored(january.runId)).toEqual(januaryAsPaid);
    expect(await asStored(december.runId)).toEqual(decemberAsPaid);
});

it('says nothing about children or a disability in the trail', async () => {
    const trail = await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId }, select: { action: true, details: true, detailsJson: true, diffJson: true } });
    expect(trail.some((a) => a.action === 'ERP_PAY_RELIEFS_STATED')).toBe(true);
    expect(JSON.stringify(trail)).not.toMatch(/2015-03-09|2018-11-20|2008-12-31|bornOn|disabledChildren|reducedCapacity/);
});
