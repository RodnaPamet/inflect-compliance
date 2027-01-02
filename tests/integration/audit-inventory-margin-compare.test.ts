/**
 * A margin beside an earlier year's (Infleqt Audit 8d), over real datasets of two audits of one
 * workspace: worked by hand, in levs the earlier year and in euros the later, with what is
 * marked, what is in one year only, and what is refused.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
jest.mock('@/lib/audit-inventory/runs', () => ({ ...jest.requireActual('@/lib/audit-inventory/runs'), CALCULATIONS_AN_HOUR: 100_000 }));

import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { inventoryWorld, refusal } from '../helpers/inventory-world';
import { makeMarginRun, setMarginRunAside, type MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import { compareMarginRuns, listMarginComparisons } from '@/app-layer/usecases/audit-inventory-margin-compare';
import { CompareMarginQuerySchema, MakeMarginRunSchema, SetInventoryRunAsideSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { convertAmount, isMoved } from '@/lib/audit-inventory/margin-compare';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const world = inventoryWorld(prisma);
const { A, at, ctxOf, dataset, people } = world;

beforeAll(world.make);
afterEach(async () => {
    resetMachine();
    await world.clearWork();
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

type Line = Partial<Record<'itemCode' | 'onDate' | 'quantity' | 'amount' | 'costAmount' | 'productGroup', string | null>>;

/** An earlier audit of the same workspace, with a client's file to import into it. */
async function earlierAudit() {
    const tenantId = A;
    const audit = await prisma.audit.create({ data: { tenantId, title: 'FY2024', status: 'IN_PROGRESS' } });
    const request = await prisma.auditEvidenceRequest.create({ data: { tenantId, auditId: audit.id, number: 100 + Math.floor(Math.random() * 100_000), title: 'Sales', status: 'OPEN', openedAt: new Date(), openedByUserId: people.ann, createdByUserId: people.ann } });
    const file = await prisma.fileRecord.create({ data: { tenantId, pathKey: `tenants/${tenantId}/${randomUUID()}`, originalName: 'sales.csv', mimeType: 'text/csv', sizeBytes: 10, sha256: 'b'.repeat(64), status: 'STORED', uploadedByUserId: people.ann } });
    const item = await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId, requestId: request.id, kind: 'FILE', fileRecordId: file.id, title: 'sales.csv', addedByUserId: people.ann } });
    return { audit: audit.id, request: request.id, item: item.id };
}

/** A margin of the audit `where` names, over these lines. */
async function marginOf(where: { audit: string; request: string; item: string }, lines: readonly Line[], options: { day: string; from: string; currency: string }): Promise<MarginRunView> {
    const current = at[A]!;
    at[A] = where;
    try {
        const datasetId = await dataset('SALES_LINES', lines, { label: 'Sales', ...options, vatIncluded: false });
        return await makeMarginRun(ctxOf(), MakeMarginRunSchema.parse({ auditId: where.audit, procedure: 'MARGIN', datasetId, period: 'MONTH', groups: null, vatRate: null, purchases: null, thinPercent: '5', sharpPoints: '10', commandKey: randomUUID() }));
    } finally {
        at[A] = current;
    }
}

/**
 * Worked by hand. The earlier year is in levs, at 1.95583 to the euro: A sold for 195.583
 * (100 €) what cost 117.3498 (60 €), 40%; B for 391.166 (200 €) what cost 293.3745 (150 €),
 * 25%; X, in the earlier year only, for 19.5583 (10 €) what cost 9.77915 (5 €). The later
 * year is in euros: A 100 for 75, 25%, down 15 points and marked; B 300 for 222, 26%, up 1
 * and not; N, in the later year only, 50 for 40. E (G3) made 40% and then 30%: exactly ten
 * points, and marked.
 */
