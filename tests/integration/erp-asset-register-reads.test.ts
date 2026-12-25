/**
 * What a reader of the fixed-asset register sees (Inflect Business P18.1):
 * the list by its filters and a page at a time, one asset's forecast from the
 * first month still open, its charges, the roll-forward and the export.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { assetWorld, COMPUTERS, type AssetBook } from '../helpers/erp-assets-fixture';
import { draftErpAsset, withdrawErpAsset, type AssetDraftInput } from '@/app-layer/usecases/erp/assets/assets';
import { createErpAssetClass } from '@/app-layer/usecases/erp/assets/classes';
import { getErpDepreciationRun, listErpDepreciationRuns } from '@/app-layer/usecases/erp/assets/depreciation';
import { exportErpAssetRegister, getErpAsset, getErpAssetRollForward, listErpAssetCharges, listErpAssets } from '@/app-layer/usecases/erp/assets/reads';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erparead', { explicitT1: true });
const a = assetWorld(prisma, w);
let book: AssetBook;
let vanClassId = '';
/** Asset ids by number: a laptop in use, a draft, a van, and a server that left in February. */
let ada = '';
let boris = '';
let van = '';
let server = '';

const NOT_AN_ID = 'x'.repeat(65);

/** An old asset taken over in January 2026. */
const old = (b: AssetBook, label: string, costMinor: number, lifeMonths: number, over: Partial<AssetDraftInput> = {}, prior: { priorBookMinor?: number; priorTaxMinor?: number } = {}) =>
    a.draftOf(b, '', '2025-06-10', costMinor, {
        label, source: { kind: 'OPENING', openingPeriod: '2026-01' }, reference: 'CARD-1', components: [{ label, costMinor, lifeMonths, ...prior }], ...over,
    });
const list = async (query?: Parameters<typeof listErpAssets>[2]) => listErpAssets(await a.as('reader'), book.bookId, query);
const numbers = async (query?: Parameters<typeof listErpAssets>[2]) => (await list(query)).assets.map((x) => x.assetNumber);

beforeAll(async () => {
    await w.setUp();
    book = await a.openAssetBook('RDS', '200000641', ['2026-01', '2026-02', '2026-03']);
    vanClassId = (await createErpAssetClass(await a.as('clerk'), book.bookId, { code: 'VAN', label: 'Vans', usefulLifeMonths: 48, taxCategory: 'V', ...COMPUTERS })).id;
    ada = (await a.approved(book, old(book, 'Laptop Ada', 120_000, 12, { itAssetId: 'it-ada' }))).id;
    boris = (await draftErpAsset(await a.as('clerk'), book.bookId, old(book, 'Laptop Boris', 90_000, 9))).id;
    van = (await a.approved(book, old(book, 'Van', 240_000, 20, { classId: vanClassId }, { priorBookMinor: 40_000, priorTaxMinor: 30_000 }))).id;
    server = (await a.approved(book, old(book, 'Server', 60_000, 6))).id;
    await a.charge(book, '2026-01');
    await a.charge(book, '2026-02');
    await a.changed(book, server, '2026-02-20', { kind: 'DISPOSAL', proceedsMinor: 0 });
});

afterAll(async () => {
    await w.tearDown(a.tables());
    await prisma.$disconnect();
});

describe('the list of assets', () => {
    it('shows every asset, the newest first, with what is written off and what is left', async () => {
        const { assets, nextCursor } = await list();
        expect(assets.map((x) => [x.assetNumber, x.assetStatus, x.writtenOffMinor, x.carryingMinor])).toEqual([
            [4, 'DISPOSED', '20000', '0'], [3, 'ACTIVE', '60000', '180000'], [2, 'DRAFT', '0', '90000'], [1, 'ACTIVE', '20000', '100000'],
        ]);
        expect(nextCursor).toBeNull();
    });

    it('narrows by status, class, IT asset and part of the name in any case', async () => {
        expect(await numbers({ assetStatus: 'DRAFT' })).toEqual([2]);
        expect(await numbers({ classId: vanClassId })).toEqual([3]);
        expect(await numbers({ itAssetId: 'it-ada' })).toEqual([1]);
        expect(await numbers({ search: ' LAPTOP ' })).toEqual([2, 1]);
        expect(await numbers({ search: 'laptop', assetStatus: 'ACTIVE' })).toEqual([1]);
        expect(await numbers({ search: '   ' })).toEqual([4, 3, 2, 1]);
        expect(await list({ search: 'nothing by this name' })).toEqual({ assets: [], nextCursor: null });
        expect(await reasonOf(list({ assetStatus: 'SOLD' }))).toBe('ERP_FIELD_INVALID');
    });

    it('reads a page at a time without repeating or skipping one', async () => {
        const first = await list({ limit: 3 });
        expect(first.assets.map((x) => x.assetNumber)).toEqual([4, 3, 2]);
        expect(first.nextCursor).toBe(boris);
        const rest = await list({ limit: 3, cursor: boris });
        expect([rest.assets.map((x) => x.assetNumber), rest.nextCursor]).toEqual([[1], null]);
        expect(await numbers({ limit: 1, cursor: NOT_AN_ID })).toEqual([4]);
    });

    it('answers another workspace with a 404', async () => {
        expect(await reasonOf(listErpAssets(await a.as('owner2'), book.bookId))).toBe('status-404');
    });
});

