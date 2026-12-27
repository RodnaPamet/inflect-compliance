/**
 * What the corporate tax of a closed year stands on (Inflect Business P19),
 * against the real database: the chart as the close froze it, the current tax
 * apart from the deferred one, amounts larger than a ledger line holds, and
 * everybody whose hand the figures carry. No live service is reached and no
 * real taxpayer is named.
 *
 * December 2026 (EUR): capital 1,000.00, sales of 20,000.00 and services of
 * 5,000.00, so a profit of 15,000.00 and a tax of 1,500.00. The close books
 * the tax, and 40.00 of deferred tax beside it.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { addErpCitEntry, removeErpCitEntry, type CitEntryInput } from '@/app-layer/usecases/erp/cit/entries';
import { setErpCitFacts } from '@/app-layer/usecases/erp/cit/facts';
import { getErpCitYear } from '@/app-layer/usecases/erp/cit/year';
import { readCitStandingInTx, readCitYearSourceInTx } from '@/app-layer/usecases/erp/cit/source';
import { decideErpCloseAdjustment, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { createErpAccount, updateErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { runInTenantContext } from '@/lib/db-context';
import { citRulesetFor, type CitRuleset } from '@/lib/erp/cit/ruleset';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpcitf', { explicitT1: true });
const cw = closeWorld(prisma, w);
const D = (code: string, amount: string) => closeLine(code, 'DEBIT', amount);
const C = (code: string, amount: string) => closeLine(code, 'CREDIT', amount);
const RULES = citRulesetFor(2026) as CitRuleset;

let c: CloseCompany;
const at = () => ({ bookId: c.bookId, taxYear: 2026 });
const entry = (over: Partial<CitEntryInput>): CitEntryInput => ({
    ...at(), entryKind: 'ADJUSTMENT', entryCode: '7092', amount: '300.00', proofRef: 'DMS-1', explanation: 'Fines of the year', commandId: `cit-${randomUUID()}`, ...over,
});
const source = () => runInTenantContext(c.owner, async (db) => {
    const standing = await readCitStandingInTx(db, w.T1, c.bookId, 2026);
    if (!standing.basis) throw new Error('The year is not closed');
    return readCitYearSourceInTx(db, c.owner, c.bookId, 2026, RULES, { ...standing, basis: standing.basis });
});

beforeAll(async () => {
    await w.setUp();
    c = await cw.company(['2026-12']);
    for (const [code, nature, statementLine] of [['695', 'DEBIT', 'PL.17'], ['699', 'DEBIT', 'PL.17'], ['497', 'CREDIT', 'BS.D.2']] as const) {
        await createErpAccount(c.owner, c.bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-12-01', statementLine });
    }
    await c.post('2026-12-02', [D('501', '1000.00'), C('101', '1000.00')]);
    await c.post('2026-12-05', [D('501', '20000.00'), C('702', '20000.00')]);
    await c.post('2026-12-06', [D('602', '5000.00'), C('501', '5000.00')]);
    await setErpCitFacts(c.clerk, { ...at(), activity: 'ACTIVE', lossElection: 'NOT_ELECTED', advanceRegime: 'NONE', overpaidUse: null, expectedVersion: 0 });

    const run = (await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-12', commandId: closeCommand() })).id;
    const version = async () => (await getErpCloseRun(c.owner, c.bookId, run)).version;
    await freezeErpCloseRun(c.owner, c.bookId, run, { expectedVersion: await version() });
    const book = async (input: Pick<Parameters<typeof proposeErpCloseAdjustment>[3], 'adjustmentKind' | 'lines' | 'resultAccountCode'>) => {
        const p = await proposeErpCloseAdjustment(c.owner, c.bookId, run, { ...input, evidenceReference: 'CIT-2026', commandId: closeCommand() });
        await decideErpCloseAdjustment(c.controller, c.bookId, p.id, { decision: 'APPROVE', expectedVersion: 1 });
    };
    await book({ adjustmentKind: 'CORPORATE_TAX', lines: [D('695', '1500.00'), C('498', '1500.00')] });
    await book({ adjustmentKind: 'CORPORATE_TAX', lines: [D('699', '40.00'), C('497', '40.00')] });
    await book({ adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' });
    await c.signAll(run);
    await freezeErpCloseRun(c.owner, c.bookId, run, { expectedVersion: await version() });
    await lockErpCloseRun(c.controller, c.bookId, run, { expectedVersion: await version() });
});
afterAll(async () => {
    await cw.tearDown([(q) => prisma.erpCitEntry.deleteMany(q), (q) => prisma.erpCitYear.deleteMany(q)]);
    await prisma.$disconnect();
});

describe('a locked year', () => {
    it('keeps the deferred tax the close booked apart from the current tax', async () => {
        const s = await source();
        expect(s.computation).toMatchObject({ accountingResultMinor: '1500000', taxDueMinor: '150000' });
        expect(s.close).toMatchObject({ basis: 'LOCKED', bookedTaxMinor: '150000', deferredTaxMinor: '4000' });
        // The forty of deferred tax neither makes the booked tax wrong nor goes unsaid.
        expect(s.findings.map((f) => f.code)).not.toContain('CIT_BOOKED_TAX_DIFFERS');
        expect(s.findings).toContainEqual(expect.objectContaining({ code: 'CIT_DEFERRED_TAX', severity: 'WARNING', values: { amountMinor: '4000' } }));
    });

    it('is read on the chart its close froze, wherever an account stands today', async () => {
        const before = await source();
        // Services stop being an expense in the chart, and the tax account stops being tax.
        for (const code of ['602', '695']) {
            const held = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: c.bookId, code }, select: { id: true, version: true } });
            await updateErpAccount(c.owner, held.id, { expectedVersion: held.version, statementLine: 'BS.B.II.4' });
        }
        const after = await source();
        expect(after.computation.accountingResultMinor).toBe('1500000');
        expect(after.close).toEqual(before.close);
        expect(after.sourceHash).toBe(before.sourceHash);
    });

    it('takes an amount above what one ledger line holds, up to what an entry holds', async () => {
        const large = await addErpCitEntry(c.controller, entry({ entryCode: '7150', amount: '21474836.47', explanation: 'An asset moved abroad' }));
        expect(large.amountMinor).toBe('2147483647');
        expect((await source()).computation.rows.find((r) => r.code === '7150')?.amountMinor).toBe('2147483647');
        await expect(addErpCitEntry(c.controller, entry({ amount: '21474836.48' }))).rejects.toMatchObject({ details: { reason: 'ERP_FIELD_INVALID', field: 'amount', max: '21474836.47' } });
    });

    it('counts whoever took an amount out among the people whose hand it carries', async () => {
        expect((await source()).contributorUserIds).toEqual([c.clerk.userId, c.controller.userId].sort());
        const held = await getErpCitYear(c.owner, at());
        const large = held.entries.find((e) => e.entryStatus === 'ACTIVE');
        await removeErpCitEntry(c.owner, String(large?.id), { expectedVersion: 1 });
        // The amount is gone and its author with it; the one who removed it is not.
        expect((await source()).contributorUserIds).toEqual([c.clerk.userId, c.owner.userId].sort());
    });

    it('keeps a stated zero of line 15: relief abroad took the whole tax', async () => {
        const zero = await addErpCitEntry(c.clerk, entry({ entryCode: '1500', amount: '0', explanation: 'Relief under a treaty' }));
        expect((await source()).computation).toMatchObject({ taxDueMinor: '0' });
        await removeErpCitEntry(c.clerk, zero.id, { expectedVersion: 1 });
    });

    it('offers changes to whoever keeps the books, and to nobody else', async () => {
        expect((await getErpCitYear(c.clerk, at())).can).toEqual({ manage: true });
        const auditor = await w.ctxOf(w.T1, 'auditor');
        expect((await getErpCitYear(auditor, at())).can).toEqual({ manage: false });
        expect(await reasonOf(addErpCitEntry(auditor, entry({})))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    });
});
