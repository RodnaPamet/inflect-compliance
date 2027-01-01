/**
 * One payroll month kept beside a former system (Inflect Business P27.2,
 * P27.H), with synthetic people: three of them worked every weekday of July
 * for 1,850.00. What they and the State are owed is worked out by hand here,
 * so a check that compared ERP with itself fails.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { closeCommand } from './erp-close';
import { asDate } from './erp-hr-fixtures';
import { openPayrollShop, type PaidPerson } from './erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, signErpCloseItem, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { readCloseScopeInTx } from '@/app-layer/usecases/erp/close/scope';
import { parallelSideDigest, readParallelErpSideInTx, recordErpParallelCheck } from '@/app-layer/usecases/erp/cutover/parallel-checks';
import { getErpParallelRun, openErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import { getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { voidShift } from '@/app-layer/usecases/erp/hr/shifts';
import { PARALLEL_LIABILITIES, type ParallelCheckKind } from '@/lib/erp/cutover/parallel';
import { runInTenantContext } from '@/lib/db-context';

export const JULY = '2026-07';
export const PAY_ACK = { acknowledgeSmallGroup: true, acknowledgeIsolated: true };
/**
 * One person by hand, in cents. Pensions 121.73 + 152.07, sickness 25.90 +
 * 38.85, unemployment 7.40 + 11.10, accidents 7.40; the second pillar 40.70 +
 * 51.80; health 59.20 + 88.80; tax 10 % of 1,595.07; the rest is paid out.
 */
export const HAND: Record<(typeof PARALLEL_LIABILITIES)[number], number> = {
    NET_PAY: 143_556, INCOME_TAX: 15_951, STATE_INSURANCE: 36_445, SUPPLEMENTARY_PENSION: 9_250, PROFESSIONAL_PENSION: 0, HEALTH_INSURANCE: 14_800, NET_DEDUCTIONS: 0,
};
export type Figures = Record<string, string>;
export const money = (minor: number) => (minor / 100).toFixed(2);
/** What the former system says of the three of them. */
export const FORMER: Figures = { 'PEOPLE.COUNT': '3', ...Object.fromEntries(PARALLEL_LIABILITIES.map((l) => [l, money(3 * HAND[l])])) };

