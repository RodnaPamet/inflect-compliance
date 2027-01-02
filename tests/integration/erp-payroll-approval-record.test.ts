/**
 * WHAT A PAY RUN KEEPS OF ITS APPROVAL (Inflect Business P23), against the real
 * database with synthetic people: what the approver confirmed, whether they had
 * entered some of the pay themselves, and the accounts it is posted to. Each
 * act answers the same again to whoever did it, and refuses anybody else.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { openPayrollShop, PAYROLL_CODES, reasonOf, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { addErpPayComponent, endErpPayComponent } from '@/app-layer/usecases/erp/hr/payroll/components';
import { enteredPayInTx } from '@/app-layer/usecases/erp/hr/payroll/approver-inputs';
import { withdrawErpSalaryInstruction } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import { recordErpPayTerms } from '@/app-layer/usecases/erp/hr/payroll/pay-terms';
import { readErpPayrollPostingMap, setErpPayrollPostingMap } from '@/app-layer/usecases/erp/hr/payroll/posting-maps';
import { approveErpPayRun, discardErpPayRun, submitErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { readSlipsInTx } from '@/app-layer/usecases/erp/hr/payroll/run-records';
import { getErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { verifyErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/verify';
import type { PayrollPostingRole } from '@/lib/erp/payroll/posting';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
const AUGUST = '2026-08';

const open: PayrollShop[] = [];
afterAll(async () => {
    for (const s of open) await s.close();
    await prisma.$disconnect();
});

/** Two people payroll can work out, and as many as asked for whom it cannot. */
async function shopOf(label: string, { paid = 2, unclear = 0 } = {}) {
    const shop = await openPayrollShop(prisma, label);
    open.push(shop);
    const people: PaidPerson[] = [];
    for (let i = 0; i < paid; i++) people.push(await shop.person(`Synthetic Paid ${i}`));
    for (let i = 0; i < unclear; i++) people.push(await shop.person(`Synthetic Unclear ${i}`, { terms: false }));
    await shop.work(people, JULY);
    await shop.approveMonth(JULY);
    const third = await shop.ws.ctxOf(await shop.ws.addMember('third', Role.ADMIN, ['erp.payroll_view']));
    return { shop, people, third };
}
const accountIdsOf = async (shop: PayrollShop) => {
    const { accounts } = await readErpPayrollPostingMap(shop.preparer, shop.ws.bookId);
    return Object.fromEntries(Object.entries(accounts ?? {}).map(([role, a]) => [role, a?.accountId ?? ''])) as Record<PayrollPostingRole, string>;
};
const allowance = (by: RequestContext, person: PaidPerson, toPeriod: string | null) => addErpPayComponent(by, person.id, {
    componentKind: 'PERMANENT_ALLOWANCE', label: 'Synthetic', amount: '100.00', fromPeriod: JULY, toPeriod, sourceReference: 'SYN-COMP', commandId: randomUUID(),
});
const entered = async (by: RequestContext, runId: string) => (await getErpPayRun(by, runId)).approverEnteredPay;
/** The same question about anybody, over the payslips a run holds or a part of them. */
const enteredBy = async (shop: PayrollShop, runId: string, userId: string, leftOut: readonly string[] = []) => runInTenantContext(shop.approver, async (db) => {
    const slips = (await readSlipsInTx(db, shop.ws.tenantId, runId)).map((s) => (leftOut.includes(s.employmentId) ? { ...s, figures: null } : s));
    return enteredPayInTx(db, shop.ws.tenantId, await db.erpPayRun.findUniqueOrThrow({ where: { id: runId } }), userId, slips);
});
const rowOf = (id: string) => prisma.erpPayRun.findUniqueOrThrow({ where: { id } });
const audited = (shop: PayrollShop, action: string, entityId: string) => prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, action, entityId } });
const confirmed = { acknowledgeIsolated: true, acknowledgeSmallGroup: true };

