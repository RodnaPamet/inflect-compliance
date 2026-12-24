/**
 * P18.3 — A YEAR'S STATEMENTS (Inflect Business), against the real database
 * with row-level security live.
 *
 * What the part carries: statements that tie out (assets against equity and
 * liabilities, cash, the result and the trial balance) from a closed year;
 * two people; a set that is refused, and stays marked, once the ledger moved;
 * an account no line takes blocking them; replays, races, other workspaces;
 * and what a direct write is refused.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { command, line, statementsFixture } from '../helpers/erp-statements-fixture';
import { createErpAccount, updateErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import {
    approveErpStatements, getErpStatements, listErpStatements, prepareErpStatements, returnErpStatements, submitErpStatements, withdrawErpStatements,
    type ErpStatementSetView,
} from '@/app-layer/usecases/erp/statements/sets';
import { getErpStatementLine, getErpStatementLineEntries, readErpStatementFile } from '@/app-layer/usecases/erp/statements/drilldown';
import { listErpStatementMappings, readErpStatementCatalogue, setErpStatementMapping } from '@/app-layer/usecases/erp/statements/mappings';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpfs', { explicitT1: true });
const f = statementsFixture(prisma, w);

beforeAll(() => w.setUp());
afterAll(async () => {
    await f.tearDown();
    await prisma.$disconnect();
});

const final = () => ({ commandId: command(), fiscalYear: 2026, basis: 'FINAL' as const });
const provisional = () => ({ commandId: command(), fiscalYear: 2026, basis: 'PROVISIONAL' as const });
const minorOf = (s: ErpStatementSetView, code: string) =>
    [...s.statements.balanceSheet, ...s.statements.incomeStatement, ...s.statements.cashFlow].find((l) => l.line === code)?.minor;
const failing = (s: ErpStatementSetView) => s.checks.filter((c) => !c.passes).map((c) => c.check);

describe('ERP annual statements (P18.3)', () => {
    it('prepares a closed year that ties out, and a second person approves it', async () => {
        const c = await f.companyYear();
        await f.closeYear(c);
        expect(await reasonOf(prepareErpStatements(c.owner, c.bookId, final()))).toBe('ERP_REPORTING_PROFILE_MISSING');
        await f.profile(c);
        const input = final();
        const set = await prepareErpStatements(c.clerk, c.bookId, input);
        expect(set).toEqual(expect.objectContaining({ revision: 1, setStatus: 'DRAFT', version: 1, currency: 'EUR', framework: 'NAS', blockerCount: 0, integrity: 'VERIFIED', replayed: false }));
        expect(failing(set)).toEqual([]);
        // The release gate: what the company did, read back from the statements.
        expect(['BS.ASSETS', 'BS.FUNDING', 'BS.A.II.2', 'BS.B.IV', 'BS.C', 'BS.C.VI', 'BS.E.8.3'].map((l) => minorOf(set, l))).toEqual(['140000', '140000', '40000', '100000', '136000', '36000', '4000']);
        expect(['PL.INCOME', 'PL.EXPENSE', 'PL.17', 'PL.RESULT'].map((l) => minorOf(set, l))).toEqual(['80000', '40000', '4000', '36000']);
        expect(['CF.A', 'CF.B.1', 'CF.C.2', 'CF.CLOSING'].map((l) => minorOf(set, l))).toEqual(['50000', '-50000', '100000', '100000']);
        expect(set.statements.equity.rows.find((r) => r.row === 'CLOSING')?.totalMinor).toBe('136000');

        // The same command again is the same set; another year under it is refused.
        expect(await prepareErpStatements(c.clerk, c.bookId, input)).toEqual(expect.objectContaining({ id: set.id, replayed: true }));
        expect(await reasonOf(prepareErpStatements(c.clerk, c.bookId, { ...input, basis: 'PROVISIONAL' }))).toBe('ERP_COMMAND_REUSED');

        expect(await reasonOf(submitErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 9 }))).toBe('ERP_STALE_VERSION');
        const sent = await submitErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 1 });
        expect(sent).toEqual(expect.objectContaining({ setStatus: 'PENDING_APPROVAL', version: 2 }));
        expect((await submitErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 1 })).replayed).toBe(true);
        expect(await reasonOf(prepareErpStatements(c.owner, c.bookId, final()))).toBe('ERP_STATEMENTS_IN_REVIEW');

        // Whoever submitted it never approves it, and the refusal is recorded.
        expect((await getErpStatements(c.owner, c.bookId, set.id)).can.approve).toBe(false);
        expect(await reasonOf(approveErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 2 }))).toBe('ERP_STATEMENTS_SELF_APPROVAL');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: set.id } })).toBe(1);
        // A bookkeeper prepares and does not approve; a reader does neither.
        expect(await reasonOf(approveErpStatements(c.clerk, c.bookId, set.id, { expectedVersion: 2 }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(prepareErpStatements(c.reader, c.bookId, final()))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');

        expect((await getErpStatements(c.controller, c.bookId, set.id)).can).toEqual(expect.objectContaining({ approve: true, return: true }));
        const done = await approveErpStatements(c.controller, c.bookId, set.id, { expectedVersion: 2 });
        expect(done).toEqual(expect.objectContaining({ setStatus: 'APPROVED', version: 3, approvedByUserId: w.user.controller, integrity: 'VERIFIED', contentHash: set.contentHash }));
        expect(await reasonOf(prepareErpStatements(c.owner, c.bookId, final()))).toBe('ERP_STATEMENTS_UNCHANGED');
        expect(await reasonOf(withdrawErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 3 }))).toBe('ERP_STATEMENTS_STATE');
        const listed = await listErpStatements(c.reader, c.bookId, { fiscalYear: 2026 });
        expect(listed.items.map((i) => [i.id, i.setStatus])).toEqual([[set.id, 'APPROVED']]);
        expect(listed.can.prepare).toBe(false);
        const actions = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId: set.id, action: { startsWith: 'ERP_' } }, select: { action: true }, orderBy: { createdAt: 'asc' } });
        expect(actions.map((a) => a.action)).toEqual(['ERP_STATEMENTS_PREPARED', 'ERP_STATEMENTS_SUBMITTED', 'ERP_STATEMENTS_APPROVED']);
    });

    it('waits for the year\'s months, and a stale set is refused and stays marked', async () => {
        const c = await f.companyYear();
        await f.profile(c);
        const early = await prepareErpStatements(c.owner, c.bookId, final());
        expect(failing(early)).toEqual(['MONTHS']);
        expect(await reasonOf(submitErpStatements(c.owner, c.bookId, early.id, { expectedVersion: 1 }))).toBe('ERP_STATEMENTS_BLOCKED');
        await f.closeYear(c);
        // Preparing again replaces the draft and says what changed: here, nothing but the months.
        const set = await prepareErpStatements(c.owner, c.bookId, final());
        expect([set.revision, set.priorSetId, set.differences, failing(set)]).toEqual([2, early.id, [], []]);
        expect(await getErpStatements(c.owner, c.bookId, early.id)).toEqual(expect.objectContaining({ setStatus: 'WITHDRAWN', closedCode: 'REPLACED' }));
        await submitErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 1 });

        // A correcting entry lands after submission.
        await f.reopenMonth(c, '2026-12');
        await c.post('2026-12-30', [line('602', 'DEBIT', '60.00'), line('503', 'CREDIT', '60.00')]);
        expect(await reasonOf(approveErpStatements(c.controller, c.bookId, set.id, { expectedVersion: 2 }))).toBe('ERP_STATEMENTS_SOURCE_CHANGED');
        expect(await getErpStatements(c.reader, c.bookId, set.id)).toEqual(expect.objectContaining({ setStatus: 'INVALIDATED', closedCode: 'SOURCE_CHANGED', version: 3 }));
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, entityId: set.id, action: 'ERP_STATEMENTS_INVALIDATED' } })).toBe(1);

        // Prepared again, the next revision keeps the figures it replaces.
        await f.closeYear(c);
        const next = await prepareErpStatements(c.owner, c.bookId, final());
        expect([next.revision, next.priorSetId]).toEqual([3, set.id]);
        expect(next.differences).toContainEqual({ line: 'PL.RESULT', priorMinor: '36000', minor: '30000', changeMinor: '-6000' });
        expect(next.differences).toContainEqual({ line: 'BS.ASSETS', priorMinor: '140000', minor: '134000', changeMinor: '-6000' });
        // Expense posted after the transfer is still the year's, and the statements still tie out.
        expect([minorOf(next, 'BS.C.VI'), failing(next)]).toEqual(['30000', []]);
    });

    it('names an account no line takes, and ties out once it has one', async () => {
        const c = await f.companyYear();
        const lost = await createErpAccount(c.owner, c.bookId, { code: '498', label: 'Sundry debtors', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
        await c.post('2026-07-01', [line('498', 'DEBIT', '25.00'), line('503', 'CREDIT', '25.00')]);
        await f.closeYear(c);
        await f.profile(c);
        const set = await prepareErpStatements(c.owner, c.bookId, final());
        expect(set.unmapped).toEqual([expect.objectContaining({ code: '498', why: 'NO_LINE', closingMinor: '2500' })]);
        expect(failing(set)).toEqual(['BALANCE_SHEET', 'UNMAPPED']);
        expect(set.blockerCount).toBe(2);
        expect(await reasonOf(submitErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 1 }))).toBe('ERP_STATEMENTS_BLOCKED');
        const listed = await listErpStatementMappings(c.reader, c.bookId);
        expect([listed.unmappedCount, listed.items.find((i) => i.accountCode === '498')?.unmappedWhy]).toEqual([1, 'NO_LINE']);

        await updateErpAccount(c.owner, lost.id, { expectedVersion: 1, statementLine: 'BS.B.II.4' });
        const fixed = await prepareErpStatements(c.owner, c.bookId, final());
        expect([failing(fixed), minorOf(fixed, 'BS.B.II.4'), minorOf(fixed, 'CF.A.8')]).toEqual([[], '2500', '-2500']);
    });

    it('moves an account\'s cash flow by a mapping, one revision at a time', async () => {
        const c = await f.companyYear();
        await f.closeYear(c);
        await f.profile(c);
        const before = await prepareErpStatements(c.owner, c.bookId, final());
        await submitErpStatements(c.owner, c.bookId, before.id, { expectedVersion: 1 });
        const set = (over: Record<string, unknown>) => setErpStatementMapping(c.owner, c.bookId, { accountCode: '602', cashFlowLine: 'CF.A.8', equityColumn: null, expectedRevision: 0, ...over });
        expect(await set({})).toEqual(expect.objectContaining({ accountCode: '602', revision: 1, cashFlowLine: 'CF.A.8' }));
        // The same change sent again is that change; another one against the old revision is not.
        expect((await set({})).replayed).toBe(true);
        expect(await reasonOf(set({ cashFlowLine: 'CF.A.4' }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(set({ expectedRevision: 1 }))).toBe('ERP_STATEMENT_MAPPING_UNCHANGED');
        expect(await reasonOf(set({ accountCode: '503', expectedRevision: 0 }))).toBe('ERP_STATEMENT_MAPPING_INVALID');
        expect(await reasonOf(set({ cashFlowLine: 'CF.NET', expectedRevision: 1 }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(setErpStatementMapping(c.reader, c.bookId, { accountCode: '602', cashFlowLine: null, equityColumn: null, expectedRevision: 1 }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        // A set already under approval was made from the old mapping.
        expect(await reasonOf(approveErpStatements(c.controller, c.bookId, before.id, { expectedVersion: 2 }))).toBe('ERP_STATEMENTS_SOURCE_CHANGED');
        const after = await prepareErpStatements(c.owner, c.bookId, final());
        expect(['CF.A.1', 'CF.A.8', 'CF.CLOSING'].map((l) => minorOf(after, l))).toEqual(['80000', '-30000', '100000']);
        expect(after.differences.map((d) => d.line).sort()).toEqual(['CF.A.1', 'CF.A.8']);
        expect((await readErpStatementCatalogue(c.reader, c.bookId)).status).toBe('NOT_REVIEWED');
    });

    it('sends a set back with a code, and takes a provisional one only while a month is frozen', async () => {
        const c = await f.companyYear();
        await f.closeYear(c);
        await f.profile(c);
        const set = await prepareErpStatements(c.owner, c.bookId, provisional());
        expect(failing(set)).toEqual([]);
        await submitErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 1 });
        const back = await returnErpStatements(c.controller, c.bookId, set.id, { expectedVersion: 2, code: 'FIGURES_WRONG' });
        expect(back).toEqual(expect.objectContaining({ setStatus: 'RETURNED', closedCode: 'FIGURES_WRONG', replayed: false }));
        expect((await returnErpStatements(c.controller, c.bookId, set.id, { expectedVersion: 2, code: 'FIGURES_WRONG' })).replayed).toBe(true);
        const again = await prepareErpStatements(c.owner, c.bookId, provisional());
        expect((await withdrawErpStatements(c.clerk, c.bookId, again.id, { expectedVersion: 1 })).setStatus).toBe('WITHDRAWN');

        const open = await f.companyYear();
        await f.profile(open);
        expect(failing(await prepareErpStatements(open.owner, open.bookId, provisional()))).toEqual(['MONTHS']);
    });

    it('drills from a line to its accounts, to their entries, and gives the stored files', async () => {
        const c = await f.companyYear();
        await f.closeYear(c);
        await f.profile(c);
        const set = await f.approved(c);
        const cash = await getErpStatementLine(c.reader, c.bookId, set.id, 'BS.B.IV.2');
        expect(cash.line.accounts.map((a) => [a.code, a.minor])).toEqual([['503', '100000']]);
        const total = await getErpStatementLine(c.reader, c.bookId, set.id, 'PL.EXPENSE');
        expect(total.parts).toEqual(expect.arrayContaining(['PL.11', 'PL.14']));
        const rent = await getErpStatementLine(c.reader, c.bookId, set.id, 'PL.11');
        expect(rent.line.accounts.map((a) => [a.code, a.minor])).toEqual([['602', '30000']]);
        const entries = await getErpStatementLineEntries(c.reader, c.bookId, set.id, 'BS.B.IV.2', cash.line.accounts[0].accountId, { limit: 2 });
        expect(JSON.stringify(entries)).toContain('1000.00');
        expect(await reasonOf(getErpStatementLine(c.reader, c.bookId, set.id, 'BS.NOPE'))).toBe('status-404');
        expect(await reasonOf(getErpStatementLineEntries(c.reader, c.bookId, set.id, 'BS.C.I', cash.line.accounts[0].accountId))).toBe('status-404');

        const csv = await readErpStatementFile(c.reader, c.bookId, set.id, 'csv', 'en');
        const again = await readErpStatementFile(c.reader, c.bookId, set.id, 'csv', 'en');
        expect(again.sha256).toBe(csv.sha256);
        expect(csv.bytes.toString()).toContain('1400.00');
        const json = await readErpStatementFile(c.reader, c.bookId, set.id, 'json');
        expect(JSON.parse(json.bytes.toString())).toEqual(expect.objectContaining({ contentHash: set.contentHash }));
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, entityId: set.id, action: 'ERP_STATEMENTS_DOWNLOADED' } })).toBe(3);
    });

    it('is nobody else\'s: another workspace, another book, no ERP', async () => {
        const c = await f.companyYear();
        await f.closeYear(c);
        await f.profile(c);
        const set = await f.approved(c);
        const other = await f.company();
        const stranger = await w.ctxOf(w.T2, 'owner2');
        const off = await w.ctxOf(w.T3, 'owner3');
        expect(await reasonOf(getErpStatements(stranger, c.bookId, set.id))).toBe('status-404');
        expect(await reasonOf(getErpStatements(c.owner, other.bookId, set.id))).toBe('status-404');
        expect(await reasonOf(readErpStatementFile(stranger, c.bookId, set.id, 'json'))).toBe('status-404');
        expect(await reasonOf(prepareErpStatements(stranger, c.bookId, final()))).toBe('status-404');
        expect(await reasonOf(listErpStatements(stranger, c.bookId))).toBe('status-404');
        expect(await reasonOf(listErpStatements(off, c.bookId))).not.toBe('resolved');
    });

    it('lets one of two people win: two preparations and two approvals at once', async () => {
        const c = await f.companyYear();
        await f.closeYear(c);
        await f.profile(c);
        const same = final();
        const both = await Promise.all([prepareErpStatements(c.owner, c.bookId, same), prepareErpStatements(c.owner, c.bookId, same)]);
        expect(both[0].id).toBe(both[1].id);
        expect(both.map((b) => b.replayed).sort()).toEqual([false, true]);
        const rivals = await Promise.all([prepareErpStatements(c.owner, c.bookId, final()), prepareErpStatements(c.clerk, c.bookId, final())]);
        expect(rivals.map((r) => r.revision).sort()).toEqual([2, 3]);
        const live = await prisma.erpStatementSet.findMany({ where: { bookId: c.bookId, setStatus: 'DRAFT' } });
        expect(live).toHaveLength(1);
        await submitErpStatements(c.clerk, c.bookId, live[0].id, { expectedVersion: 1 });
        const preparer = live[0].preparedByUserId === w.user.owner ? c.controller : c.owner;
        const outcomes = await Promise.all([
            reasonOf(approveErpStatements(preparer, c.bookId, live[0].id, { expectedVersion: 2 })), reasonOf(returnErpStatements(c.controller, c.bookId, live[0].id, { expectedVersion: 2, code: 'OTHER' })),
        ]);
        expect(outcomes.filter((o) => o === 'resolved')).toHaveLength(1);
        expect(outcomes).toContain('ERP_STATEMENTS_STATE');
    });

    it('is held by the database: figures, steps, versions and people', async () => {
        const c = await f.companyYear();
        await f.closeYear(c);
        await f.profile(c);
        const set = await prepareErpStatements(c.owner, c.bookId, final());
        const write = (data: Parameters<typeof prisma.erpStatementSet.updateMany>[0]['data']) => prisma.erpStatementSet.updateMany({ where: { id: set.id }, data });
        await expect(write({ contentHash: 'a'.repeat(64), version: 2 })).rejects.toThrow('ERP_STATEMENT_SET_FROZEN');
        await expect(write({ setStatus: 'APPROVED', approvedByUserId: w.user.controller, approvedAt: new Date(), version: 2 })).rejects.toThrow('ERP_STATEMENT_SET_STEP');
        await submitErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 1 });
        await expect(write({ setStatus: 'APPROVED', approvedByUserId: w.user.controller, approvedAt: new Date() })).rejects.toThrow('ERP_STATEMENT_SET_VERSION');
        // Not even the owning role stores an approval by the person who prepared it.
        await expect(write({ setStatus: 'APPROVED', approvedByUserId: w.user.owner, approvedAt: new Date(), version: 3 })).rejects.toThrow();
        await approveErpStatements(c.controller, c.bookId, set.id, { expectedVersion: 2 });
        await expect(write({ statementsJson: {}, version: 4 })).rejects.toThrow('ERP_STATEMENT_SET_FROZEN');
        await expect(write({ setStatus: 'DRAFT', version: 4 })).rejects.toThrow('ERP_STATEMENT_SET_STEP');
    });
});
