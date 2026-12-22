/**
 * WHAT A MONTH STILL OWES SOMEBODY (Inflect Business P23), against the real
 * database with synthetic people. Payment instructions are cumulative: for one
 * person and month they never add up to more than the approved net pay, its
 * corrections included, however pay moves, whenever an account is recorded and
 * whoever asks at once. One that was wrong is withdrawn and written again.
 * Along the whole way no amount reaches the audit trail.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate } from '../helpers/erp-hr-fixtures';
import { amountsIn, BANK_CODE, IBAN, openPayrollShop, PAYROLL_CODES, reasonOf, weekDays, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { cancelAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import {
    completeErpSalaryInstructions, readSalaryInstructionsForPayment, withdrawErpSalaryInstruction, type SalaryInstructions,
} from '@/app-layer/usecases/erp/hr/payroll/instructions';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { getErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { voidShift } from '@/app-layer/usecases/erp/hr/shifts';
import { getErpJournal, postErpJournal, postErpSourceEvent, reverseErpJournal } from '@/app-layer/usecases/erp/journals';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
/** A Wednesday. */
const DAY = '2026-07-15';
const ANOTHER_IBAN = 'BG18RZBB91550123456789';
/** 1,850.00 gross for the whole month, and with one of its 23 days unpaid. */
const FULL_NET = '1435.56';
const LESS_NET = '1372.28';

const open: PayrollShop[] = [];
afterAll(async () => {
    for (const s of open) await s.close();
    await prisma.$disconnect();
});

async function shopWith(label: string, iban: string | null = IBAN) {
    const shop = await openPayrollShop(prisma, label);
    open.push(shop);
    const person = await shop.person('Synthetic Moved', { iban });
    const people = [person, await shop.person('Synthetic Steady'), await shop.person('Synthetic Still')];
    await shop.work(people, JULY);
    await shop.approveMonth(JULY);
    return { shop, person, people };
}
const treasury = (ctx: RequestContext): RequestContext => ({ ...ctx, appPermissions: { ...ctx.appPermissions, erp: { ...ctx.appPermissions.erp, bank_view: true } } });
const forPayment = (shop: PayrollShop, runId: string) => readSalaryInstructionsForPayment(treasury(shop.preparer), { runId });
/** Whose instruction names an account the approval did not. */
const changed = (read: SalaryInstructions) => read.instructions.filter((i) => i.accountChangedSinceApproval).map((i) => i.employmentId);
const ofPerson = (read: SalaryInstructions, person: PaidPerson) =>
    read.instructions.filter((i) => i.employmentId === person.id).map((i) => [i.instructionKey, i.amount, i.iban]);

/** Every instruction of the month that stands, as it would be paid. */
async function standing(shop: PayrollShop, person: PaidPerson, runIds: readonly string[]) {
    const reads = [];
    for (const id of runIds) reads.push(await forPayment(shop, id));
    return reads.flatMap((r) => ofPerson(r, person)).map(([, amount]) => amount);
}

async function reopenJuly(shop: PayrollShop) {
    const { bookId } = shop.ws;
    const { version } = await getTimeMonth(shop.preparer, JULY, { bookId });
    await reopenTimeMonth(shop.preparer, JULY, { bookId, expectedVersion: version as number, reopenCause: 'LATE_ABSENCE' });
}
/** The day turns out to have been unpaid leave. */
async function takeUnpaidLeave(shop: PayrollShop, person: PaidPerson): Promise<string> {
    await reopenJuly(shop);
    const shift = await prisma.erpShift.findFirstOrThrow({ where: { employmentId: person.id, workedOn: asDate(DAY) } });
    await voidShift(shop.hr, shift.id, { expectedVersion: shift.version });
    const asked = await prisma.erpAbsence.create({
        data: {
            tenantId: shop.ws.tenantId, employmentId: person.id, absenceKind: 'UNPAID_LEAVE', startsOn: asDate(DAY), endsOn: asDate(DAY), workingDays: 1,
            requestedByUserId: shop.hr.userId as string,
        },
    });
    await prisma.erpAbsence.update({
        where: { id: asked.id }, data: { absenceStatus: 'APPROVED', decidedByUserId: shop.preparer.userId as string, decidedAt: new Date(), version: 2 },
    });
    await shop.approveMonth(JULY);
    return asked.id;
}
/** And then to have been worked after all. */
async function workedAfterAll(shop: PayrollShop, person: PaidPerson, absenceId: string) {
    await reopenJuly(shop);
    await cancelAbsence(shop.hr, absenceId, { expectedVersion: 2 });
    await shop.work([person], JULY, weekDays(JULY).filter((d) => d !== DAY));
    await shop.approveMonth(JULY);
}
/** Prepared, approved and posted. */
async function correct(shop: PayrollShop) {
    const run = await prepareErpPayRunCorrection(shop.preparer, {
        bookId: shop.ws.bookId, periodCode: JULY, paymentOn: '2026-09-04', withholdingOn: '2026-09-04', commandId: randomUUID(),
    });
    await shop.decide(run, { acknowledgeSmallGroup: true });
    const { journalId } = await postErpPayRun(shop.preparer, run.id);
    return { runId: run.id, journalId: journalId as string };
}
const rowOf = (runId: string, person: PaidPerson, instructionStatus: 'PREPARED' | 'WITHDRAWN' = 'PREPARED') =>
    prisma.erpSalaryInstruction.findFirstOrThrow({ where: { runId, employmentId: person.id, instructionStatus }, select: { id: true, version: true } });