it('keeps what was confirmed, and says so when the approver entered pay this run is the first to use', async () => {
    const { shop, people, third } = await shopOf('pay-entered', { unclear: 1 });
    const kept = await allowance(third, people[0], null);

    const made = await submitErpPayRun(shop.preparer, (await shop.prepare(JULY)).id, { expectedVersion: 1 });
    // Each reader is told about themselves, and nobody who could not approve.
    expect([await entered(third, made.id), await entered(shop.approver, made.id), await entered(shop.preparer, made.id)]).toEqual([true, false, false]);
    // A contract counts as well, and what a run pays nobody for counts for nothing.
    const { createdByUserId: hired } = await prisma.erpEmploymentContractVersion.findFirstOrThrow({ where: { employmentId: people[1].id } });
    expect([await enteredBy(shop, made.id, hired), await enteredBy(shop, made.id, hired, people.map((p) => p.id))]).toEqual([true, false]);
    expect(await enteredBy(shop, made.id, third.userId, [people[0].id])).toBe(false);
    expect(await rowOf(made.id)).toMatchObject({ approverEnteredPay: null, isolatedAcknowledged: null, smallGroupAcknowledged: null });
    const ask = { expectedVersion: made.version, resultsHash: made.resultsHash };
    expect(await reasonOf(approveErpPayRun(third, made.id, { ...ask, acknowledgeSmallGroup: true }))).toBe('ERP_PAYROLL_ISOLATED_NOT_ACKNOWLEDGED');
    expect(await reasonOf(approveErpPayRun(third, made.id, { ...ask, acknowledgeIsolated: true }))).toBe('ERP_PAYROLL_SMALL_GROUP_NOT_ACKNOWLEDGED');
    // It is recorded, and not a refusal: another person froze the figures.
    await approveErpPayRun(third, made.id, { ...ask, ...confirmed });
    const said = { approverEnteredPay: true, isolatedAcknowledged: true, smallGroupAcknowledged: true };
    expect(await rowOf(made.id)).toMatchObject(said);
    for (const reader of [third, shop.approver, shop.preparer]) expect(await getErpPayRun(reader, made.id)).toMatchObject(said);
    expect((await audited(shop, 'ERP_PAY_RUN_APPROVED', made.id)).map((a) => a.detailsJson)).toEqual([expect.objectContaining({ approverEnteredPay: true })]);
    await postErpPayRun(shop.preparer, made.id);

    // In August the same addition is not new any more.
    await shop.work(people, AUGUST);
    await shop.approveMonth(AUGUST);
    const again = await submitErpPayRun(shop.preparer, (await shop.prepare(AUGUST)).id, { expectedVersion: 1 });
    expect(await entered(third, again.id)).toBe(false);
    expect(await enteredBy(shop, again.id, hired)).toBe(false);
    await discardErpPayRun(third, again.id, { expectedVersion: again.version, discardCode: 'SOURCE_CHANGED' });

    // Ended by one, and pay terms written by the other: each is news in the run that first goes by it.
    await endErpPayComponent(third, people[0].id, kept.id, { expectedVersion: 1, toPeriod: JULY });
    const ended = await submitErpPayRun(shop.preparer, (await shop.prepare(AUGUST)).id, { expectedVersion: 1 });
    expect([await entered(third, ended.id), await entered(shop.approver, ended.id)]).toEqual([true, false]);
    await discardErpPayRun(third, ended.id, { expectedVersion: ended.version, discardCode: 'SOURCE_CHANGED' });
    await recordErpPayTerms(shop.approver, people[1].id, {
        effectiveFrom: AUGUST, workerKind: 'STANDARD', labourCategory: 'III', pensionCohort: 'BORN_FROM_1960', sourceReference: 'SYN-TERMS-2', expectedNumber: 1,
    });
    const terms = await submitErpPayRun(shop.preparer, (await shop.prepare(AUGUST)).id, { expectedVersion: 1 });
    expect([await entered(third, terms.id), await entered(shop.approver, terms.id)]).toEqual([true, true]);
});

it('posts to the accounts it was approved with, whatever is chosen afterwards', async () => {
    const { shop } = await shopOf('pay-pinned', { paid: 3 });
    const { bookId, tenantId } = shop.ws;
    const run = await shop.decide(await shop.prepare(JULY));
    const approvedMap = (await prisma.erpPayrollPostingMap.findFirstOrThrow({ where: { bookId, mapNumber: 1 } })).id;
    expect((await rowOf(run.id)).postingMapId).toBe(approvedMap);

    const ids = await accountIdsOf(shop);
    await setErpPayrollPostingMap(shop.preparer, bookId, {
        expectedMapNumber: 1, accounts: { ...ids, INCOME_TAX: ids.STATE_INSURANCE, STATE_INSURANCE: ids.INCOME_TAX },
    });
    const { journalId } = await postErpPayRun(shop.preparer, run.id);
    const lines = await prisma.erpJournalLine.findMany({
        where: { tenantId, journalId: journalId as string }, select: { creditMinor: true, account: { select: { code: true } } },
    });
    const credited = (code: string) => lines.filter((l) => l.account.code === code).reduce((sum, l) => sum + Number(l.creditMinor), 0);
    const owed = new Map((await prisma.erpPayrollObligation.findMany({ where: { runId: run.id } })).map((o) => [o.liability, Number(o.amountMinor)]));
    expect(owed.get('INCOME_TAX')).not.toBe(owed.get('STATE_INSURANCE'));
    for (const liability of ['INCOME_TAX', 'STATE_INSURANCE'] as const) {
        expect([liability, credited(PAYROLL_CODES[liability])]).toEqual([liability, owed.get(liability)]);
    }
    expect((await rowOf(run.id)).postingMapId).toBe(approvedMap);
});

