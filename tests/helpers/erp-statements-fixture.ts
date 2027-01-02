/**
 * A synthetic company with one whole year in its ledger, for the annual
 * statements' integration suites (Inflect Business P18.3).
 *
 * The year 2026 of `companyYear` (EUR): 1,000.00 of capital paid in, a machine
 * bought for 500.00, a cash sale of 800.00, rent paid 300.00, depreciation
 * 100.00 and a tax charge of 40.00 still owed, then the closing transfer of
 * the result, 360.00, into account 123. Every figure a test expects follows
 * from these: assets 1,400.00, cash 1,000.00.
 *
 * Months are closed here by writing the locked close directly, with the
 * triggers off for that one transaction: the checklist, its signatures and its
 * second person are the close's own suites' subject, and what the statements
 * read is the state a close leaves behind.
 */
import type { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import type { LedgerWorld } from './erp-ledger-fixture';
import { createErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { draftErpJournal, importErpOpening, postErpJournal, postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { approveErpStatements, prepareErpStatements, submitErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import { decideErpReportingProfile, proposeErpReportingProfile } from '@/app-layer/usecases/erp/statements/profiles';
import { REPORTING_COMPONENTS, type OmissionCode, type ReportingComponent } from '@/lib/erp/statements/profile';
import type { RequestContext } from '@/app-layer/types';
import { openErpAreas } from './erp-cutover-fixture';
import { yearEndTables } from './erp-year-end';

export const sha = (text: string) => createHash('sha256').update(text).digest('hex');
export const command = () => `cmd-${randomUUID()}`;
export const line = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string) => ({ accountCode, side, amount });

/** Code, nature and statement line of every account the company keeps. */
const CHART: readonly (readonly [string, 'DEBIT' | 'CREDIT', string])[] = [
    ['503', 'DEBIT', 'BS.B.IV.2'], ['204', 'DEBIT', 'BS.A.II.2'], ['101', 'CREDIT', 'BS.C.I'], ['122', 'CREDIT', 'BS.C.V'], ['123', 'CREDIT', 'BS.C.VI'],
    ['452', 'CREDIT', 'BS.E.8.3'], ['702', 'CREDIT', 'PL.1'], ['602', 'DEBIT', 'PL.11'], ['603', 'DEBIT', 'PL.14'], ['609', 'DEBIT', 'PL.17'],
];

/** The components a small company without an audit gives: a full set but for the audit report. */
export const components = (left: Partial<Record<ReportingComponent, OmissionCode>> = { AUDIT_REPORT: 'AUDIT_NOT_REQUIRED' }) =>
    REPORTING_COMPONENTS.map((component) => (left[component]
        ? { component, included: false, omissionCode: left[component], omissionBasis: 'BASIS-2026-1' } : { component, included: true }));

type Line = ReturnType<typeof line>;

export interface StatementsCompany {
    readonly bookId: string;
    readonly owner: RequestContext;
    readonly controller: RequestContext;
    readonly clerk: RequestContext;
    readonly reader: RequestContext;
    post(entryDate: string, lines: Line[]): Promise<string>;
}

export function statementsFixture(prisma: PrismaClient, w: LedgerWorld) {
    let seq = 0;

    async function company(opts: { opening?: Line[] } = {}): Promise<StatementsCompany> {
        const [owner, controller, clerk, reader] = [await w.ctxOf(w.T1, 'owner'), await w.ctxOf(w.T1, 'controller'), await w.ctxOf(w.T1, 'clerk'), await w.ctxOf(w.T1, 'reader')];
        seq += 1;
        const book = await createErpBook(owner, { code: `FS${seq}`, entityLabel: `Statements Test ${seq} AD`, taxpayerId: String(207000000 + seq), openingPeriod: '2026-01' });
        await openErpAreas(prisma, { tenantId: w.T1, bookId: book.id, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
        for (let m = 2; m <= 12; m += 1) await openErpFiscalPeriod(owner, book.id, { periodCode: `2026-${String(m).padStart(2, '0')}` });
        for (const [code, nature, statementLine] of CHART) {
            await createErpAccount(owner, book.id, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', statementLine });
        }
        if (opts.opening) {
            const draft = await importErpOpening(owner, book.id, { entryDate: '2026-01-01', memo: 'Opening balances', lines: opts.opening });
            await postErpJournal(controller, draft.id, { expectedVersion: 1 });
        }
        const post = async (entryDate: string, lines: Line[]) => {
            const d = await draftErpJournal(owner, book.id, { commandId: command(), entryDate, lines });
            await postErpJournal(owner, d.id, { expectedVersion: 1 });
            return d.id;
        };
        return { bookId: book.id, owner, controller, clerk, reader, post };
    }

    async function transferResult(c: StatementsCompany, lines: Line[], revision = 1): Promise<string> {
        const j = await postErpSourceEvent(c.owner, c.bookId, {
            eventId: `closing:${c.bookId}:${revision}`, sourceSystem: 'ERP_CLOSE', documentType: 'CLOSING_TRANSFER', sourceId: `${c.bookId}:2026`, revision,
            effectType: 'POST', entryDate: '2026-12-31', lines,
        });
        return j.id;
    }

    /** The year named in this module's docblock, its months still open. */
    async function companyYear(): Promise<StatementsCompany> {
        const c = await company();
        await c.post('2026-01-10', [line('503', 'DEBIT', '1000.00'), line('101', 'CREDIT', '1000.00')]);
        await c.post('2026-03-05', [line('204', 'DEBIT', '500.00'), line('503', 'CREDIT', '500.00')]);
        await c.post('2026-06-15', [line('503', 'DEBIT', '800.00'), line('702', 'CREDIT', '800.00')]);
        await c.post('2026-06-30', [line('602', 'DEBIT', '300.00'), line('503', 'CREDIT', '300.00')]);
        await c.post('2026-12-31', [line('603', 'DEBIT', '100.00'), line('204', 'CREDIT', '100.00')]);
        await c.post('2026-12-31', [line('609', 'DEBIT', '40.00'), line('452', 'CREDIT', '40.00')]);
        await transferResult(c, [
            line('702', 'DEBIT', '800.00'), line('602', 'CREDIT', '300.00'), line('603', 'CREDIT', '100.00'), line('609', 'CREDIT', '40.00'), line('123', 'CREDIT', '360.00'),
        ]);
        return c;
    }

    /** What a finished close leaves: a locked run and its closed month, for every month that is still open. */
    async function closeYear(c: StatementsCompany): Promise<void> {
        const periods = await prisma.erpFiscalPeriod.findMany({ where: { bookId: c.bookId, status: 'OPEN' }, orderBy: { startsOn: 'asc' } });
        const runs = await prisma.erpCloseRun.groupBy({ by: ['periodId'], where: { bookId: c.bookId }, _max: { revision: true } });
        const revisionOf = new Map(runs.map((r) => [r.periodId, r._max.revision ?? 0]));
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
            for (const p of periods) {
                const hash = sha(`${p.id}:${p.version}`);
                await tx.erpCloseRun.create({
                    data: {
                        tenantId: w.T1, bookId: c.bookId, periodId: p.id, periodCode: p.periodCode, revision: (revisionOf.get(p.id) ?? 0) + 1, currency: p.currency,
                        yearEnd: p.periodCode.endsWith('-12'), closeStatus: 'LOCKED', snapshotNo: 1, frozenHash: hash, frozenAt: new Date(), frozenByUserId: w.user.owner,
                        startedByUserId: w.user.owner, lockedByUserId: w.user.controller, lockedAt: new Date(), lockedPeriodVersion: p.version + 1,
                        commandId: command(), commandHash: hash,
                    },
                });
                await tx.erpFiscalPeriod.update({ where: { id: p.id }, data: { status: 'CLOSED', version: p.version + 1, closedAt: new Date(), closedByUserId: w.user.controller } });
            }
        });
    }

    /** What an approved reopening leaves: the month open again and its run reopened. */
    async function reopenMonth(c: StatementsCompany, periodCode: string): Promise<void> {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
            await tx.erpFiscalPeriod.updateMany({ where: { bookId: c.bookId, periodCode }, data: { status: 'OPEN', version: { increment: 1 }, closedAt: null, closedByUserId: null } });
            await tx.erpCloseRun.updateMany({ where: { bookId: c.bookId, periodCode, closeStatus: 'LOCKED' }, data: { closeStatus: 'REOPENED', closedCode: 'REOPENED', closedByUserId: w.user.controller, closedAt: new Date() } });
        });
    }

    /** An approved profile: a small company under the national standards, no audit. */
    async function profile(c: StatementsCompany, over: Partial<Parameters<typeof proposeErpReportingProfile>[2]> = {}): Promise<string> {
        const p = await proposeErpReportingProfile(c.owner, c.bookId, {
            commandId: command(), fiscalYear: 2026, framework: 'NAS', entitySize: 'SMALL', auditRequired: false, activityStatus: 'ACTIVE', groupPosition: 'NONE',
            components: components(), evidenceReference: 'DMS-PROFILE-1', ...over,
        });
        await decideErpReportingProfile(c.controller, c.bookId, p.id, { expectedVersion: 1, decision: 'APPROVE' });
        return p.id;
    }

    /** Final statements prepared by the owner and approved by the controller. */
    async function approved(c: StatementsCompany) {
        const set = await prepareErpStatements(c.owner, c.bookId, { commandId: command(), fiscalYear: 2026, basis: 'FINAL' });
        await submitErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 1 });
        return approveErpStatements(c.controller, c.bookId, set.id, { expectedVersion: 2 });
    }

    const tearDown = () => w.tearDown([
        ...yearEndTables(prisma),
        (q) => prisma.erpPublicationPackage.deleteMany(q),
        (q) => prisma.erpStatementSignature.deleteMany(q),
        (q) => prisma.erpStatementSet.deleteMany(q),
        (q) => prisma.erpStatementComparative.deleteMany(q),
        (q) => prisma.erpStatementMapping.deleteMany(q),
        (q) => prisma.erpReportingProfile.deleteMany(q),
        (q) => prisma.erpCloseRun.deleteMany(q),
        (q) => prisma.erpCloseApproverSetting.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
    ]);

    return { company, companyYear, transferResult, closeYear, reopenMonth, profile, approved, tearDown };
}