/** Each amount the payslips and the journals of a workspace hold, over a euro. */
async function payAmounts(shop: PayrollShop): Promise<number[]> {
    const { tenantId } = shop.ws;
    const lines = await prisma.erpJournalLine.findMany({ where: { tenantId }, select: { debitMinor: true, creditMinor: true } });
    const journals = await prisma.erpJournal.findMany({ where: { tenantId }, select: { totalMinor: true } });
    const owed = await prisma.erpPayrollObligation.findMany({ where: { tenantId }, select: { amountMinor: true, employeeMinor: true, employerMinor: true } });
    const all = [
        185_000, 143_556, 137_228, 6_328, ...lines.flatMap((l) => [Number(l.debitMinor), Number(l.creditMinor)]), ...journals.map((j) => Number(j.totalMinor)),
        ...owed.flatMap((o) => [o.amountMinor, o.employeeMinor, o.employerMinor]),
    ];
    return [...new Set(all.map(Math.abs))].filter((n) => n > 100);
}
/** Who was refused an act on this run because it takes another person. */
const secondPersonDenials = async (shop: PayrollShop, runId: string) =>
    (await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, action: 'AUTHZ_DENIED', entityId: runId }, orderBy: { createdAt: 'asc' } }))
        .filter((a) => JSON.stringify(a.detailsJson).includes('ERP_PAYROLL_SECOND_PERSON')).map((a) => a.userId);
const trail = async (shop: PayrollShop) => JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId } }));