const EARLIER: readonly Line[] = [
    { itemCode: 'A', onDate: '2024-03-10', quantity: '10', amount: '195.583', costAmount: '117.3498', productGroup: 'G1' },
    { itemCode: 'B', onDate: '2024-03-11', quantity: '10', amount: '391.166', costAmount: '293.3745', productGroup: 'G2' },
    { itemCode: 'X', onDate: '2024-03-12', quantity: '1', amount: '19.5583', costAmount: '9.77915', productGroup: 'G1' },
    { itemCode: 'E', onDate: '2024-03-13', quantity: '1', amount: '195.583', costAmount: '117.3498', productGroup: 'G3' },
];
const LATER: readonly Line[] = [
    { itemCode: 'A', onDate: '2025-03-10', quantity: '10', amount: '100', costAmount: '75', productGroup: 'G1' },
    { itemCode: 'B', onDate: '2025-03-11', quantity: '10', amount: '300', costAmount: '222', productGroup: 'G2' },
    { itemCode: 'N', onDate: '2025-03-12', quantity: '5', amount: '50', costAmount: '40', productGroup: 'G2' },
    { itemCode: 'E', onDate: '2025-03-13', quantity: '1', amount: '100', costAmount: '70', productGroup: 'G3' },
];
const LATER_FILE = { day: '2025-12-31', from: '2025-01-01', currency: 'EUR' };
const EARLIER_FILE = { day: '2024-12-31', from: '2024-01-01', currency: 'BGN' };

const compare = (laterId: string, earlierId: string, which?: string) => compareMarginRuns(ctxOf(), laterId, CompareMarginQuerySchema.parse({ with: earlierId, ...(which ? { which } : {}) }));

