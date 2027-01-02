/**
 * A company whose months are closed (Inflect Business P18.2), for the close's
 * own suites, and a shortcut for suites about something else. A month with postings closes only through its close run; a suite
 * that needs a closed month, and not a close, closes it here: under the
 * book's own lock, as the lock does, with the triggers of this one
 * transaction off.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { LedgerWorld } from './erp-ledger-fixture';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, signErpCloseItem, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { openErpAreas } from './erp-cutover-fixture';
import { yearEndTables } from './erp-year-end';

export async function lockPeriodForTest(prisma: PrismaClient, periodId: string, closedByUserId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const period = await tx.erpFiscalPeriod.findUniqueOrThrow({ where: { id: periodId }, select: { bookId: true } });
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`erp-book:${period.bookId}`}))`;
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpFiscalPeriod.update({ where: { id: periodId }, data: { status: 'CLOSED', version: { increment: 1 }, closedAt: new Date(), closedByUserId } });
    });
}

// ─── A company to close ───────────────────────────────────────────────────

const CHART: ReadonlyArray<{ code: string; nature: 'DEBIT' | 'CREDIT'; statementLine: string; controlKind?: 'BANK' | 'PAYROLL' | 'INVENTORY' | 'RECEIVABLE'; restricted?: true }> = [
    { code: '501', nature: 'DEBIT', statementLine: 'BS.B.IV.1' }, { code: '503', nature: 'DEBIT', statementLine: 'BS.B.IV.2', controlKind: 'BANK' },
    { code: '302', nature: 'DEBIT', statementLine: 'BS.B.I.1', controlKind: 'INVENTORY' }, { code: '421', nature: 'CREDIT', statementLine: 'BS.E.8.1', controlKind: 'PAYROLL' },
    { code: '411', nature: 'DEBIT', statementLine: 'BS.B.II.1', controlKind: 'RECEIVABLE' }, { code: '508', nature: 'DEBIT', statementLine: 'BS.B.IV.2' },
    { code: '498', nature: 'CREDIT', statementLine: 'BS.E.8.4' }, { code: '452', nature: 'CREDIT', statementLine: 'BS.E.8.3', restricted: true }, { code: '101', nature: 'CREDIT', statementLine: 'BS.C.I' }, { code: '123', nature: 'CREDIT', statementLine: 'BS.C.VI' },
    { code: '702', nature: 'CREDIT', statementLine: 'PL.1' }, { code: '724', nature: 'CREDIT', statementLine: 'PL.5' }, { code: '601', nature: 'DEBIT', statementLine: 'PL.10' },
    { code: '602', nature: 'DEBIT', statementLine: 'PL.11' }, { code: '624', nature: 'DEBIT', statementLine: 'PL.16' },
];

export type CloseLine = { accountCode: string; side: 'DEBIT' | 'CREDIT'; amount: string; currency?: string; rate?: string; customerId?: string };
export const closeLine = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string): CloseLine => ({ accountCode, side, amount });
export const closeCommand = () => `close-${randomUUID()}`;

export interface CloseCompany {
    readonly bookId: string;
    readonly owner: RequestContext;
    /** A second person who may approve. */
    readonly controller: RequestContext;
    readonly clerk: RequestContext;
    readonly reader: RequestContext;
    period(code: string): Promise<{ id: string; version: number; status: string }>;
    /** Post a balanced entry through the ledger's own service; `subledger` names the control account it may touch. */
    post(entryDate: string, lines: CloseLine[], subledger?: 'BANK' | 'PAYROLL' | 'INVENTORY' | 'RECEIVABLE' | 'PAYABLE'): Promise<string>;
    /** Sign every line that agrees now. */
    signAll(runId: string): Promise<void>;
    /** Start, sign, freeze and lock a month whose sources agree. */
    closeMonth(periodCode: string): Promise<string>;
}