it('asks once for pay that went down and came back, and keeps every amount out of the trail', async () => {
    const { shop, person } = await shopWith('pay-cumulative');
    const july = await shop.pay(JULY);
    expect(ofPerson(await forPayment(shop, july.runId), person)).toEqual([[`payroll:${july.runId}:${person.id}:1`, FULL_NET, IBAN]]);

    // 1,435.56, then 1,372.28: too much was asked for, and a person settles that.
    const absence = await takeUnpaidLeave(shop, person);
    const down = await correct(shop);
    expect(await forPayment(shop, down.runId)).toMatchObject({ instructions: [], notInstructed: [], withdrawFirst: [], recoveries: [person.id] });
    expect((await getErpPayRun(shop.approver, down.runId)).recoveries).toEqual([person.id]);
    // July still asks for the higher amount. It is not on the list to pay: it is named as one to withdraw.
    const tooMuch = await forPayment(shop, july.runId);
    expect(ofPerson(tooMuch, person)).toEqual([]);
    expect(tooMuch.instructions).toHaveLength(2);
    expect(tooMuch.notPayable).toEqual([expect.objectContaining({ instructionKey: `payroll:${july.runId}:${person.id}:1`, amount: FULL_NET })]);
    expect(tooMuch.withdrawFirst).toEqual([person.id]);
    expect(await completeErpSalaryInstructions(shop.approver, down.runId)).toEqual({ id: down.runId, written: false });

    // And back to 1,435.56: what was asked for in July is right again.
    await workedAfterAll(shop, person, absence);
    const up = await correct(shop);
    expect(await forPayment(shop, up.runId)).toMatchObject({ instructions: [], notInstructed: [], withdrawFirst: [], recoveries: [] });
    expect(await completeErpSalaryInstructions(shop.approver, up.runId)).toEqual({ id: up.runId, written: false });
    expect(await standing(shop, person, [july.runId, down.runId, up.runId])).toEqual([FULL_NET]);
    expect(await forPayment(shop, july.runId)).toMatchObject({ notPayable: [], withdrawFirst: [] });

    // The payment that settles July, taken back by a second person: a payroll journal either way.
    const paid = await postErpSourceEvent(shop.preparer, shop.ws.bookId, {
        eventId: randomUUID(), sourceSystem: 'ERP', documentType: 'SALARY_PAYMENT', sourceId: `payout-${july.runId}`, revision: 1, effectType: 'PAYROLL_PAYMENT',
        subledger: 'PAYROLL', entryDate: '2026-07-31',
        lines: [{ accountCode: PAYROLL_CODES.NET_PAY, side: 'DEBIT', amount: FULL_NET }, { accountCode: BANK_CODE, side: 'CREDIT', amount: FULL_NET }],
    });
    const reversal = await reverseErpJournal(shop.preparer, paid.id, { entryDate: '2026-08-31', memo: 'Synthetic mistake', commandId: randomUUID() });
    await postErpJournal(shop.approver, reversal.id, { expectedVersion: reversal.version });

    // A pay run's own journal is never taken back by hand, whoever asks.
    for (const journalId of [july.journalId, up.journalId]) {
        const reverse = (ctx: RequestContext) => reasonOf(reverseErpJournal(ctx, journalId, { entryDate: '2026-08-31', memo: 'By hand', commandId: randomUUID() }));
        expect(await reverse(shop.preparer)).toBe('ERP_PAYROLL_JOURNAL_USE_CORRECTION');
        expect(await reverse(shop.approver)).toBe('ERP_PAYROLL_JOURNAL_USE_CORRECTION');
        expect((await getErpJournal(shop.preparer, journalId)).reversal).toBeNull();
    }

    // A withdrawal, and the one written after it.
    const { id, version } = await rowOf(july.runId, person);
    await withdrawErpSalaryInstruction(shop.approver, july.runId, id, { expectedVersion: version, withdrawalCode: 'WRONG_ACCOUNT', confirmNotPaid: true });
    expect(await completeErpSalaryInstructions(shop.preparer, up.runId)).toEqual({ id: up.runId, written: true });
    expect(await standing(shop, person, [july.runId, down.runId, up.runId])).toEqual([FULL_NET]);

    const actions = new Set((await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId }, select: { action: true } })).map((a) => a.action));
    for (const action of ['ERP_JOURNAL_POSTED', 'ERP_JOURNAL_REVERSAL_DRAFTED', 'ERP_PAY_RUN_APPROVED', 'ERP_SALARY_INSTRUCTION_WITHDRAWN', 'ERP_PAY_RUN_INSTRUCTIONS_COMPLETED']) {
        expect([action, actions.has(action)]).toEqual([action, true]);
    }
    const said = await trail(shop);
    const amounts = await payAmounts(shop);
    expect(amounts.length).toBeGreaterThan(20);
    expect(amountsIn(`${said} "total":"${FULL_NET}"`, amounts)).toEqual([FULL_NET]);
    expect(amountsIn(said, amounts)).toEqual([]);
    for (const word of [IBAN, person.name]) expect([word, said.includes(word)]).toEqual([word, false]);
    const posted = await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, action: { in: ['ERP_JOURNAL_POSTED', 'ERP_JOURNAL_REVERSAL_DRAFTED'] } } });
    expect(posted.map((p) => p.detailsJson)).toEqual(posted.map(() => expect.objectContaining({ totalWithheld: true })));
    expect(posted.filter((p) => Object.hasOwn(p.detailsJson as object, 'total'))).toEqual([]);
});

