/**
 * P27.2 — THE PAYROLL OF A PARALLEL MONTH (Inflect Business), against the real
 * database with synthetic people.
 *
 * Three people worked every weekday of July for 1,850.00. What they and the
 * State are owed is worked out by hand below, so a check that compared ERP
 * with itself fails here. What is kept of a payroll check is that it matches
 * or differs, and on which lines: never an amount, and never a person.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate } from '../helpers/erp-hr-fixtures';
import { closeCommand } from '../helpers/erp-close';
import { amountsIn, openPayrollShop, reasonOf, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, signErpCloseItem, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { readCloseScopeInTx } from '@/app-layer/usecases/erp/close/scope';
import { explainErpParallelVariance, parallelSideDigest, readParallelErpSideInTx, recordErpParallelCheck } from '@/app-layer/usecases/erp/cutover/parallel-checks';
import { signOffErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-certificate';
import { getErpParallelRun, openErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import { getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { voidShift } from '@/app-layer/usecases/erp/hr/shifts';
import { PARALLEL_LIABILITIES, type ParallelCheckKind } from '@/lib/erp/cutover/parallel';
import { runInTenantContext } from '@/lib/db-context';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
const ACK = { acknowledgeSmallGroup: true, acknowledgeIsolated: true };
/**
 * One person by hand, in cents. Pensions 121.73 + 152.07, sickness 25.90 +
 * 38.85, unemployment 7.40 + 11.10, accidents 7.40; the second pillar 40.70 +
 * 51.80; health 59.20 + 88.80; tax 10 % of 1,595.07; the rest is paid out.
 */
const HAND: Record<(typeof PARALLEL_LIABILITIES)[number], number> = {
    NET_PAY: 143_556, INCOME_TAX: 15_951, STATE_INSURANCE: 36_445, SUPPLEMENTARY_PENSION: 9_250, PROFESSIONAL_PENSION: 0, HEALTH_INSURANCE: 14_800, NET_DEDUCTIONS: 0,
};
const money = (minor: number) => (minor / 100).toFixed(2);
type Figures = Record<string, string>;
const FORMER: Figures = { 'PEOPLE.COUNT': '3', ...Object.fromEntries(PARALLEL_LIABILITIES.map((l) => [l, money(3 * HAND[l])])) };
const lines = (figures: Figures) => Object.entries(figures).map(([lineCode, figure]) => ({ lineCode, figure }));

let shop: PayrollShop;
let people: PaidPerson[] = [];
let second: RequestContext;
let bookId = '';
let tenantId = '';
let runId = '';
let julyRun = '';
let correctionRun = '';

const check = (who: RequestContext, checkKind: ParallelCheckKind, figures: Figures, payRunId?: string) =>
    recordErpParallelCheck(who, runId, { checkKind, former: lines(figures), evidenceReference: 'FORMER-PAY', ...(payRunId ? { payRunId } : {}) });