/** What a close and its statements write, children first, for a fixture that takes down the rest itself. */
export function closeTables(prisma: PrismaClient): NonNullable<Parameters<LedgerWorld['tearDown']>[0]> {
    return [
        ...yearEndTables(prisma),
        (q) => prisma.erpPublicationPackage.deleteMany(q), (q) => prisma.erpStatementSignature.deleteMany(q), (q) => prisma.erpStatementSet.deleteMany(q),
        (q) => prisma.erpStatementComparative.deleteMany(q), (q) => prisma.erpStatementMapping.deleteMany(q), (q) => prisma.erpReportingProfile.deleteMany(q),
        (q) => prisma.taskLink.deleteMany(q), (q) => prisma.task.deleteMany(q),
        (q) => prisma.erpPeriodReopening.deleteMany(q), (q) => prisma.erpCloseAdjustment.deleteMany(q), (q) => prisma.erpCloseImport.deleteMany(q),
        (q) => prisma.erpCloseItem.deleteMany(q), (q) => prisma.erpCloseSnapshot.deleteMany(q), (q) => prisma.erpCloseRun.deleteMany(q), (q) => prisma.erpCloseApproverSetting.deleteMany(q),
    ];
}

export function closeWorld(prisma: PrismaClient, w: LedgerWorld) {
    let seq = 0;

    /** A company whose book opens at the first month and holds the others. */
    async function company(periods: readonly string[]): Promise<CloseCompany> {
        const owner = await w.ctxOf(w.T1, 'owner');
        seq += 1;
        const book = await createErpBook(owner, { code: `CL${seq}`, entityLabel: `Close Test ${seq} AD`, taxpayerId: String(208000000 + seq), openingPeriod: periods[0] });
        await openErpAreas(prisma, { tenantId: w.T1, bookId: book.id, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
        for (const periodCode of periods.slice(1)) await openErpFiscalPeriod(owner, book.id, { periodCode });
        for (const a of CHART) {
            await createErpAccount(owner, book.id, { code: a.code, label: `Account ${a.code}`, nature: a.nature, kind: 'POSTING', effectiveFrom: `${periods[0]}-01`, statementLine: a.statementLine, controlKind: a.controlKind, restricted: a.restricted });
        }
        return companyOf(book.id);
    }

    /** The same hands on a book another fixture made. */
    async function companyOf(bookId: string): Promise<CloseCompany> {
        const [owner, controller, clerk, reader] = [await w.ctxOf(w.T1, 'owner'), await w.ctxOf(w.T1, 'controller'), await w.ctxOf(w.T1, 'clerk'), await w.ctxOf(w.T1, 'reader')];
        const period = (periodCode: string) =>
            prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId, periodCode }, select: { id: true, version: true, status: true } });
        const post: CloseCompany['post'] = async (entryDate, lines, subledger) => {
            const eventId = `test-${randomUUID()}`;
            const j = await postErpSourceEvent(owner, bookId, {
                eventId, sourceSystem: 'TEST', documentType: 'ENTRY', sourceId: eventId, revision: 1, effectType: 'POST', entryDate, lines, ...(subledger ? { subledger } : {}),
            });
            return j.id;
        };
        const signAll = async (runId: string) => {
            const run = await getErpCloseRun(owner, bookId, runId);
            for (const i of run.items) {
                if (i.itemStatus !== 'NOT_APPLICABLE' && !i.current && i.reading && (i.reading as { agrees: boolean }).agrees) {
                    await signErpCloseItem(owner, bookId, runId, i.itemCode, { expectedVersion: i.version });
                }
            }
        };
        const closeMonth = async (periodCode: string) => {
            const run = await startErpCloseRun(owner, { bookId, periodCode, commandId: closeCommand() });
            await signAll(run.id);
            const frozen = await freezeErpCloseRun(owner, bookId, run.id, { expectedVersion: 1 });
            await lockErpCloseRun(controller, bookId, run.id, { expectedVersion: frozen.version });
            return run.id;
        };
        return { bookId, owner, controller, clerk, reader, period, post, signAll, closeMonth };
    }

    /** Statement tables first: they name the runs and periods the close keeps. */
    const tearDown = (after: Parameters<LedgerWorld['tearDown']>[0] = []) => w.tearDown([
        ...closeTables(prisma), ...after, (q) => prisma.erpTaxPackage.deleteMany(q), (q) => prisma.erpAllocation.deleteMany(q), (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q), (q) => prisma.erpJournalLine.deleteMany(q), (q) => prisma.erpJournal.deleteMany(q), (q) => prisma.erpAccount.deleteMany(q),
        (q) => prisma.erpTaxRegistration.deleteMany(q), (q) => prisma.erpCustomer.deleteMany(q),
    ]);

    return { company, companyOf, tearDown };
}
