/**
 * CORRECTIONS (Inflect Business P23), against the real database with synthetic
 * people. A correction pays the difference and never the month again: the
 * payslips approved before stay as they were and still reproduce, each
 * correction is measured against everything approved before it, and what it
 * changes in each liability is exactly what its own journal says. Payment
 * instructions are for what a month still owes, so pay that goes down and back
 * up is asked for once.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate } from '../helpers/erp-hr-fixtures';
import { BANK_CODE, openPayrollShop, PAYROLL_CODES, reasonOf, weekDays, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { cancelAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { addErpPayComponent } from '@/app-layer/usecases/erp/hr/payroll/components';
import { readSalaryInstructionsForPayment } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import { getErpPayslip } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import { discardErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { getErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { verifyErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/verify';
import { voidShift } from '@/app-layer/usecases/erp/hr/shifts';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
const AUGUST = '2026-08';
/** A Wednesday. */
const DAY = '2026-07-15';
/** One of July's 23 working days of a 1850.00 salary. */
const DAY_PAY = Math.round(185_000 / 23);

const open: PayrollShop[] = [];
afterAll(async () => {
    for (const s of open) await s.close();
    await prisma.$disconnect();
});

const correct = (shop: PayrollShop, commandId: string = randomUUID(), paymentOn = '2026-09-04') =>
    prepareErpPayRunCorrection(shop.preparer, { bookId: shop.ws.bookId, periodCode: JULY, paymentOn, withholdingOn: paymentOn, commandId });
const reopen = async (shop: PayrollShop) => {
    const { bookId } = shop.ws;
    const { version } = await getTimeMonth(shop.preparer, JULY, { bookId });
    await reopenTimeMonth(shop.preparer, JULY, { bookId, expectedVersion: version as number, reopenCause: 'LATE_ABSENCE' });
};
const treasury = (ctx: RequestContext): RequestContext => ({ ...ctx, appPermissions: { ...ctx.appPermissions, erp: { ...ctx.appPermissions.erp, bank_view: true } } });

/** Credit less debit on one account, of one journal or of the whole book. */
async function owedOn(shop: PayrollShop, code: string, journalId?: string): Promise<number> {
    const lines = await prisma.erpJournalLine.findMany({
        where: { tenantId: shop.ws.tenantId, account: { code }, ...(journalId ? { journalId } : {}) }, select: { debitMinor: true, creditMinor: true },
    });
    return lines.reduce((sum, l) => sum + Number(l.creditMinor) - Number(l.debitMinor), 0);
}
const storedSlips = (runId: string) => prisma.$queryRaw<unknown[]>`
    SELECT "id", "frozenInput", "inputHash", "payslipFigures", "figuresHash" FROM "ErpPayslip" WHERE "runId" = ${runId} ORDER BY "id"`;

async function tiesToJournal(shop: PayrollShop, runId: string, journalId: string) {
    const owed = await prisma.erpPayrollObligation.findMany({ where: { runId } });
    expect(owed.length).toBeGreaterThan(0);
    const changed = new Map(owed.map((o) => [PAYROLL_CODES[o.liability], o.amountMinor]));
    for (const [role, code] of Object.entries(PAYROLL_CODES)) {
        if (!role.endsWith('EXPENSE')) expect([role, await owedOn(shop, code, journalId)]).toEqual([role, changed.get(code) ?? 0]);
    }
}