describe('one asset', () => {
    const forecastOf = async (b: AssetBook, id: string) => {
        const { schedules } = (await getErpAsset(await a.as('reader'), b.bookId, id)).components[0];
        return schedules.find((s) => s.purpose === 'BOOK');
    };

    it('forecasts from the first month still open to the last cent', async () => {
        const s = await forecastOf(book, ada);
        expect(s?.forecast).toHaveLength(10);
        expect(s?.forecast[0]).toEqual({ periodCode: '2026-03', amountMinor: '10000', cumulativeMinor: '30000' });
        expect(s?.forecast.at(-1)).toEqual({ periodCode: '2026-12', amountMinor: '10000', cumulativeMinor: '120000' });
        expect(s?.forecastTruncated).toBe(false);
    });

    it('a disposed or withdrawn asset has no months to come', async () => {
        expect(await forecastOf(book, server)).toMatchObject({ forecast: [], carryingMinor: '0', writtenOffMinor: '20000' });
        const clerk = await a.as('clerk');
        const other = await a.openAssetBook('RDW', '200000642', ['2026-01']);
        const draft = await draftErpAsset(clerk, other.bookId, old(other, 'Printer', 12_000, 12));
        expect((await forecastOf(other, draft.id))?.forecast).toHaveLength(12);
        await withdrawErpAsset(clerk, other.bookId, draft.id, { expectedVersion: draft.version, closedCode: 'DUPLICATE' });
        expect(await forecastOf(other, draft.id)).toMatchObject({ forecast: [], carryingMinor: '12000' });
    });

    it('with every month closed, forecasts from the month after the newest', async () => {
        const closed = await a.openAssetBook('RDC', '200000643', ['2026-01', '2026-02']);
        const late = await a.approved(closed, old(closed, 'Desk', 12_000, 12));
        await a.closeMonth(closed, '2026-01');
        await a.closeMonth(closed, '2026-02');
        // January and February were never charged, so March owes three months.
        expect((await forecastOf(closed, late.id))?.forecast[0]).toEqual({ periodCode: '2026-03', amountMinor: '3000', cumulativeMinor: '3000' });
    });

    it('in a book with no month in euro yet, forecasts from January 2026, and says when it goes on', async () => {
        const before = await a.openAssetBook('RDB', '200000644', ['2025-12']);
        const draft = await draftErpAsset(await a.as('clerk'), before.bookId, old(before, 'Building', 200_000, 200));
        const s = await forecastOf(before, draft.id);
        expect(s?.forecast[0]).toEqual({ periodCode: '2026-01', amountMinor: '1000', cumulativeMinor: '1000' });
        expect([s?.forecast.length, s?.forecastTruncated]).toEqual([120, true]);
    });
});

describe('what was charged', () => {
    it('lists one asset\'s charges by month, and only the accounting ones name a journal', async () => {
        const reader = await a.as('reader');
        const all = await listErpAssetCharges(reader, book.bookId, ada);
        expect(all.charges.map((c) => [c.periodCode, c.purpose, c.amountMinor, c.cumulativeMinor, c.journalId !== null])).toEqual([
            ['2026-02', 'BOOK', '10000', '20000', true], ['2026-02', 'TAX', '5000', '10000', false],
            ['2026-01', 'BOOK', '10000', '10000', true], ['2026-01', 'TAX', '5000', '5000', false],
        ]);
        const first = await listErpAssetCharges(reader, book.bookId, ada, { limit: 3 });
        expect(first.nextCursor).toBe(all.charges[2].id);
        const rest = await listErpAssetCharges(reader, book.bookId, ada, { limit: 3, cursor: all.charges[2].id });
        expect(rest).toEqual({ charges: [all.charges[3]], nextCursor: null });
        expect(await listErpAssetCharges(reader, book.bookId, boris)).toEqual({ charges: [], nextCursor: null });
    });

    it('lists the batches by month and state, a page at a time', async () => {
        const reader = await a.as('reader');
        const all = await listErpDepreciationRuns(reader, book.bookId);
        expect(all.runs.map((r) => [r.periodCode, r.runStatus, r.bookTotalMinor, r.taxTotalMinor])).toEqual([['2026-02', 'POSTED', '30000', '12500'], ['2026-01', 'POSTED', '30000', '12500']]);
        const first = await listErpDepreciationRuns(reader, book.bookId, { limit: 1 });
        expect([first.runs.map((r) => r.periodCode), first.nextCursor]).toEqual([['2026-02'], all.runs[0].id]);
        const rest = await listErpDepreciationRuns(reader, book.bookId, { limit: 1, cursor: all.runs[0].id });
        expect([rest.runs.map((r) => r.periodCode), rest.nextCursor]).toEqual([['2026-01'], null]);
        expect((await listErpDepreciationRuns(reader, book.bookId, { runStatus: 'POSTED', periodCode: '2026-01' })).runs).toHaveLength(1);
        expect((await listErpDepreciationRuns(reader, book.bookId, { runStatus: 'PREPARED' })).runs).toEqual([]);
        expect(await reasonOf(listErpDepreciationRuns(reader, book.bookId, { runStatus: 'LOST' }))).toBe('ERP_FIELD_INVALID');
    });

    it('reads a batch\'s lines in the register\'s order, a page at a time, and no batch by a malformed id', async () => {
        const reader = await a.as('reader');
        const runId = (await listErpDepreciationRuns(reader, book.bookId)).runs[0].id;
        const all = await getErpDepreciationRun(reader, book.bookId, runId);
        expect(all.lines.map((l) => [l.assetNumber, l.purpose, l.amountMinor])).toEqual([
            [1, 'BOOK', '10000'], [1, 'TAX', '5000'], [3, 'BOOK', '10000'], [3, 'TAX', '5000'], [4, 'BOOK', '10000'], [4, 'TAX', '2500'],
        ]);
        const first = await getErpDepreciationRun(reader, book.bookId, runId, { limit: 4 });
        expect(first.nextCursor).toBe(all.lines[3].id);
        const rest = await getErpDepreciationRun(reader, book.bookId, runId, { limit: 4, cursor: all.lines[3].id });
        expect([rest.lines, rest.nextCursor]).toEqual([all.lines.slice(4), null]);
        expect(await reasonOf(getErpDepreciationRun(reader, book.bookId, NOT_AN_ID))).toBe('status-404');
    });
});

