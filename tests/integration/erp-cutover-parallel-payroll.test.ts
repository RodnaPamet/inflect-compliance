/**
 * P27.2 — THE PAYROLL OF A PARALLEL MONTH (Inflect Business), against the real
 * database with synthetic people.
 *
 * Three people worked every weekday of July for 1,850.00. What they and the
 * State are owed is worked out by hand (`erp-cutover-parallel-month`), so a
 * check that compared ERP with itself fails here. What is kept of a payroll check is that it matches
 * or differs, and on which lines: never an amount, and never a person.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { FORMER, HAND, JULY, PAY_ACK as ACK, money, openParallelMonth, type Figures, type ParallelMonth } from '../helpers/erp-cutover-parallel-month';
import { amountsIn, reasonOf, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { explainErpParallelVariance } from '@/app-layer/usecases/erp/cutover/parallel-checks';
import { signOffErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-certificate';
import { getErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import type { ParallelCheckKind } from '@/lib/erp/cutover/parallel';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

let month: ParallelMonth;
let shop: PayrollShop;
let people: PaidPerson[] = [];
let second: RequestContext;
let tenantId = '';
let runId = '';
let julyRun = '';
let correctionRun = '';

const check = (who: RequestContext, checkKind: ParallelCheckKind, figures: Figures, payRunId?: string) => month.check(who, checkKind, figures, payRunId);
const waitsOf = (p: Promise<unknown>) => p.then(() => 'accepted', (e: { details?: { reason?: string; waits?: string } }) => `${e.details?.reason} ${e.details?.waits}`);
/** Everything the parallel month and its audit trail keep. */
async function kept(): Promise<string> {
    const where = { tenantId };
    return JSON.stringify([
        await prisma.erpParallelRun.findMany({ where }), await prisma.erpParallelCheck.findMany({ where }), await prisma.erpParallelVariance.findMany({ where }),
        await prisma.auditLog.findMany({ where: { tenantId, action: { startsWith: 'ERP_PARALLEL' } } }),
    ]);
}
/** Every amount above, of one person and of all three, and each difference this suite makes. */
const AMOUNTS = [...new Set([...Object.values(HAND), ...Object.values(HAND).map((n) => 3 * n), 185_000, 555_000, 3 * HAND.NET_PAY - 100_000].filter((n) => n > 0))];
async function keepsNoPay(): Promise<void> {
    const said = await kept();
    expect(said).toContain(runId);
    expect(amountsIn(said, AMOUNTS)).toEqual([]);
    for (const p of people) for (const secret of [p.name, p.employeeId, p.id]) expect(said).not.toContain(secret);
}

beforeAll(async () => {
    month = await openParallelMonth(prisma, 'cutover-pay');
    ({ shop, people, second, tenantId, runId } = month);
});
afterAll(async () => {
    await month.tearDown();
    await prisma.$disconnect();
});