describe('a margin beside an earlier year', () => {
    it('compares each product and group, in the later year’s currency, and marks a rate that moved ten points', async () => {
        const earlier = await marginOf(await earlierAudit(), EARLIER, EARLIER_FILE);
        const later = await marginOf(at[A]!, LATER, LATER_FILE);

        const { choices } = await listMarginComparisons(ctxOf(), later.id);
        expect(choices.map(({ id, day, currency, why }) => [id, day, currency, why])).toEqual([[earlier.id, '2024-12-31', 'BGN', null]]);

        const view = await compare(later.id, earlier.id);
        expect(view.converted).toEqual({ from: 'BGN', to: 'EUR', up: '1', down: '1.95583' });
        expect(view.sharpPoints).toBe('10');
        expect(view.whole).toMatchObject({ later: { revenue: '550', cost: '407', margin: '143' }, earlier: { revenue: '410', cost: '275', margin: '135' }, movePoints: '-6.9', moved: false, absent: null });
        expect(view.counts).toEqual({ all: 5, moved: 2, laterOnly: 1, earlierOnly: 1 });
        expect(view.products.map(({ key, position, later: l, earlier: e, movePoints, moved, absent }) => [key, position, l?.revenue ?? null, e?.revenue ?? null, e?.margin ?? null, movePoints, moved, absent])).toEqual([
            ['B', 1, '300', '200', '50', '1.0', false, null],
            ['A', 2, '100', '100', '40', '-15.0', true, null],
            ['E', 3, '100', '100', '40', '-10.0', true, null],
            ['N', 4, '50', null, null, null, false, { from: 'EARLIER', because: 'NOT_SOLD' }],
            ['X', 5, null, '10', '5', null, false, { from: 'LATER', because: 'NOT_SOLD' }],
        ]);
        expect(view.groups.map(({ key, later: l, earlier: e, movePoints, moved }) => [key, l?.revenue, e?.revenue, movePoints, moved])).toEqual([
            ['G2', '350', '200', '0.1', false],
            ['G1', '100', '110', '-15.9', true],
            ['G3', '100', '100', '-10.0', true],
        ]);
        expect(view.nextAfter).toBeNull();

        // The statement marks what the rule marks, the ten points exactly included.
        expect((await compare(later.id, earlier.id, 'MOVED')).products.map(({ key }) => key)).toEqual(view.products.filter(({ moved }) => moved).map(({ key }) => key));
        expect((await compare(later.id, earlier.id, 'MOVED')).products.map(({ key }) => key)).toEqual(['A', 'E']);
        expect((await compare(later.id, earlier.id, 'LATER_ONLY')).products.map(({ key }) => key)).toEqual(['N']);
        expect((await compare(later.id, earlier.id, 'EARLIER_ONLY')).products.map(({ key }) => key)).toEqual(['X']);
    });

    it('says a product missing from a run that lists only its largest, or was made over chosen groups, may have sold', async () => {
        const earlier = await marginOf(await earlierAudit(), EARLIER, EARLIER_FILE);
        const datasetId = await dataset('SALES_LINES', LATER, { label: 'Sales', ...LATER_FILE, vatIncluded: false });
        const chosen = await makeMarginRun(ctxOf(), MakeMarginRunSchema.parse({ auditId: at[A]!.audit, procedure: 'MARGIN', datasetId, period: 'YEAR', groups: ['G2'], vatRate: null, purchases: null, thinPercent: '5', sharpPoints: '10', commandKey: randomUUID() }));
        const view = await compare(chosen.id, earlier.id, 'EARLIER_ONLY');
        expect(view.products.map(({ key, absent }) => [key, absent])).toEqual([
            ['A', { from: 'LATER', because: 'NOT_CHOSEN' }],
            ['E', { from: 'LATER', because: 'NOT_CHOSEN' }],
            ['X', { from: 'LATER', because: 'NOT_CHOSEN' }],
        ]);
    });

    it('is refused with a margin of the same audit, a later one, one set aside, and one in a currency not compared', async () => {
        const earlierAt = await earlierAudit();
        const earlier = await marginOf(earlierAt, EARLIER, EARLIER_FILE);
        const later = await marginOf(at[A]!, LATER, LATER_FILE);
        // Another margin of the same audit, over the same sales by year.
        const again = await makeMarginRun(ctxOf(), MakeMarginRunSchema.parse({ auditId: at[A]!.audit, procedure: 'MARGIN', datasetId: later.list.datasetId, period: 'YEAR', groups: null, vatRate: null, purchases: null, thinPercent: '5', sharpPoints: '10', commandKey: randomUUID() }));
        expect(await refusal(compare(later.id, again.id))).toEqual([400, 'COMPARE_SAME_AUDIT']);
        expect(await refusal(compare(earlier.id, later.id))).toEqual([400, 'COMPARE_NOT_EARLIER']);
        const dollars = await marginOf(await earlierAudit(), EARLIER, { ...EARLIER_FILE, currency: 'USD' });
        expect(await refusal(compare(later.id, dollars.id))).toEqual([409, 'CURRENCIES_DIFFER']);
        expect((await listMarginComparisons(ctxOf(), later.id)).choices.map(({ id, why }) => [id, why])).toEqual([
            [dollars.id, 'CURRENCIES_DIFFER'],
            [earlier.id, null],
        ]);
        await setMarginRunAside(ctxOf(), earlier.id, SetInventoryRunAsideSchema.parse({ setAside: { code: 'WRONG_DATA', note: null } }));
        expect(await refusal(compare(later.id, earlier.id))).toEqual([409, 'COMPARE_SET_ASIDE']);
        expect((await listMarginComparisons(ctxOf(), later.id)).choices.map(({ id }) => id)).toEqual([dollars.id]);
    });
});

describe('what is compared', () => {
    it('turns levs into euros half away from zero, and a rate moves by the same rule as between two periods', () => {
        expect(convertAmount('195.583', { up: '1', down: '1.95583' })).toBe('100');
        expect(convertAmount('0.000001', { up: '1', down: '1.95583' })).toBe('0.000001');
        expect(convertAmount('-0.000001', { up: '1', down: '1.95583' })).toBe('-0.000001');
        const figure = (revenue: string, margin: string | null) => ({ lines: 1, revenueLines: 1, costedLines: 1, purchaseCostedLines: 0, quantity: '1', revenue, cost: '0', margin });
        // 40% to 30% is exactly ten points: marked.
        expect(isMoved(figure('100', '40'), figure('100', '30'), '10')).toEqual({ moved: true, movePoints: '-10.0' });
        expect(isMoved(figure('100', '40'), figure('100', '30.1'), '10')).toEqual({ moved: false, movePoints: '-9.9' });
        expect(isMoved(figure('100', null), figure('100', '30'), '10')).toEqual({ moved: false, movePoints: null });
        expect(isMoved(figure('0', '0'), figure('100', '30'), '10')).toEqual({ moved: false, movePoints: null });
    });
});