describe('the roll-forward and the export', () => {
    it('adds up from the first month\'s start to the last one\'s end', async () => {
        const reader = await a.as('reader');
        const both = await getErpAssetRollForward(reader, book.bookId, { fromPeriod: '2026-01', toPeriod: '2026-02' });
        expect(both.agrees).toBe(true);
        expect(both.rows).toEqual([expect.objectContaining({
            costAccount: '204', openingCostMinor: '0', additionsMinor: '420000', disposalsMinor: '60000', closingCostMinor: '360000',
            broughtInMinor: '40000', chargedMinor: '60000', releasedMinor: '20000', closingAccumulatedMinor: '80000',
        })]);
        const second = await getErpAssetRollForward(reader, book.bookId, { fromPeriod: '2026-02' });
        expect(second).toMatchObject({ toPeriod: '2026-02', agrees: true, rows: [{ openingCostMinor: '420000', additionsMinor: '0', openingAccumulatedMinor: '70000', chargedMinor: '30000' }] });
    });

    it('refuses a window that ends before it begins, or begins before the euro', async () => {
        const reader = await a.as('reader');
        expect(await reasonOf(getErpAssetRollForward(reader, book.bookId, { fromPeriod: '2026-02', toPeriod: '2026-01' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(getErpAssetRollForward(reader, book.bookId, { fromPeriod: '2025-12', toPeriod: '2026-01' }))).toBe('ERP_ASSET_BEFORE_EURO');
        expect(await reasonOf(exportErpAssetRegister(reader, book.bookId, { periodCode: '2025-12' }))).toBe('ERP_ASSET_BEFORE_EURO');
    });

    it('exports what the book held at a month\'s end, a row a component, and records it', async () => {
        const reader = await a.as('reader');
        const january = await exportErpAssetRegister(reader, book.bookId, { periodCode: '2026-01' });
        const february = await exportErpAssetRegister(reader, book.bookId, { periodCode: '2026-02' });
        const first = (csv: string) => csv.split('\n').slice(1).map((line) => line.split(',')[0]);
        expect([first(january.csv), january.rows, january.filename]).toEqual([['"A-1"', '"A-3"', '"A-4"'], 3, 'fixed-assets-2026-01.csv']);
        // The server left in February.
        expect([first(february.csv), february.rows]).toEqual([['"A-1"', '"A-3"'], 2]);
        const row = ['A-3', '1', 'Van', 'Van', 'VAN', 'OPENING', 'CARD-1', '2025-06-10', '2026-01-01', '204', '2414', 'EUR', '2400.00', '600.00', '1800.00', '400.00', '2000.00'];
        expect(february.csv.split('\n')[2]).toBe(row.map((cell) => `"${cell}"`).join(','));
        const recorded = await prisma.auditLog.findMany({ where: { tenantId: w.T1, action: 'ERP_ASSET_REGISTER_EXPORTED', entityId: book.bookId }, select: { detailsJson: true, userId: true } });
        expect(recorded.map((r) => r.detailsJson)).toEqual(expect.arrayContaining([expect.objectContaining({ periodCode: '2026-01', rows: 3 }), expect.objectContaining({ periodCode: '2026-02', rows: 2 })]));
        expect(new Set(recorded.map((r) => r.userId))).toEqual(new Set([w.user.reader]));
        expect(JSON.stringify(recorded)).not.toContain('Van');
    });
});
