/**
 * Changes to a fixed asset (Inflect Business P18.1) against the real
 * database: moved between cost centres, impaired, estimated again and disposed
 * of, each proposed by one person, approved by another, and tied to the ledger.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { approveErpAssetEvent, closeErpAssetEvent, proposeErpAssetEvent } from '@/app-layer/usecases/erp/assets/events';
import { getErpAsset, getErpAssetRollForward } from '@/app-layer/usecases/erp/assets/reads';
import { readFixedAssetsCloseSourceInTx } from '@/app-layer/usecases/erp/assets/close-source';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpaevt', { explicitT1: true });
const a = assetWorld(prisma, w);
let book: AssetBook;
let laptop = '';
let server = '';
let desk = '';

beforeAll(async () => {
    await w.setUp();
    book = await a.openAssetBook('EVT', '200000621', ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05']);
    laptop = (await a.owned(book, '2026-01-10', 120_000, { shares: [{ costCenter: 'CC-A', shareBp: 10_000 }] })).id;
    server = (await a.owned(book, '2026-01-10', 240_000, { components: [{ label: 'Server', costMinor: 240_000, lifeMonths: 24 }] })).id;
    desk = (await a.owned(book, '2026-01-10', 60_000)).id;
    await a.charge(book, '2026-01');
    await a.charge(book, '2026-02');
});

afterAll(async () => {
    await w.tearDown(a.tables());
    await prisma.$disconnect();
});

const linesOf = async (journalId: string | null) =>
    (await prisma.erpJournalLine.findMany({ where: { journalId: journalId as string }, include: { account: true } })).map((l) => `${l.account.code} ${l.debitMinor || 0} ${l.creditMinor || 0}`).sort();
const agrees = async (periodCode: string) => {
    const reading = await runInTenantContext(await a.as('reader'), (db) => readFixedAssetsCloseSourceInTx(db, w.T1, book.bookId, periodCode));
    expect(reading.figures.every((f) => f.differenceMinor === '0')).toBe(true);
    return reading;
};

describe('changes in the register', () => {
    it('moves the cost to another cost centre from the month on', async () => {
        const moved = await a.changed(book, laptop, '2026-03-01', { kind: 'TRANSFER', shares: [{ costCenter: 'CC-B', shareBp: 10_000 }] });
        expect(moved).toMatchObject({ eventStatus: 'APPROVED', journalId: null });
        const run = await a.charge(book, '2026-03');
        const line = await prisma.erpJournalLine.findFirstOrThrow({ where: { journalId: run.journalId as string, debitMinor: 10_000, account: { code: '603' }, costCenter: { code: 'CC-B' } } });
        expect(line.debitMinor).toBe(10_000);
        expect((await getErpAsset(await a.as('reader'), book.bookId, laptop)).allocations).toHaveLength(2);
    });

    it('impairs what the asset is carried at, and spreads the rest over the life left', async () => {
        const done = await a.changed(book, server, '2026-03-31', { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 22_000 }] });
        expect(await linesOf(done.journalId)).toEqual(['2414 0 22000', '608 22000 0']);
        // €2,400 less two months of €100 and €220 leaves €1,980 over 22 months: €90 a month.
        const detail = await getErpAsset(await a.as('reader'), book.bookId, server);
        expect(detail.components[0].schedules.find((s) => s.purpose === 'BOOK')?.forecast[0]).toMatchObject({ periodCode: '2026-04', amountMinor: '9000' });
        expect((await agrees('2026-03')).agrees).toBe(true);
    });

    it('takes a new estimate from the next month and posts nothing', async () => {
        const done = await a.changed(book, laptop, '2026-03-31', { kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 20, residualMinor: 20_000 }] });
        expect(done.journalId).toBeNull();
        const detail = await getErpAsset(await a.as('reader'), book.bookId, laptop);
        expect(detail.components[0].schedules.find((s) => s.purpose === 'BOOK')?.forecast[0]).toMatchObject({ periodCode: '2026-04', amountMinor: '4000' });
    });

    it('disposes of an asset at a loss after its last month, and the register lets it go', async () => {
        expect(await reasonOf(a.propose(book, desk, '2026-04-20', { kind: 'DISPOSAL', proceedsMinor: 30_000, proceedsAccount: '499' }))).toBe('ERP_ASSET_DEPRECIATION_DUE');
        await a.charge(book, '2026-04');
        const done = await a.changed(book, desk, '2026-04-20', { kind: 'DISPOSAL', proceedsMinor: 30_000, proceedsAccount: '499' });
        // €600 less three months of €50 is €450, sold for €300.
        expect(await linesOf(done.journalId)).toEqual(['204 0 60000', '2414 15000 0', '499 30000 0', '609 15000 0']);
        expect(await prisma.fixedAsset.findUniqueOrThrow({ where: { id: desk } })).toMatchObject({ assetStatus: 'DISPOSED' });
        expect((await agrees('2026-04')).agrees).toBe(true);
        await agrees('2026-03');
        expect(await getErpAssetRollForward(await a.as('reader'), book.bookId, { fromPeriod: '2026-01', toPeriod: '2026-04' })).toMatchObject({ agrees: true, rows: [{ disposalsMinor: '60000', closingCostMinor: '360000' }] });
        expect(await reasonOf(a.propose(book, desk, '2026-05-01', { kind: 'TRANSFER', shares: [] }))).toBe('ERP_ASSET_STATE');
    });
});

describe('the rules of a change', () => {
    it('one waits at a time; the proposer does not decide it; a stale version and another book are refused', async () => {
        const controller = await a.as('controller');
        const commandId = a.cmd();
        const input = { commandId, effectiveOn: '2026-05-02', reference: 'PROT-9', change: { kind: 'TRANSFER' as const, shares: [{ costCenter: 'CC-A', shareBp: 10_000 }] } };
        const mine = await proposeErpAssetEvent(controller, book.bookId, laptop, input);
        expect(await proposeErpAssetEvent(controller, book.bookId, laptop, input)).toMatchObject({ id: mine.id, replayed: true });
        expect(await reasonOf(proposeErpAssetEvent(controller, book.bookId, laptop, { ...input, effectiveOn: '2026-05-03' }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(a.propose(book, laptop, '2026-05-04', { kind: 'TRANSFER', shares: [] }))).toBe('ERP_ASSET_CHANGE_WAITING');
        const at = { expectedVersion: mine.version };
        expect(await reasonOf(approveErpAssetEvent(controller, book.bookId, laptop, mine.id, at))).toBe('ERP_ASSET_SELF_APPROVAL');
        expect(await reasonOf(approveErpAssetEvent(await a.as('clerk'), book.bookId, laptop, mine.id, at))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(approveErpAssetEvent(await a.as('owner'), book.bookId, server, mine.id, at))).toBe('status-404');
        expect(await reasonOf(approveErpAssetEvent(await a.as('owner2'), book.bookId, laptop, mine.id, at))).toBe('status-404');
        expect(await reasonOf(approveErpAssetEvent(await a.as('owner'), book.bookId, laptop, mine.id, { expectedVersion: 4 }))).toBe('ERP_STALE_VERSION');
        const back = await closeErpAssetEvent(controller, book.bookId, laptop, mine.id, { ...at, closedCode: 'DUPLICATE', as: 'WITHDRAWN' });
        expect(back.eventStatus).toBe('WITHDRAWN');
    });

    it('two approvals of one impairment at once post one journal', async () => {
        await a.charge(book, '2026-05');
        const e = await a.propose(book, server, '2026-05-31', { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 1_000 }] });
        const both = await Promise.all((['owner', 'controller'] as const).map(async (p) => reasonOf(approveErpAssetEvent(await a.as(p), book.bookId, server, e.id, { expectedVersion: e.version }))));
        expect(both).toContain('resolved');
        expect(await prisma.erpSourceEvent.count({ where: { bookId: book.bookId, documentType: 'ASSET_CHANGE', sourceId: e.id } })).toBe(1);
        expect((await agrees('2026-05')).agrees).toBe(true);
    });

    it('refuses more than the asset is carried at, a second start and no change at all', async () => {
        expect(await reasonOf(a.propose(book, server, '2026-05-31', { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 999_999 }] }))).toBe('ERP_ASSET_AMOUNT_ABOVE_CARRYING');
        expect(await reasonOf(a.propose(book, server, '2026-05-31', { kind: 'IMPAIRMENT', components: [{ componentNo: 4, amountMinor: 1 }] }))).toBe('ERP_ASSET_UNKNOWN_COMPONENT');
        expect(await reasonOf(a.propose(book, server, '2026-04-30', { kind: 'DISPOSAL', proceedsMinor: 0 }))).toBe('ERP_ASSET_CHANGE_TOO_EARLY');
        expect(await reasonOf(a.propose(book, laptop, '2026-05-31', { kind: 'DISPOSAL', proceedsMinor: 5 }))).toBe('ERP_ASSET_PROCEEDS');
    });

    it('the database refuses a decided change rewritten, a schedule with no change behind it and a disposal by hand', async () => {
        const e = await prisma.fixedAssetEvent.findFirstOrThrow({ where: { assetId: server, eventStatus: 'APPROVED' } });
        await expect(prisma.fixedAssetEvent.update({ where: { id: e.id }, data: { evidenceReference: 'X', version: e.version + 1 } })).rejects.toThrow('ERP_ASSET_CHANGE_FIXED');
        const s = await prisma.fixedAssetSchedule.findFirstOrThrow({ where: { assetId: server, schedulePurpose: 'BOOK' }, orderBy: { revision: 'desc' } });
        const { id: _id, createdAt: _createdAt, ...copy } = s;
        await expect(prisma.fixedAssetSchedule.create({ data: { ...copy, eventId: 'none', revision: s.revision + 1 } })).rejects.toThrow('ERP_ASSET_WRITTEN_ONCE');
        const asset = await prisma.fixedAsset.findUniqueOrThrow({ where: { id: server } });
        await expect(prisma.fixedAsset.update({ where: { id: server }, data: { assetStatus: 'DISPOSED', disposedOn: new Date('2026-05-31T00:00:00Z'), version: asset.version + 1 } })).rejects.toThrow('ERP_ASSET_FIXED');
        const waiting = await a.propose(book, server, '2026-05-31', { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 500 }] });
        await expect(prisma.fixedAssetEvent.update({
            where: { id: waiting.id }, data: { eventStatus: 'APPROVED', decidedByUserId: w.user.controller, decidedAt: new Date(), version: 2 },
        })).rejects.toThrow('ERP_ASSET_JOURNAL');
    });
});