it('correction does not duplicate a salary', async () => {
    const shop = await openPayrollShop(prisma, 'pay-delta');
    open.push(shop);
    const { tenantId, bookId } = shop.ws;
    const people: PaidPerson[] = [];
    for (const name of ['Synthetic A', 'Synthetic B', 'Synthetic C']) people.push(await shop.person(name));
    const [person] = people;
    for (const month of [JULY, AUGUST]) {
        await shop.work(people, month);
        await shop.approveMonth(month);
    }

    // July: paid, posted, and settled at the bank.
    const july = await shop.pay(JULY);
    const paid = await owedOn(shop, PAYROLL_CODES.NET_PAY);
    const amount = `${Math.trunc(paid / 100)}.${String(paid % 100).padStart(2, '0')}`;
    await postErpSourceEvent(shop.preparer, bookId, {
        eventId: randomUUID(), sourceSystem: 'ERP', documentType: 'SALARY_PAYMENT', sourceId: `payout-${july.runId}`, revision: 1, effectType: 'PAYROLL_PAYMENT',
        subledger: 'PAYROLL', entryDate: '2026-07-31',
        lines: [{ accountCode: PAYROLL_CODES.NET_PAY, side: 'DEBIT', amount }, { accountCode: BANK_CODE, side: 'CREDIT', amount }],
    });
    expect(await owedOn(shop, PAYROLL_CODES.NET_PAY)).toBe(0);

    // August is worked out by August's rules, and paid.
    const august = await shop.pay(AUGUST);
    expect((await getErpPayRun(shop.preparer, august.runId)).rulesetCode).toBe('BG-2026-08');
    const afterAugust = await owedOn(shop, PAYROLL_CODES.NET_PAY);
    const julySlips = await storedSlips(july.runId);
    const julyRow = await prisma.erpPayRun.findUniqueOrThrow({ where: { id: july.runId } });

    // Only now does somebody learn of a day of unpaid leave in July.
    expect(await reasonOf(correct(shop))).toBe('ERP_PAYROLL_NOTHING_TO_CORRECT');
    await reopen(shop);
    expect(await reasonOf(correct(shop))).toBe('ERP_HR_MONTH_NOT_APPROVED');
    const shift = await prisma.erpShift.findFirstOrThrow({ where: { employmentId: person.id, workedOn: asDate(DAY) } });
    await voidShift(shop.hr, shift.id, { expectedVersion: shift.version });
    const asked = await prisma.erpAbsence.create({
        data: { tenantId, employmentId: person.id, absenceKind: 'UNPAID_LEAVE', startsOn: asDate(DAY), endsOn: asDate(DAY), workingDays: 1, requestedByUserId: shop.hr.userId as string },
    });
    await prisma.erpAbsence.update({
        where: { id: asked.id }, data: { absenceStatus: 'APPROVED', decidedByUserId: shop.preparer.userId as string, decidedAt: new Date(), version: 2 },
    });
    await shop.approveMonth(JULY);

    // Asked twice, and by two at once: one correction.
    const commandId = randomUUID();
    const asks = await Promise.allSettled([correct(shop, commandId), correct(shop, commandId), correct(shop)]);
    const made = asks.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    expect(made.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await prisma.erpPayRun.count({ where: { tenantId, runKind: 'DELTA' } })).toBe(1);
    expect(await reasonOf(correct(shop))).toBe('ERP_PAYROLL_CORRECTION_OPEN');

    // One person, by July's own rules, and the difference alone.
    const view = await getErpPayRun(shop.approver, made[0].id);
    expect(view).toMatchObject({ rulesetCode: 'BG-2026-01', originalRunId: july.runId, sequence: 1, timeRevision: 2, peopleCount: 1, accrualOn: '2026-09-04', reconciled: true });
    expect(view.people.map((p) => p.employmentId)).toEqual([person.id]);
    expect(view.totals.cashGrossMinor).toBe(0 - DAY_PAY);
    expect(view.totals.netPayMinor).toBeLessThan(0);
    expect(view.recoveries).toEqual([person.id]);
    const run = await shop.decide(made[0], { acknowledgeSmallGroup: true });
    const posted = await postErpPayRun(shop.preparer, run.id);
    expect(posted.journalId).not.toBe(july.journalId);
    expect(await postErpPayRun(shop.preparer, run.id)).toMatchObject({ journalId: posted.journalId, replayed: true });
    await tiesToJournal(shop, run.id, posted.journalId as string);
    expect(await owedOn(shop, PAYROLL_CODES.NET_PAY)).toBe(afterAugust + view.totals.netPayMinor);
    // Money already paid is never asked back by a payment, nor the month paid again.
    expect(await prisma.erpSalaryInstruction.count({ where: { runId: run.id } })).toBe(0);
    expect(await readSalaryInstructionsForPayment(treasury(shop.preparer), { runId: run.id })).toMatchObject({ instructions: [], recoveries: [person.id] });

    // The payslip shows both the restated month and the difference.
    const slip = await prisma.erpPayslip.findFirstOrThrow({ where: { runId: run.id } });
    const read = await getErpPayslip(shop.preparer, slip.id);
    expect(read.totals?.cashGrossMinor).toBe(185_000 - DAY_PAY);
    expect(read.correction?.difference.netPayMinor).toBe(view.totals.netPayMinor);
    expect(read.netChangeMinor).toBe(view.totals.netPayMinor);

    // The day turns out to have been worked: the second correction undoes the first, and owes nobody a payment.
    await reopen(shop);
    await cancelAbsence(shop.hr, asked.id, { expectedVersion: 2 });
    await shop.work([person], JULY, weekDays(JULY).filter((d) => d !== DAY));
    await shop.approveMonth(JULY);
    const back = await shop.decide(await correct(shop, randomUUID(), '2026-09-11'), { acknowledgeSmallGroup: true });
    const undone = await getErpPayRun(shop.preparer, back.id);
    expect(undone).toMatchObject({ sequence: 2, timeRevision: 3, totals: { cashGrossMinor: DAY_PAY, netPayMinor: 0 - view.totals.netPayMinor } });
    const backPosted = await postErpPayRun(shop.preparer, back.id);
    await tiesToJournal(shop, back.id, backPosted.journalId as string);
    for (const [role, code] of Object.entries(PAYROLL_CODES)) {
        const both = (await owedOn(shop, code, posted.journalId as string)) + (await owedOn(shop, code, backPosted.journalId as string));
        expect([role, both]).toEqual([role, 0]);
    }
    // July's own instruction still stands for the whole month: no second one asks for the difference.
    expect(await readSalaryInstructionsForPayment(treasury(shop.preparer), { runId: back.id })).toMatchObject({ instructions: [], notInstructed: [], recoveries: [] });
    const all = await prisma.erpSalaryInstruction.findMany({ where: { employmentId: person.id, run: { periodCode: JULY } } });
    expect(all.map((i) => [i.instructionKey, i.instructionStatus])).toEqual([[`payroll:${july.runId}:${person.id}:1`, 'PREPARED']]);
    expect(await reasonOf(correct(shop))).toBe('ERP_PAYROLL_NOTHING_TO_CORRECT');

    // July itself never moved, and still gives the same figures from what it froze.
    expect(await storedSlips(july.runId)).toEqual(julySlips);
    expect(await prisma.erpPayRun.findUniqueOrThrow({ where: { id: july.runId } })).toEqual(julyRow);
    for (const id of [july.runId, august.runId, run.id, back.id]) expect(await verifyErpPayRun(shop.approver, id)).toMatchObject({ outcome: 'REPRODUCED', rulesSame: true });
});