export async function openParallelMonth(prisma: PrismaClient, label: string) {
    const shop = await openPayrollShop(prisma, label);
    const { tenantId, bookId } = shop.ws;
    // The shop comes with its book, and a rehearsal is marked before the first one.
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.erpRehearsalWorkspace.create({ data: { tenantId, markedByUserId: shop.preparer.userId as string } });
    });
    await prisma.erpAccount.updateMany({ where: { tenantId, nature: 'DEBIT' }, data: { statementLine: 'PL.13', version: { increment: 1 } } });
    await prisma.erpAccount.updateMany({ where: { tenantId, nature: 'CREDIT' }, data: { statementLine: 'BS.E.8.1', version: { increment: 1 } } });
    const second = await shop.ws.ctxOf(await shop.ws.addMember('second', Role.ADMIN, ['erp.payroll_view']));
    const people: PaidPerson[] = [];
    for (const name of ['Synthetic Parallel A', 'Synthetic Parallel B', 'Synthetic Parallel C']) people.push(await shop.person(name));
    await shop.work(people, JULY);
    await shop.approveMonth(JULY);
    const runId = (await openErpParallelRun(shop.preparer, { bookId, periodCode: JULY, formerSystemLabel: 'Former payroll', commandId: randomUUID() })).id;

    const check = (who: RequestContext, checkKind: ParallelCheckKind, figures: Figures, payRunId?: string) => recordErpParallelCheck(who, runId, {
        checkKind, former: Object.entries(figures).map(([lineCode, figure]) => ({ lineCode, figure })), evidenceReference: 'FORMER-PAY', ...(payRunId ? { payRunId } : {}),
    });

    /** What an approved run owes, as the former system would write it. */
    async function owed(payRunId: string): Promise<Figures> {
        const run = await prisma.erpPayRun.findUniqueOrThrow({ where: { id: payRunId }, include: { obligations: true } });
        return { 'PEOPLE.COUNT': String(run.peopleCount - run.isolatedCount), ...Object.fromEntries(run.obligations.map((o) => [o.liability, money(o.amountMinor)])) };
    }

    /** July signed for, frozen by one person and locked by another. */
    async function closeMonth(): Promise<string> {
        const close = await startErpCloseRun(shop.preparer, { bookId, periodCode: JULY, commandId: closeCommand() });
        for (const i of (await getErpCloseRun(shop.preparer, bookId, close.id)).items) {
            if (i.itemStatus !== 'NOT_APPLICABLE' && !i.current) await signErpCloseItem(shop.preparer, bookId, close.id, i.itemCode, { expectedVersion: i.version });
        }
        const frozen = await freezeErpCloseRun(shop.preparer, bookId, close.id, { expectedVersion: 1 });
        await lockErpCloseRun(shop.approver, bookId, close.id, { expectedVersion: frozen.version });
        return close.id;
    }

    /** The first person was away one day nobody had told payroll of: the month reopened, corrected and approved again. */
    async function lateAbsence(): Promise<void> {
        const { version } = await getTimeMonth(shop.preparer, JULY, { bookId });
        await reopenTimeMonth(shop.preparer, JULY, { bookId, expectedVersion: version as number, reopenCause: 'LATE_ABSENCE' });
        const shift = await prisma.erpShift.findFirstOrThrow({ where: { employmentId: people[0].id, workedOn: asDate('2026-07-15'), shiftStatus: 'APPROVED' } });
        await voidShift(shop.hr, shift.id, { expectedVersion: shift.version });
        const absence = await prisma.erpAbsence.create({
            data: { tenantId, employmentId: people[0].id, absenceKind: 'UNPAID_LEAVE', startsOn: asDate('2026-07-15'), endsOn: asDate('2026-07-15'), workingDays: 1, requestedByUserId: shop.hr.userId as string },
        });
        await prisma.erpAbsence.update({ where: { id: absence.id }, data: { absenceStatus: 'APPROVED', decidedByUserId: shop.preparer.userId as string, decidedAt: new Date(), version: 2 } });
        await shop.approveMonth(JULY);
    }
    const prepareCorrection = () => {
        const on = '2026-08-31';
        return prepareErpPayRunCorrection(shop.preparer, { bookId, periodCode: JULY, paymentOn: on, withholdingOn: on, accrualOn: on, commandId: randomUUID() });
    };

    /**
     * This synthetic company sold and bought nothing, and its bank account was
     * quiet, which a check refuses. Those areas are written past it: `write`
     * records one with what ERP says now, or with a digest of the caller's.
     */
    async function quietAreas() {
        const { id: ledgerAccountId } = await prisma.erpAccount.create({
            data: { tenantId, bookId, code: '5031', label: 'Quiet account', nature: 'DEBIT', kind: 'POSTING', controlKind: 'BANK', currency: 'EUR', effectiveFrom: asDate('2026-01-01') },
        });
        const by = shop.preparer.userId as string;
        const bank = await prisma.erpBankAccount.create({
            data: { tenantId, bookId, accountLabel: 'Quiet account', identifierKind: 'LOCAL', bankIdentifier: 'SYN-1', bankIdentifierHash: 'syn-1', bankIdentifierTail: 'SYN1', currency: 'EUR', ledgerAccountId, createdByUserId: by },
        });
        const sha = 'b'.repeat(64);
        await prisma.erpBankStatement.create({
            data: {
                tenantId, bookId, bankAccountId: bank.id, statementSource: 'FILE', statementKey: 'quiet-month', commandHash: sha, contentHash: sha, profileId: 'syn', mappingHash: sha, fileSha256: sha,
                periodFrom: asDate('2026-07-01'), periodTo: asDate('2026-07-31'), currency: 'EUR', openingMinor: 0, closingMinor: 0, creditMinor: 0, debitMinor: 0, lineCount: 0, importedByUserId: by,
            },
        });
        const kinds = (await getErpParallelRun(shop.preparer, runId)).scope.filter((k) => !k.startsWith('PAYROLL'));
        const digests = await runInTenantContext(shop.preparer, async (db) => {
            const closeScope = await readCloseScopeInTx(db, tenantId, bookId, JULY);
            const out = new Map<ParallelCheckKind, string>();
            for (const kind of kinds) {
                const side = await readParallelErpSideInTx(db, shop.preparer, closeScope, kind);
                if ('waits' in side) throw new Error(`${kind} waits for ${side.waits}`);
                out.set(kind, parallelSideDigest(kind, side));
            }
            return out;
        });
        const write = (checkKind: ParallelCheckKind, revision: number, digest = digests.get(checkKind) as string) => prisma.erpParallelCheck.create({
            data: {
                tenantId, runId, bookId, checkKind, revision, checkResult: 'MATCHES', contentHash: 'a'.repeat(64), evidenceReference: 'SYN', recordedByUserId: by,
                formerFiguresJson: {}, erpFiguresJson: { digest, linesCompared: 1, linesDiffering: 0 },
            },
        });
        return { kinds, write };
    }

    async function tearDown(): Promise<void> {
        const mine = { where: { tenantId } };
        for (const table of [prisma.erpParallelVariance, prisma.erpParallelCheck, prisma.erpParallelRun, prisma.erpRehearsalWorkspace, prisma.erpBankStatement, prisma.erpBankAccount, prisma.taskLink, prisma.erpCloseImport, prisma.erpCloseItem, prisma.erpCloseSnapshot, prisma.erpCloseRun]) {
            await (table as unknown as { deleteMany(q: typeof mine): Promise<unknown> }).deleteMany(mine);
        }
        await shop.close();
    }

    return { shop, tenantId, bookId, second, people, runId, check, owed, closeMonth, lateAbsence, prepareCorrection, quietAreas, tearDown };
}
export type ParallelMonth = Awaited<ReturnType<typeof openParallelMonth>>;