it('gives an account recorded late what the month comes to by then, on the newest run', async () => {
    const { shop, person } = await shopWith('pay-late-iban', null);
    const july = await shop.pay(JULY);
    expect(await forPayment(shop, july.runId)).toMatchObject({ missingBankDetails: [person.id], recoveries: [] });
    await takeUnpaidLeave(shop, person);
    const down = await correct(shop);
    // Nobody was asked to pay them yet, so the lower month is owed and nothing is to be taken back.
    expect(await forPayment(shop, down.runId)).toMatchObject({ instructions: [], missingBankDetails: [person.id], recoveries: [] });

    await shop.bank(person, ANOTHER_IBAN);
    expect(await forPayment(shop, july.runId)).toMatchObject({ notInstructed: [], laterRun: [person.id] });
    expect(await reasonOf(completeErpSalaryInstructions(shop.approver, july.runId))).toBe('ERP_PAYROLL_INSTRUCTION_LATER_RUN');
    expect((await getErpPayRun(shop.approver, july.runId)).can.completeInstructions).toBe(false);
    expect((await getErpPayRun(shop.approver, down.runId)).can).toMatchObject({ completeInstructions: true, withdrawInstruction: false });
    expect((await getErpPayRun(shop.preparer, down.runId)).can.completeInstructions).toBe(true);

    // Five people press it at once: one instruction.
    const done = await Promise.all([1, 2, 3, 4, 5].map(() => completeErpSalaryInstructions(shop.approver, down.runId)));
    expect(done.filter((d) => d.written)).toHaveLength(1);
    expect(await standing(shop, person, [july.runId, down.runId])).toEqual([LESS_NET]);
    expect(ofPerson(await forPayment(shop, down.runId), person)).toEqual([[`payroll:${down.runId}:${person.id}:1`, LESS_NET, ANOTHER_IBAN]]);
    // The approval asked for nobody on this account.
    expect(changed(await forPayment(shop, down.runId))).toEqual([person.id]);
    expect(await completeErpSalaryInstructions(shop.approver, july.runId)).toEqual({ id: july.runId, written: false });
});

