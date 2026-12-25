/**
 * The stock file, from a synthetic source (Inflect Business P19). None is
 * registered in the product, so this is the only place it is built.
 */
import { prismaTestClient } from '../helpers/db';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { months, saftWorld } from '../helpers/erp-saft-world';
import { FILER, POSITION, moved } from '../helpers/erp-saft-files';
import { withdrawErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { stockFlow } from '@/app-layer/usecases/erp/saft/stock-build';
import type { SaftStockSource } from '@/app-layer/usecases/erp/saft/stock-source';
import { saftFileName } from '@/lib/erp/saft/file-names';
import { stockTotals } from '@/lib/erp/saft/write-on-demand';
import { validateSaft } from '@/lib/erp/saft/validator';

let mockSource: SaftStockSource | null = null;
jest.mock('@/app-layer/usecases/erp/saft/stock-source', () => ({ saftStockRegistry: { get source() { return mockSource; } } }));

const prisma = prismaTestClient();
jest.setTimeout(300_000);
const s = saftWorld(prisma, 'erpsaftstk');
const ASKED = '2026-07-01..2026-07-15';

const movements = [moved('M-1', '10', 2_000_000, 20_000), moved('M-2', '30', -500_000, -5_000), moved('M-3', '10', 1_000_000, 10_000)].map((m) => ({ ...m, day: '2026-07-05' }));
const source = (over: Partial<SaftStockSource> = {}): SaftStockSource => ({
    id: 'SYNTHETIC', reconciled: async () => true, fingerprint: async () => 'one', totals: async () => stockTotals(movements), movementTypes: async () => ['30', '10'],
    products: async () => ({ rows: [{ code: 'P-9', service: false, name: 'Компютър', commodityCode: '84713000', unit: 'H87' }], next: null }),
    positions: async () => ({ rows: [POSITION], next: null }),
    // Two pages, so what is counted while scanning and what is written cross one.
    movements: async (_db, _scope, after) => (after === null ? { rows: movements.slice(0, 2), next: 'M-2' } : { rows: movements.slice(2), next: null }),
    ...over,
});
let bookId: string;
const draft = () => s.f.draft(bookId, 'SAF_T', ASKED);

beforeAll(async () => {
    await s.w.setUp();
    const book = await s.openBook('ST1', '999999995', months(2026, 1));
    bookId = book.bookId;
    await s.describeCompany(book);
    await s.f.approveRules(bookId, 'SAF_T', ASKED);
});
afterAll(async () => {
    await s.tearDown();
    await prisma.$disconnect();
});

const blockersOf = (p: { findings: ReadonlyArray<{ severity: string; code: string }> }) => p.findings.filter((x) => x.severity === 'BLOCKER').map((x) => x.code);

it('is refused without a source, and with one nobody reconciled', async () => {
    mockSource = null;
    expect(await reasonOf(draft())).toBe('ERP_SAFT_STOCK_SOURCE_MISSING');
    mockSource = source({ reconciled: async () => false });
    expect(await reasonOf(draft())).toBe('ERP_SAFT_STOCK_SOURCE_MISSING');
});

it('says where the source and its own movements part, and writes the difference as neither', async () => {
    mockSource = source({ totals: async () => ({ ...stockTotals(movements), receivedMicro: BigInt(1) }) });
    const packet = await draft();
    expect(packet.findings).toContainEqual(expect.objectContaining({ severity: 'BLOCKER', code: 'STOCK_RECEIVED_DIFFERS', values: { file: '3000000', books: '1' } }));
    await withdrawErpFilingPacket(await s.t.as('clerk'), packet.id, { expectedVersion: packet.version, code: 'PREPARED_IN_ERROR' });
});

it('becomes a valid file of every movement', async () => {
    mockSource = source();
    const packet = await draft();
    expect(blockersOf(packet)).toEqual([]);
    const v = validateSaft(await s.fileOf(packet.id), { datasetKind: 'ON_DEMAND', periodLabel: ASKED, taxpayerId: FILER, fileName: saftFileName(FILER, ASKED) });
    expect(v).toMatchObject({ status: 'VALID', counts: { stockEntries: 1, stockMovements: 3, stockMovementLines: 3 } });
});

it('counts the movements of every page the source gives', async () => {
    const flow = stockFlow(source(), { tenantId: 't', bookId, startsOn: '2026-07-01', endsOn: '2026-07-15' });
    const t = flow.empty();
    const scan = flow.scan.find((x) => x.name === 'SCAN_MOVEMENTS') as (typeof flow.scan)[number];
    const page = (cursor: string | null) => scan.run({ cursor, tally: t } as Parameters<typeof scan.run>[0]);
    expect([await page(null), await page('M-2')]).toEqual([{ next: 'M-2', work: 2 }, { next: null, work: 1 }]);
    expect(t).toMatchObject({ movements: 3, lines: 3, received: '3000000', issued: '-500000' });
});