it('corrects only what is approved and posted, and a discarded correction leaves nothing behind', async () => {
    const shop = await openPayrollShop(prisma, 'pay-delta-gate');
    open.push(shop);
    const people = [await shop.person('Synthetic D'), await shop.person('Synthetic E'), await shop.person('Synthetic F')];
    await shop.work(people, JULY);
    await shop.approveMonth(JULY);
    expect(await reasonOf(correct(shop))).toBe('ERP_PAYROLL_NOTHING_POSTED');
    const run = await shop.decide(await shop.prepare(JULY));
    expect(await reasonOf(correct(shop))).toBe('ERP_PAYROLL_NOTHING_POSTED');
    await postErpPayRun(shop.preparer, run.id);
    expect(await reasonOf(shop.prepare(JULY))).toBe('ERP_PAYROLL_RUN_EXISTS');

    // An allowance recorded late for a month already paid.
    await addErpPayComponent(shop.preparer, people[1].id, {
        componentKind: 'PERMANENT_ALLOWANCE', label: 'Synthetic allowance', amount: '100.00', fromPeriod: JULY, toPeriod: JULY, sourceReference: 'SYN-COMP',
        commandId: randomUUID(),
    });
    const first = await correct(shop);
    const figures = await getErpPayRun(shop.preparer, first.id);
    expect(figures).toMatchObject({ peopleCount: 1, timeRevision: 1, totals: { cashGrossMinor: 10_000 } });
    await discardErpPayRun(shop.preparer, first.id, { expectedVersion: 1, discardCode: 'DATES_WRONG' });
    expect(await prisma.erpPayrollObligation.count({ where: { runId: first.id } })).toBe(0);

    const second = await shop.decide(await correct(shop), { acknowledgeSmallGroup: true });
    expect(second.resultsHash).toBe(first.resultsHash);
    const posted = await postErpPayRun(shop.preparer, second.id);
    await tiesToJournal(shop, second.id, posted.journalId as string);
    // The month owes the allowance on top of what the first run already asked for.
    const { instructions } = await readSalaryInstructionsForPayment(treasury(shop.preparer), { runId: second.id });
    expect(instructions.map((i) => [i.employmentId, Math.round(Number(i.amount) * 100)])).toEqual([[people[1].id, figures.totals.netPayMinor]]);
});