describe('the payroll of a parallel month', () => {
    it('asks for three looks at it, and compares nothing before a pay run is approved', async () => {
        const { scope, gaps } = await getErpParallelRun(shop.preparer, runId);
        expect(scope).toEqual(['SALES', 'PURCHASES', 'PAYROLL', 'PAYROLL_SECOND', 'PAYROLL_CORRECTION', 'TRIAL_BALANCE', 'BANK', 'CLOSE']);
        expect(gaps.missing).toEqual(scope);
        expect(await waitsOf(check(shop.preparer, 'PAYROLL', FORMER))).toBe('ERP_PARALLEL_ERP_NOT_READY PAY_RUN_NOT_APPROVED');
        const prepared = await shop.prepare(JULY);
        expect(await waitsOf(check(shop.preparer, 'PAYROLL', FORMER))).toBe('ERP_PARALLEL_ERP_NOT_READY PAY_RUN_NOT_APPROVED');
        julyRun = (await shop.decide(prepared, ACK)).id;
        expect(await prisma.erpParallelCheck.count({ where: { tenantId } })).toBe(0);
    });

    it('is read only by somebody who sees pay', async () => {
        await expect(check(shop.hr, 'PAYROLL', FORMER)).rejects.toMatchObject({ status: 403 });
        const pay = ['PAYROLL', 'PAYROLL_SECOND', 'PAYROLL_CORRECTION'];
        const offered = async (who: RequestContext) => { const { can } = await getErpParallelRun(who, runId); return pay.filter((k) => ([...can.record, ...can.explain] as string[]).includes(k)); };
        expect(await offered(shop.preparer)).toEqual(pay);
        expect(await offered({ ...shop.preparer, appPermissions: { ...shop.preparer.appPermissions, erp: { ...shop.preparer.appPermissions.erp, payroll_view: false } } })).toEqual([]);
        expect(await reasonOf(check(second, 'PAYROLL_SECOND', FORMER))).toBe('ERP_PARALLEL_FIRST_PAYROLL_MISSING');
        expect(await reasonOf(check(shop.preparer, 'PAYROLL', FORMER, julyRun))).toBe('ERP_FIELD_INVALID');
    });

    it('offers the approved pay runs for the second look only to somebody who sees pay', async () => {
        const offered = async (who: RequestContext) => (await getErpParallelRun(who, runId)).payRuns;
        expect(await offered(shop.preparer)).toEqual([expect.objectContaining({ id: julyRun, periodCode: JULY })]);
        const noPay = { ...shop.preparer, appPermissions: { ...shop.preparer.appPermissions, erp: { ...shop.preparer.appPermissions.erp, payroll_view: false } } };
        expect(await offered(noPay)).toEqual([]);
        expect(JSON.stringify(await offered(shop.preparer))).not.toMatch(/Minor/);
    });

    it('takes no empty former side and no line left out', async () => {
        expect(await reasonOf(check(shop.preparer, 'PAYROLL', Object.fromEntries(Object.keys(FORMER).map((k) => [k, '0']))))).toBe('ERP_PARALLEL_NO_FORMER_FIGURES');
        const { INCOME_TAX: _left, ...rest } = FORMER;
        expect(await reasonOf(check(shop.preparer, 'PAYROLL', rest))).toBe('ERP_PARALLEL_LINE_MISSING');
    });

    it('finds what differs, says on which line, and keeps no amount', async () => {
        const found = await check(shop.preparer, 'PAYROLL', { ...FORMER, NET_PAY: money(3 * HAND.NET_PAY - 100_000), 'PEOPLE.COUNT': '2' });
        expect(found).toMatchObject({ checkResult: 'DIFFERS', revision: 1, linesCompared: 8 });
        expect(found.variances.map((v) => [v.lineCode, v.formerAmount, v.erpAmount, v.differenceAmount]).sort()).toEqual([['NET_PAY', null, null, null], ['PEOPLE.COUNT', null, null, null]]);
        await keepsNoPay();
        // How far apart they are is not kept, so nobody can call it rounding.
        const [v] = found.variances;
        const cause = { evidenceReference: 'NOTE-1', expectedVersion: v.version };
        expect(await reasonOf(explainErpParallelVariance(shop.preparer, v.id, { ...cause, causeCode: 'ROUNDING' }))).toBe('ERP_PARALLEL_NOT_ROUNDING');
        await expect(explainErpParallelVariance(shop.hr, v.id, { ...cause, causeCode: 'TIMING' })).rejects.toMatchObject({ status: 403 });
    });

    it('matches the month worked out by hand', async () => {
        const matched = await check(shop.preparer, 'PAYROLL', FORMER);
        expect(matched).toMatchObject({ checkResult: 'MATCHES', revision: 2, linesCompared: 8, variances: [], replayed: false });
        expect(await check(shop.preparer, 'PAYROLL', FORMER)).toMatchObject({ id: matched.id, revision: 2, replayed: true });
        await keepsNoPay();
        // That somebody read pay is on record.
        expect(await prisma.auditLog.count({ where: { tenantId, action: 'ERP_PAY_READ', entityId: julyRun } })).toBeGreaterThan(0);
    });

    it('is looked at a second time by another person', async () => {
        expect(await reasonOf(check(shop.preparer, 'PAYROLL_SECOND', FORMER))).toBe('ERP_PARALLEL_SECOND_NOT_SEPARATE');
        expect(await reasonOf(check(shop.preparer, 'PAYROLL_SECOND', FORMER, julyRun))).toBe('ERP_PARALLEL_SECOND_NOT_SEPARATE');
        // The second person's figures are compared too, not taken for the first's.
        expect(await check(second, 'PAYROLL_SECOND', { ...FORMER, INCOME_TAX: '478.52' })).toMatchObject({ checkResult: 'DIFFERS', variances: [expect.objectContaining({ lineCode: 'INCOME_TAX', differenceAmount: null })] });
        expect(await check(second, 'PAYROLL_SECOND', FORMER)).toMatchObject({ checkResult: 'MATCHES', revision: 2, linesCompared: 8 });
        // Checked again by the second person, the first look is no longer another person's.
        const { gaps } = await getErpParallelRun(shop.preparer, runId);
        expect([gaps.secondNotSeparate, gaps.unexplained]).toEqual([false, []]);
        expect((await check(second, 'PAYROLL', FORMER)).replayed).toBe(false);
        expect((await getErpParallelRun(shop.preparer, runId)).gaps.secondNotSeparate).toBe(true);
        expect((await check(shop.preparer, 'PAYROLL', FORMER)).revision).toBe(4);
        expect((await getErpParallelRun(shop.preparer, runId)).gaps.secondNotSeparate).toBe(false);
    });

    it('closes the month, then compares a correction ERP has approved', async () => {
        await postErpPayRun(shop.preparer, julyRun);
        await month.closeMonth();

        // The month's own run is not a correction.
        expect(await waitsOf(check(shop.preparer, 'PAYROLL_CORRECTION', FORMER))).toBe('ERP_PARALLEL_ERP_NOT_READY PAY_CORRECTION_NOT_APPROVED');
        expect(await waitsOf(check(shop.preparer, 'PAYROLL_CORRECTION', FORMER, julyRun))).toBe('ERP_PARALLEL_ERP_NOT_READY PAY_CORRECTION_NOT_APPROVED');
        await month.lateAbsence();
        const prepared = await month.prepareCorrection();
        expect(await waitsOf(check(shop.preparer, 'PAYROLL_CORRECTION', FORMER))).toBe('ERP_PARALLEL_ERP_NOT_READY PAY_CORRECTION_NOT_APPROVED');
        correctionRun = (await shop.decide(prepared, ACK)).id;

        // One day of 1,850.00 over 23 is 80.43 less pay: the correction is what changed, never the month again.
        const changed = await month.owed(correctionRun);
        expect(Number(changed.NET_PAY)).toBeLessThan(0);
        expect(Number(changed.NET_PAY)).toBeGreaterThan(-80.43);
        expect(await check(shop.preparer, 'PAYROLL_CORRECTION', FORMER)).toMatchObject({ checkResult: 'DIFFERS' });
        expect(await check(shop.preparer, 'PAYROLL_CORRECTION', changed, correctionRun)).toMatchObject({ checkResult: 'MATCHES', linesCompared: 8, variances: [] });
        // The correction did not move the month's own run, so the first look still stands.
        expect(await check(shop.preparer, 'PAYROLL', FORMER)).toMatchObject({ replayed: true });
        expect(amountsIn(await kept(), Object.values(changed).slice(1).map((v) => Math.round(Math.abs(Number(v)) * 100)).filter((n) => n > 99))).toEqual([]);
        await keepsNoPay();
    });

    it('goes into the certificate as counts and hashes, read again when it is signed', async () => {
        const { kinds: others, write } = await month.quietAreas();
        for (const kind of others) await write(kind, 1, 'moved');
        const { version } = (await getErpParallelRun(shop.preparer, runId)).run;
        const refused = await signOffErpParallelRun(shop.approver, runId, { expectedVersion: version }).then(() => null, (e: { details: unknown }) => e.details);
        // Only the three looks at pay still say what ERP says.
        expect(refused).toMatchObject({ reason: 'ERP_PARALLEL_CHECK_STALE', checkKinds: others });
        for (const kind of others) await write(kind, 2);
        const signed = await signOffErpParallelRun(shop.approver, runId, { expectedVersion: version });
        expect(signed.certificate.checks.filter((c) => c.checkKind.startsWith('PAYROLL')).map((c) => [c.checkKind, c.checkResult, c.linesCompared])).toEqual([
            ['PAYROLL', 'MATCHES', 8], ['PAYROLL_SECOND', 'MATCHES', 8], ['PAYROLL_CORRECTION', 'MATCHES', 8],
        ]);
        expect(amountsIn(JSON.stringify(signed), AMOUNTS)).toEqual([]);
        await keepsNoPay();
    });
});
