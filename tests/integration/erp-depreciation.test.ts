/**
 * Monthly depreciation (Inflect Business P18.1) against the real database:
 * prepared by one person and posted by another as one journal, each month
 * once, in order, and complete after an interrupted posting. The last block is
 * the exit gate's €1,200 asset over twelve months.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { runInTenantContext } from '@/lib/db-context';
import {
    approveErpDepreciation, discardErpDepreciation, getErpDepreciationRun, listErpDepreciationRuns, prepareErpDepreciation,
} from '@/app-layer/usecases/erp/assets/depreciation';
import { exportErpAssetRegister, getErpAsset, getErpAssetRollForward, listErpAssetCharges, listErpAssets } from '@/app-layer/usecases/erp/assets/reads';
import { readFixedAssetsCloseSourceInTx } from '@/app-layer/usecases/erp/assets/close-source';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

let mockDieAfterPosting = false;
let mockPostingActive = true;
jest.mock('@/lib/erp/posting-brake', () => Object.defineProperty({}, 'ERP_POSTING_ACTIVE', { enumerable: true, get: () => mockPostingActive }));
jest.mock('@/app-layer/usecases/erp/journals', () => {
    const actual = jest.requireActual('@/app-layer/usecases/erp/journals');
    return {
        ...actual,
        postErpSourceEvent: async (...args: unknown[]) => {
            const done = await actual.postErpSourceEvent(...args);
            if (mockDieAfterPosting) throw new Error('the process stopped here');
            return done;
        },
    };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpdep', { explicitT1: true });
const a = assetWorld(prisma, w);
const months = (from: string, count: number) => Array.from({ length: count }, (_, i) => {
    const at = Number(from.slice(0, 4)) * 12 + Number(from.slice(5)) - 1 + i;
    return `${Math.trunc(at / 12)}-${String((at % 12) + 1).padStart(2, '0')}`;
});
let book: AssetBook;

beforeAll(async () => {
    await w.setUp();
    book = await a.openAssetBook('DEP', '200000611', months('2026-01', 6));
});

afterEach(() => {
    mockDieAfterPosting = false;
    mockPostingActive = true;
});

afterAll(async () => {
    await w.tearDown(a.tables());
    await prisma.$disconnect();
});

const prepare = async (periodCode: string, commandId = a.cmd(), b = book) => prepareErpDepreciation(await a.as('clerk'), b.bookId, { commandId, periodCode });
const approve = async (run: { id: string; version: number }, person: 'owner' | 'controller' = 'controller') =>
    approveErpDepreciation(await a.as(person), book.bookId, run.id, { expectedVersion: run.version });
const source = async (b: AssetBook, periodCode: string) => runInTenantContext(await a.as('reader'), (db) => readFixedAssetsCloseSourceInTx(db, w.T1, b.bookId, periodCode));

describe('a month\'s batch', () => {
    let assetId = '';

    it('charges €100 of a €1,200 asset and €200 of a €12,000 one, in one journal split by cost centre', async () => {
        assetId = (await a.owned(book, '2026-01-10', 120_000, { shares: [{ costCenter: 'CC-A', shareBp: 7_500 }, { costCenter: 'CC-B', shareBp: 2_500 }] })).id;
        await a.owned(book, '2026-01-11', 1_200_000, { components: [{ label: 'Server', costMinor: 1_200_000, lifeMonths: 60 }] });
        expect((await source(book, '2026-01')).agrees).toBe(false);
        // The accounting charge starts the month after; tax starts in the month of service, and posts nothing.
        const january = await prepare('2026-01');
        expect(january.bookTotalMinor).toBe('0');
        expect(Number(january.taxTotalMinor)).toBeGreaterThan(0);
        expect((await approve(january)).journalId).toBeNull();
        const run = await prepare('2026-02');
        expect(run).toMatchObject({ runStatus: 'PREPARED', bookTotalMinor: '30000' });
        expect((await source(book, '2026-02')).blockers.map((b) => b.code)).toContain('DEPRECIATION_AWAITING_APPROVAL');
        const done = await approve(run);
        expect(done.runStatus).toBe('POSTED');
        const journal = await prisma.erpJournal.findUniqueOrThrow({ where: { id: done.journalId as string }, include: { lines: { include: { account: true } } } });
        expect(journal.entryDate.toISOString().slice(0, 10)).toBe('2026-02-28');
        const by = journal.lines.map((l) => `${l.account.code} ${l.debitMinor || 0} ${l.creditMinor || 0}`).sort();
        expect(by).toEqual(['2414 0 30000', '603 20000 0', '603 2500 0', '603 7500 0']);
        expect(await source(book, '2026-02')).toMatchObject({ applies: true, agrees: true, blockers: [] });
        const charges = await listErpAssetCharges(await a.as('reader'), book.bookId, assetId);
        expect(charges.charges.find((c) => c.purpose === 'BOOK')).toMatchObject({ periodCode: '2026-02', amountMinor: '10000', cumulativeMinor: '10000', journalId: done.journalId });
        const seen = await getErpDepreciationRun(await a.as('reader'), book.bookId, run.id);
        expect(JSON.stringify(seen)).toContain('10000');
        expect((await listErpDepreciationRuns(await a.as('reader'), book.bookId, { periodCode: '2026-02' })).runs).toHaveLength(1);
    });

    it('charges a month once, and only after the month before it', async () => {
        expect(await reasonOf(prepare('2026-02'))).toBe('ERP_DEPRECIATION_NOTHING_DUE');
        expect(await reasonOf(prepare('2026-04'))).toBe('ERP_DEPRECIATION_EARLIER_DUE');
        expect(await reasonOf(prepare('2027-05'))).toBe('ERP_PERIOD_NOT_OPEN');
    });

    it('refuses the preparer, a person without the key, another workspace and a stale version', async () => {
        const run = await prepareErpDepreciation(await a.as('controller'), book.bookId, { commandId: a.cmd(), periodCode: '2026-03' });
        expect(await reasonOf(approve(run))).toBe('ERP_ASSET_SELF_APPROVAL');
        expect(await reasonOf(approveErpDepreciation(await a.as('clerk'), book.bookId, run.id, { expectedVersion: 1 }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(approveErpDepreciation(await a.as('owner2'), book.bookId, run.id, { expectedVersion: 1 }))).toBe('status-404');
        expect(await reasonOf(approve({ id: run.id, version: 5 }, 'owner'))).toBe('ERP_STALE_VERSION');
        const input = { expectedVersion: run.version, closedCode: 'DUPLICATE' };
        const gone = await discardErpDepreciation(await a.as('clerk'), book.bookId, run.id, input);
        expect(gone).toMatchObject({ runStatus: 'DISCARDED', replayed: false });
        expect(await discardErpDepreciation(await a.as('clerk'), book.bookId, run.id, input)).toMatchObject({ replayed: true });
        expect(await reasonOf(approve(run, 'owner'))).toBe('ERP_DEPRECIATION_STATE');
    });

    it('two people preparing one month leave one batch, and one command answers twice', async () => {
        const commandId = a.cmd();
        const outcomes = await Promise.all([reasonOf(prepare('2026-03', commandId)), reasonOf(prepare('2026-03', a.cmd()))]);
        expect(outcomes.sort()).toEqual(['ERP_DEPRECIATION_ALREADY_PREPARED', 'resolved']);
        const run = await prisma.erpDepreciationRun.findFirstOrThrow({ where: { bookId: book.bookId, periodCode: '2026-03', runStatus: 'PREPARED' } });
        expect((await prepare('2026-03', run.commandId)).id).toBe(run.id);
        expect(await reasonOf(prepare('2026-04', run.commandId))).toBe('ERP_COMMAND_REUSED');
        // Two approvals at once post one journal.
        const both = await Promise.all((['owner', 'controller'] as const).map((p) => reasonOf(approve(run, p))));
        expect(both).toContain('resolved');
        expect(await prisma.erpSourceEvent.count({ where: { bookId: book.bookId, documentType: 'DEPRECIATION', sourceId: run.id } })).toBe(1);
        expect(await a.balance(book, '603', '2026-03-31')).toBe(60_000);
    });

    it('sets a batch aside when an asset came in since', async () => {
        const run = await prepare('2026-04');
        await a.owned(book, '2026-03-05', 60_000);
        expect(await reasonOf(approve(run))).toBe('ERP_DEPRECIATION_CHANGED');
        expect(await prisma.erpDepreciationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ runStatus: 'DISCARDED', closedCode: 'SOURCE_CHANGED', journalId: null });
        // Its tax charge starts in March, so March gets a second batch, which posts nothing.
        expect(await reasonOf(prepare('2026-04'))).toBe('ERP_DEPRECIATION_EARLIER_DUE');
        const march = await prepare('2026-03');
        expect(march).toMatchObject({ runNo: 3, bookTotalMinor: '0' });
        expect(await approve(march)).toMatchObject({ runStatus: 'POSTED', journalId: null });
        const next = await prepare('2026-04');
        expect(next).toMatchObject({ runNo: 2, bookTotalMinor: '35000' });
        expect((await approve(next)).runStatus).toBe('POSTED');
    });

    it('finishes a batch whose journal was posted before the process stopped', async () => {
        const run = await prepare('2026-05');
        mockDieAfterPosting = true;
        await expect(approve(run)).rejects.toThrow('the process stopped here');
        mockDieAfterPosting = false;
        expect((await prisma.erpDepreciationRun.findUniqueOrThrow({ where: { id: run.id } })).runStatus).toBe('PREPARED');
        // Nothing else moves while a posted batch is unfinished, and it is not discarded.
        expect(await reasonOf(prepare('2026-06'))).toBe('ERP_DEPRECIATION_UNFINISHED');
        expect(await reasonOf(discardErpDepreciation(await a.as('clerk'), book.bookId, run.id, { expectedVersion: run.version, closedCode: 'DUPLICATE' }))).toBe('ERP_ASSET_ALREADY_POSTED');
        const done = await approve(run, 'owner');
        expect(done.runStatus).toBe('POSTED');
        expect(await prisma.erpSourceEvent.count({ where: { bookId: book.bookId, sourceId: run.id } })).toBe(1);
    });

    it('posts nothing while posting is stopped, or in a closed month', async () => {
        const run = await prepare('2026-06');
        mockPostingActive = false;
        expect(await reasonOf(approve(run))).toBe('ERP_POSTING_PAUSED');
        mockPostingActive = true;
        await a.closeMonth(book, '2026-06');
        expect(await reasonOf(approve(run))).toBe('ERP_PERIOD_CLOSED');
        expect((await prisma.erpDepreciationRun.findUniqueOrThrow({ where: { id: run.id } })).runStatus).toBe('PREPARED');
    });

    it('the database refuses a rewritten charge, a hand-made approval and a charge beyond the cost', async () => {
        const run = await prisma.erpDepreciationRun.findFirstOrThrow({ where: { bookId: book.bookId, periodCode: '2026-06', runStatus: 'PREPARED' } });
        const posted = await prisma.erpDepreciationRun.findFirstOrThrow({ where: { bookId: book.bookId, periodCode: '2026-05', runStatus: 'POSTED' } });
        await expect(prisma.erpDepreciationLine.updateMany({ where: { runId: posted.id }, data: { amountMinor: 1 } })).rejects.toThrow('ERP_DEPRECIATION_FIXED');
        await expect(prisma.erpDepreciationRun.update({ where: { id: posted.id }, data: { bookTotalMinor: 1, version: posted.version + 1 } })).rejects.toThrow('ERP_DEPRECIATION_FIXED');
        const byHand = { runStatus: 'POSTED', approvedByUserId: w.user.controller, approvedAt: new Date(), version: run.version + 1 } as const;
        // Another batch's journal is not this batch's.
        await expect(prisma.erpDepreciationRun.update({ where: { id: run.id }, data: { ...byHand, journalId: posted.journalId } })).rejects.toThrow('ERP_ASSET_JOURNAL');
        const line = await prisma.erpDepreciationLine.findFirstOrThrow({ where: { runId: run.id } });
        await expect(prisma.erpDepreciationLine.create({
            data: { tenantId: w.T1, runId: posted.id, assetId: line.assetId, componentId: line.componentId, schedulePurpose: 'BOOK', periodCode: '2026-05', amountMinor: 5, cumulativeMinor: 5 },
        })).rejects.toThrow('ERP_DEPRECIATION_FIXED');
        // A batch written by hand for more tax than the component cost, its own total right.
        const cost = (await prisma.fixedAssetComponent.findUniqueOrThrow({ where: { id: line.componentId } })).costMinor;
        const excess = await prisma.erpDepreciationRun.create({
            data: {
                tenantId: w.T1, bookId: book.bookId, periodCode: '2026-07', runNo: 1, currency: 'EUR', contentHash: 'c'.repeat(64), bookTotalMinor: 0, taxTotalMinor: cost + 1,
                preparedByUserId: w.user.clerk, commandId: a.cmd(), commandHash: 'd'.repeat(64),
                lines: { create: [{ tenantId: w.T1, assetId: line.assetId, componentId: line.componentId, schedulePurpose: 'TAX', periodCode: '2026-07', amountMinor: cost + 1, cumulativeMinor: cost + 1 }] },
            },
        });
        await expect(prisma.erpDepreciationRun.update({ where: { id: excess.id }, data: { ...byHand, version: 2 } })).rejects.toThrow('ERP_DEPRECIATION_ABOVE_COST');
        await expect(prisma.erpDepreciationRun.update({ where: { id: excess.id }, data: { ...byHand, version: 2, approvedByUserId: w.user.clerk } })).rejects.toThrow();
        expect((await listErpAssets(await a.as('reader'), book.bookId, { assetStatus: 'ACTIVE' })).assets).toHaveLength(3);
    });
});

describe('the exit gate: a €1,200 asset over twelve months', () => {
    it('is charged €100 a month, ends at zero, and agrees with the ledger and the roll-forward', async () => {
        const gate = await a.openAssetBook('GATE', '200000612', months('2026-01', 14));
        const asset = await a.owned(gate, '2026-01-15', 120_000);
        const totals: string[] = [];
        for (const m of months('2026-01', 13)) {
            const run = await prepare(m, a.cmd(), gate);
            const done = await approveErpDepreciation(await a.as('controller'), gate.bookId, run.id, { expectedVersion: run.version });
            if (done.bookTotalMinor !== '0') totals.push(`${m} ${done.bookTotalMinor}`);
        }
        expect(totals).toEqual(months('2026-02', 12).map((m) => `${m} 10000`));
        expect(await a.balance(gate, '2414')).toBe(-120_000);
        expect(await a.balance(gate, '603')).toBe(120_000);
        // The tax rate is slower than this life, so tax goes on; accounting is owed nothing more.
        expect((await prepare('2027-02', a.cmd(), gate)).bookTotalMinor).toBe('0');
        for (const m of ['2026-01', '2026-07', '2027-01']) expect((await source(gate, m)).figures.every((f) => f.differenceMinor === '0')).toBe(true);
        const year = await getErpAssetRollForward(await a.as('reader'), gate.bookId, { fromPeriod: '2026-01', toPeriod: '2026-12' });
        expect(year).toMatchObject({ agrees: true, rows: [{ openingCostMinor: '0', additionsMinor: '120000', closingCostMinor: '120000', chargedMinor: '110000', closingAccumulatedMinor: '110000' }] });
        const next = await getErpAssetRollForward(await a.as('reader'), gate.bookId, { fromPeriod: '2027-01' });
        expect(next).toMatchObject({ agrees: true, rows: [{ openingAccumulatedMinor: '110000', chargedMinor: '10000', closingAccumulatedMinor: '120000' }] });
        const detail = await getErpAsset(await a.as('reader'), gate.bookId, asset.id);
        expect(detail.components[0].schedules.find((s) => s.purpose === 'BOOK')).toMatchObject({ forecast: [] });
        const csv = await exportErpAssetRegister(await a.as('reader'), gate.bookId, { periodCode: '2027-01' });
        expect(csv.rows).toBe(1);
        expect(csv.csv).toContain('1200.00');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_ASSET_REGISTER_EXPORTED' } })).toBe(1);
    });
});