it('takes back one instruction that was not paid, and writes the right one after it', async () => {
    const { shop, person } = await shopWith('pay-withdraw');
    const july = await shop.pay(JULY);
    expect(changed(await forPayment(shop, july.runId))).toEqual([]);
    const first = await rowOf(july.runId, person);
    const withdraw = (more: object = {}, ctx = shop.approver, instructionId = first.id, runId = july.runId) =>
        withdrawErpSalaryInstruction(ctx, runId, instructionId, { expectedVersion: first.version, withdrawalCode: 'WRONG_ACCOUNT', confirmNotPaid: true, ...more });

    expect(await reasonOf(withdraw({ confirmNotPaid: false }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(withdraw({ withdrawalCode: 'PAID_ANOTHER_WAY' }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(withdraw({ expectedVersion: 7 }))).toBe('ERP_STALE_VERSION');
    expect(await reasonOf(withdraw({}, shop.approver, 'no-such-instruction'))).toBe('ERP_HR_NOT_FOUND');
    expect(await reasonOf(withdraw({}, shop.hr))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    // Whoever wrote the figures takes no payment back.
    expect(await reasonOf(withdraw({}, shop.preparer))).toBe('ERP_PAYROLL_SECOND_PERSON');
    expect((await getErpPayRun(shop.preparer, july.runId)).can.withdrawInstruction).toBe(false);
    expect(await secondPersonDenials(shop, july.runId)).toEqual([shop.preparer.userId]);
    expect(await reasonOf(withdraw({}, { ...shop.approver, apiKeyId: 'key' }))).toBe('ERP_PERSON_REQUIRED');
    const { shop: elsewhere } = await shopWith('pay-withdraw-other');
    expect(await reasonOf(withdraw({}, elsewhere.approver))).toBe('ERP_HR_NOT_FOUND');
    expect(await standing(shop, person, [july.runId])).toEqual([FULL_NET]);

    expect((await getErpPayRun(shop.approver, july.runId)).can.withdrawInstruction).toBe(true);
    await shop.bank(person, ANOTHER_IBAN);
    const both = await Promise.all([withdraw(), withdraw()].map((p) => reasonOf(p)));
    expect(both).toEqual(['accepted', 'accepted']);
    expect(await reasonOf(withdraw({ expectedVersion: 2 }))).toBe('ERP_PAYROLL_INSTRUCTION_STEP');
    expect(await forPayment(shop, july.runId)).toMatchObject({
        notInstructed: [person.id], recoveries: [],
        withdrawn: [{ instructionKey: `payroll:${july.runId}:${person.id}:1`, employmentId: person.id, withdrawalCode: 'WRONG_ACCOUNT' }],
    });

    // Whoever took it back does not say where the money goes instead, and the screen says so.
    expect(await reasonOf(completeErpSalaryInstructions(shop.approver, july.runId))).toBe('ERP_PAYROLL_SECOND_PERSON');
    expect(await secondPersonDenials(shop, july.runId)).toEqual([shop.preparer.userId, shop.approver.userId]);
    expect((await getErpPayRun(shop.approver, july.runId)).can.completeInstructions).toBe(false);
    expect((await getErpPayRun(shop.preparer, july.runId)).can.completeInstructions).toBe(true);
    expect((await readSalaryInstructionsForPayment(treasury(shop.approver), { runId: july.runId })).completedByAnother).toBe(true);
    expect((await forPayment(shop, july.runId)).completedByAnother).toBe(false);
    expect(await prisma.erpSalaryInstruction.count({ where: { runId: july.runId, employmentId: person.id } })).toBe(1);

    const done = await Promise.all([1, 2, 3].map(() => completeErpSalaryInstructions(shop.preparer, july.runId)));
    expect(done.filter((d) => d.written)).toHaveLength(1);
    expect(ofPerson(await forPayment(shop, july.runId), person)).toEqual([[`payroll:${july.runId}:${person.id}:2`, FULL_NET, ANOTHER_IBAN]]);
    // Two were approved on their accounts; this one goes somewhere nobody approved.
    expect(changed(await forPayment(shop, july.runId))).toEqual([person.id]);
    expect(await prisma.erpSalaryInstruction.count({ where: { runId: july.runId, employmentId: person.id } })).toBe(2);

    const [audit, ...more] = await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, action: 'ERP_SALARY_INSTRUCTION_WITHDRAWN' } });
    expect(more).toEqual([]);
    expect(audit).toMatchObject({ entityId: first.id, detailsJson: { withdrawalCode: 'WRONG_ACCOUNT', runId: july.runId, ownInstruction: false } });
});

it('will not add to an instruction that stands on the same run', async () => {
    const { shop, person } = await shopWith('pay-stands');
    const july = await shop.pay(JULY);
    const absence = await takeUnpaidLeave(shop, person);
    const down = await correct(shop);
    // The higher one is withdrawn, so the lower is written on the correction.
    const { id, version } = await rowOf(july.runId, person);
    await withdrawErpSalaryInstruction(shop.approver, july.runId, id, { expectedVersion: version, withdrawalCode: 'WRONG_AMOUNT', confirmNotPaid: true });
    await completeErpSalaryInstructions(shop.preparer, down.runId);
    expect(await standing(shop, person, [july.runId, down.runId])).toEqual([LESS_NET]);
    // The next correction owes only what is missing from it.
    await workedAfterAll(shop, person, absence);
    const up = await correct(shop);
    expect(await standing(shop, person, [july.runId, down.runId])).toEqual([LESS_NET]);
    expect(await standing(shop, person, [up.runId])).toEqual(['63.28']);

    // With the lower one withdrawn, the newest run's own no longer covers what is owed.
    const low = await rowOf(down.runId, person);
    await withdrawErpSalaryInstruction(shop.approver, down.runId, low.id, { expectedVersion: low.version, withdrawalCode: 'OTHER_SPECIALIST', confirmNotPaid: true });
    expect(await reasonOf(completeErpSalaryInstructions(shop.approver, down.runId))).toBe('ERP_PAYROLL_INSTRUCTION_LATER_RUN');
    expect(await reasonOf(completeErpSalaryInstructions(shop.approver, up.runId))).toBe('ERP_PAYROLL_INSTRUCTION_STANDS');
    expect(await forPayment(shop, up.runId)).toMatchObject({ withdrawFirst: [person.id], notInstructed: [] });
    const part = await rowOf(up.runId, person);
    await withdrawErpSalaryInstruction(shop.approver, up.runId, part.id, { expectedVersion: part.version, withdrawalCode: 'WRONG_AMOUNT', confirmNotPaid: true });
    await completeErpSalaryInstructions(shop.preparer, up.runId);
    expect(await standing(shop, person, [july.runId, down.runId, up.runId])).toEqual([FULL_NET]);
});