it('prepares nothing before the accounts are chosen: it could never be posted', async () => {
    const { shop } = await shopOf('pay-no-map', { paid: 3 });
    const { bookId } = shop.ws;
    const accounts = await accountIdsOf(shop);
    await prisma.erpPayrollPostingMap.deleteMany({ where: { bookId } });
    expect(await reasonOf(shop.prepare(JULY))).toBe('ERP_PAYROLL_POSTING_MAP_MISSING');
    expect(await prisma.erpPayRun.count({ where: { bookId } })).toBe(0);
    await setErpPayrollPostingMap(shop.preparer, bookId, { expectedMapNumber: 0, accounts });
    expect(await reasonOf(shop.prepare(JULY))).toBe('accepted');
});

it('answers an act again to whoever did it, and to nobody else', async () => {
    const { shop, third } = await shopOf('pay-replay', { paid: 3 });
    const STALE = 'ERP_STALE_VERSION';

    const discarded = await shop.prepare(JULY);
    const discard = (by: RequestContext, discardCode: 'DATES_WRONG' | 'SOURCE_WRONG' = 'DATES_WRONG') =>
        discardErpPayRun(by, discarded.id, { expectedVersion: 1, discardCode });
    expect(await discard(shop.approver)).toMatchObject({ status: 'DISCARDED', version: 2, replayed: false });
    expect(await discard(shop.approver)).toMatchObject({ status: 'DISCARDED', version: 2, replayed: true });
    expect([await reasonOf(discard(third)), await reasonOf(discard(shop.approver, 'SOURCE_WRONG'))]).toEqual([STALE, STALE]);

    const made = await shop.prepare(JULY);
    const submit = (by: RequestContext) => submitErpPayRun(by, made.id, { expectedVersion: 1 });
    expect(await submit(shop.preparer)).toMatchObject({ status: 'SUBMITTED', version: 2, replayed: false });
    expect(await submit(shop.preparer)).toMatchObject({ status: 'SUBMITTED', version: 2, replayed: true });
    expect(await reasonOf(submit(third))).toBe(STALE);

    const approve = (by: RequestContext, resultsHash = made.resultsHash) => approveErpPayRun(by, made.id, { expectedVersion: 2, resultsHash });
    expect(await approve(shop.approver)).toMatchObject({ status: 'APPROVED', version: 3, replayed: false });
    expect(await approve(shop.approver)).toMatchObject({ status: 'APPROVED', version: 3, replayed: true });
    expect([await reasonOf(approve(third)), await reasonOf(approve(shop.approver, 'other figures'))]).toEqual([STALE, STALE]);
    // Nobody was left out and three are paid, so nothing had to be confirmed.
    expect(await rowOf(made.id)).toMatchObject({ approverEnteredPay: false, isolatedAcknowledged: false, smallGroupAcknowledged: false });
    expect(await prisma.erpSalaryInstruction.count({ where: { runId: made.id } })).toBe(3);

    const { id } = await prisma.erpSalaryInstruction.findFirstOrThrow({ where: { runId: made.id }, select: { id: true } });
    const withdraw = (by: RequestContext) => withdrawErpSalaryInstruction(by, made.id, id, { expectedVersion: 1, withdrawalCode: 'WRONG_ACCOUNT', confirmNotPaid: true });
    expect(await withdraw(shop.approver)).toEqual({ id, status: 'WITHDRAWN', version: 2, replayed: false });
    expect(await withdraw(shop.approver)).toEqual({ id, status: 'WITHDRAWN', version: 2, replayed: true });
    expect(await reasonOf(withdraw(third))).toBe(STALE);

    for (const [action, entity] of [
        ['ERP_PAY_RUN_DISCARDED', discarded.id], ['ERP_PAY_RUN_SUBMITTED', made.id], ['ERP_PAY_RUN_APPROVED', made.id], ['ERP_SALARY_INSTRUCTION_WITHDRAWN', id],
    ]) expect([action, (await audited(shop, action, entity)).length]).toEqual([action, 1]);
});

it('never reads another version of the calculation as a difference', async () => {
    const { shop } = await shopOf('pay-engine', { paid: 3 });
    const { id } = await shop.prepare(JULY);
    expect(await verifyErpPayRun(shop.approver, id)).toMatchObject({ outcome: 'REPRODUCED', rulesSame: true, totalsSame: true });
    await prisma.$transaction(async (db) => {
        await db.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
        await db.$executeRaw`UPDATE "ErpPayRun" SET "engineVersion" = 'an-earlier-one' WHERE "id" = ${id}`;
    });
    expect(await verifyErpPayRun(shop.approver, id)).toEqual({ runId: id, outcome: 'ENGINE_CHANGED', rulesSame: null, totalsSame: null, payslips: [] });
});