const waitsOf = (p: Promise<unknown>) => p.then(() => 'accepted', (e: { details?: { reason?: string; waits?: string } }) => `${e.details?.reason} ${e.details?.waits}`);
const owed = async (id: string): Promise<Figures> => {
    const run = await prisma.erpPayRun.findUniqueOrThrow({ where: { id }, include: { obligations: true } });
    return { 'PEOPLE.COUNT': String(run.peopleCount - run.isolatedCount), ...Object.fromEntries(run.obligations.map((o) => [o.liability, money(o.amountMinor)])) };
};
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
    shop = await openPayrollShop(prisma, 'cutover-pay');
    ({ tenantId, bookId } = shop.ws);
    // The shop comes with its book, and a rehearsal is marked before the first one.
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.erpRehearsalWorkspace.create({ data: { tenantId, markedByUserId: shop.preparer.userId as string } });
    });
    await prisma.erpAccount.updateMany({ where: { tenantId, nature: 'DEBIT' }, data: { statementLine: 'PL.13', version: { increment: 1 } } });
    await prisma.erpAccount.updateMany({ where: { tenantId, nature: 'CREDIT' }, data: { statementLine: 'BS.E.8.1', version: { increment: 1 } } });
    second = await shop.ws.ctxOf(await shop.ws.addMember('second', Role.ADMIN, ['erp.payroll_view']));
    for (const name of ['Synthetic Parallel A', 'Synthetic Parallel B', 'Synthetic Parallel C']) people.push(await shop.person(name));
    await shop.work(people, JULY);
    await shop.approveMonth(JULY);
    runId = (await openErpParallelRun(shop.preparer, { bookId, periodCode: JULY, formerSystemLabel: 'Former payroll', commandId: randomUUID() })).id;
});
afterAll(async () => {
    const mine = { where: { tenantId } };
    for (const table of [prisma.erpParallelVariance, prisma.erpParallelCheck, prisma.erpParallelRun, prisma.erpRehearsalWorkspace, prisma.erpBankStatement, prisma.erpBankAccount, prisma.taskLink, prisma.erpCloseImport, prisma.erpCloseItem, prisma.erpCloseSnapshot, prisma.erpCloseRun]) {
        await (table as unknown as { deleteMany(q: typeof mine): Promise<unknown> }).deleteMany(mine);
    }
    await shop.close();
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
        const close = await startErpCloseRun(shop.preparer, { bookId, periodCode: JULY, commandId: closeCommand() });
        for (const i of (await getErpCloseRun(shop.preparer, bookId, close.id)).items) {
            if (i.itemStatus !== 'NOT_APPLICABLE' && !i.current) await signErpCloseItem(shop.preparer, bookId, close.id, i.itemCode, { expectedVersion: i.version });
        }
        const frozen = await freezeErpCloseRun(shop.preparer, bookId, close.id, { expectedVersion: 1 });
        await lockErpCloseRun(shop.approver, bookId, close.id, { expectedVersion: frozen.version });

        // The month's own run is not a correction.
        expect(await waitsOf(check(shop.preparer, 'PAYROLL_CORRECTION', FORMER))).toBe('ERP_PARALLEL_ERP_NOT_READY PAY_CORRECTION_NOT_APPROVED');
        expect(await waitsOf(check(shop.preparer, 'PAYROLL_CORRECTION', FORMER, julyRun))).toBe('ERP_PARALLEL_ERP_NOT_READY PAY_CORRECTION_NOT_APPROVED');
        const { version } = await getTimeMonth(shop.preparer, JULY, { bookId });
        await reopenTimeMonth(shop.preparer, JULY, { bookId, expectedVersion: version as number, reopenCause: 'LATE_ABSENCE' });
        const shift = await prisma.erpShift.findFirstOrThrow({ where: { employmentId: people[0].id, workedOn: asDate('2026-07-15'), shiftStatus: 'APPROVED' } });
        await voidShift(shop.hr, shift.id, { expectedVersion: shift.version });
        const absence = await prisma.erpAbsence.create({
            data: { tenantId, employmentId: people[0].id, absenceKind: 'UNPAID_LEAVE', startsOn: asDate('2026-07-15'), endsOn: asDate('2026-07-15'), workingDays: 1, requestedByUserId: shop.hr.userId as string },
        });
        await prisma.erpAbsence.update({ where: { id: absence.id }, data: { absenceStatus: 'APPROVED', decidedByUserId: shop.preparer.userId as string, decidedAt: new Date(), version: 2 } });
        await shop.approveMonth(JULY);
        const on = '2026-08-31';
        const prepared = await prepareErpPayRunCorrection(shop.preparer, { bookId, periodCode: JULY, paymentOn: on, withholdingOn: on, accrualOn: on, commandId: randomUUID() });
        expect(await waitsOf(check(shop.preparer, 'PAYROLL_CORRECTION', FORMER))).toBe('ERP_PARALLEL_ERP_NOT_READY PAY_CORRECTION_NOT_APPROVED');
        correctionRun = (await shop.decide(prepared, ACK)).id;

        // One day of 1,850.00 over 23 is 80.43 less pay: the correction is what changed, never the month again.
        const changed = await owed(correctionRun);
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
        // This synthetic company sold and bought nothing, and its bank account was quiet, which a check refuses. Those areas are written past it.
        const { id: ledgerAccountId } = await prisma.erpAccount.create({
            data: { tenantId, bookId, code: '5031', label: 'Quiet account', nature: 'DEBIT', kind: 'POSTING', controlKind: 'BANK', currency: 'EUR', effectiveFrom: asDate('2026-01-01') },
        });
        const by = shop.preparer.userId as string;
        const bank = await prisma.erpBankAccount.create({
            data: { tenantId, bookId, accountLabel: 'Quiet account', identifierKind: 'LOCAL', bankIdentifier: 'SYN-1', bankIdentifierHash: 'syn-1', bankIdentifierTail: 'SYN1', currency: 'EUR', ledgerAccountId, createdByUserId: by },
        });
        await prisma.erpBankStatement.create({
            data: {
                tenantId, bookId, bankAccountId: bank.id, statementSource: 'FILE', statementKey: 'quiet-month', commandHash: 'b'.repeat(64), contentHash: 'b'.repeat(64), profileId: 'syn', mappingHash: 'b'.repeat(64), fileSha256: 'b'.repeat(64),
                periodFrom: asDate('2026-07-01'), periodTo: asDate('2026-07-31'), currency: 'EUR', openingMinor: 0, closingMinor: 0, creditMinor: 0, debitMinor: 0, lineCount: 0, importedByUserId: by,
            },
        });
        const { scope } = await getErpParallelRun(shop.preparer, runId);
        const others = scope.filter((k) => !k.startsWith('PAYROLL'));
        const digests = new Map<ParallelCheckKind, string>();
        await runInTenantContext(shop.preparer, async (db) => {
            const closeScope = await readCloseScopeInTx(db, tenantId, bookId, JULY);
            for (const kind of others) {
                const side = await readParallelErpSideInTx(db, shop.preparer, closeScope, kind);
                if ('waits' in side) throw new Error(`${kind} waits for ${side.waits}`);
                digests.set(kind, parallelSideDigest(kind, side));
            }
        });
        const write = (checkKind: ParallelCheckKind, revision: number, digest: string) => prisma.erpParallelCheck.create({
            data: {
                tenantId, runId, bookId, checkKind, revision, checkResult: 'MATCHES', contentHash: 'a'.repeat(64), evidenceReference: 'SYN', recordedByUserId: shop.preparer.userId as string,
                formerFiguresJson: {}, erpFiguresJson: { digest, linesCompared: 1, linesDiffering: 0 },
            },
        });
        for (const kind of others) await write(kind, 1, 'moved');
        const { version } = (await getErpParallelRun(shop.preparer, runId)).run;
        const refused = await signOffErpParallelRun(shop.approver, runId, { expectedVersion: version }).then(() => null, (e: { details: unknown }) => e.details);
        // Only the three looks at pay still say what ERP says.
        expect(refused).toMatchObject({ reason: 'ERP_PARALLEL_CHECK_STALE', checkKinds: others });
        for (const kind of others) await write(kind, 2, digests.get(kind) as string);
        const signed = await signOffErpParallelRun(shop.approver, runId, { expectedVersion: version });
        expect(signed.certificate.checks.filter((c) => c.checkKind.startsWith('PAYROLL')).map((c) => [c.checkKind, c.checkResult, c.linesCompared])).toEqual([
            ['PAYROLL', 'MATCHES', 8], ['PAYROLL_SECOND', 'MATCHES', 8], ['PAYROLL_CORRECTION', 'MATCHES', 8],
        ]);
        expect(amountsIn(JSON.stringify(signed), AMOUNTS)).toEqual([]);
        await keepsNoPay();
    });
});
