/**
 * A count on another day (Infleqt Audit 7e), against a real database: the design's worked
 * examples of section 8.1 through imported files and a real test count, what is refused
 * before anything is compared, what a later number does to a run, a decision, the Excel
 * file, and who may not.
 */
import { randomUUID } from 'crypto';
import JSZip from 'jszip';
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
jest.mock('@/lib/audit-inventory/runs', () => ({ ...jest.requireActual('@/lib/audit-inventory/runs'), CALCULATIONS_AN_HOUR: 100_000 }));

import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { inventoryWorld, refusal } from '../helpers/inventory-world';
import { DecideComparisonResultSchema, MakeComparisonRunSchema, RecordInventoryEntrySchema, StartInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { startInventoryCount, type CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { recordInventoryEntry } from '@/app-layer/usecases/audit-inventory-counting';
import { getComparisonRun, listComparisonResults, listComparisonRuns, makeComparisonRun, type ComparisonRunView } from '@/app-layer/usecases/audit-inventory-comparison';
import { decideComparisonResult } from '@/app-layer/usecases/audit-inventory-run-judgement';
import { exportComparisonRun } from '@/app-layer/usecases/audit-inventory-comparison-export';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const world = inventoryWorld(prisma);
const { A, COMPLIANCE, at, ctxOf, dataset, stockList } = world;

beforeAll(world.make);
afterEach(async () => {
    resetMachine();
    await world.clearWork();
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

const LIST_DAY = '2025-12-31';

/** Every line of a one-line list drawn: the count is of that one item. */
async function countOf(listId: string, countedOn: string, countMoment: 'START_OF_DAY' | 'END_OF_DAY' = 'END_OF_DAY', tenantId = A): Promise<CountView> {
    return startInventoryCount(ctxOf(tenantId), StartInventoryCountSchema.parse({ auditId: at[tenantId]!.audit, label: 'Count', countedOn, countMoment, commandKey: randomUUID(), draw: { method: 'RANDOM', datasetId: listId, asked: 1, sizeReason: 'All of them' } }));
}
const enter = (view: CountView, typed: string, countedOn: string, more: object = {}) =>
    recordInventoryEntry(ctxOf(), view.id, RecordInventoryEntrySchema.parse({ lineId: view.lines[0]!.id, kind: 'COUNTED', round: 1, knownParts: 0, typed, countedOn, commandKey: randomUUID(), ...more }));
const compare = (view: CountView, datasetId: string, movements: string[], more: object = {}, tenantId = A): Promise<ComparisonRunView> =>
    makeComparisonRun(ctxOf(tenantId), MakeComparisonRunSchema.parse({ auditId: at[tenantId]!.audit, procedure: 'COUNT_COMPARISON', countId: view.id, datasetId, movements, leftOut: [], commandKey: randomUUID(), ...more }));
const moves = (lines: Array<{ itemCode: string; onDate: string; flow: string; quantity: string; movementType?: string | null }>, from: string, day: string) =>
    dataset('STOCK_MOVEMENTS', lines.map(({ movementType = null, ...line }) => ({ ...line, movementType })), { label: 'Moves', from, day });
const rowOf = async (run: ComparisonRunView) => {
    for (const outcome of ['SHORTAGE', 'SURPLUS', 'EQUAL', 'NOT_COMPARED'] as const) {
        const { rows } = await listComparisonResults(ctxOf(), run.id, { outcome });
        if (rows.length > 0) return rows[0]!;
    }
    throw new Error('no row');
};

describe('the worked examples', () => {
    const january = () => moves([
        { itemCode: 'A', onDate: '2026-01-03', flow: 'IN', quantity: '40' },
        { itemCode: 'A', onDate: '2026-01-05', flow: 'OUT', quantity: '-25' },
        { itemCode: 'A', onDate: '2026-01-08', flow: 'OUT', quantity: '-10' },
    ], '2026-01-01', '2026-01-31');

    it('counted 125 on 8 January at the end of the day: 120 at the list’s day, no difference', async () => {
        const list = await stockList([{ itemCode: 'A', quantity: '120', unitCost: '2', unit: 'pcs' }], { day: LIST_DAY });
        const view = await countOf(list, '2026-01-08');
        await enter(view, '125', '2026-01-08');
        const run = await compare(view, list, [await january()]);
        expect(run.figures.outcomes.EQUAL.lines).toBe(1);
        expect(await rowOf(run)).toMatchObject({ outcome: 'EQUAL', atListDay: '120', moved: '-5', edgeOn: '2026-01-08', comparedBy: 'ITEM', difference: '0' });
        expect(run.parameters.listIsCountsOwn).toBe(true);
        expect(run.projection).toMatchObject({ why: null, after: { total: '0' } });
    });

    it('counted 140 on 8 January: 135 at the list’s day, 15 too many, 30 in money, and the projection says so (7H)', async () => {
        // Worked by hand: 140 − (40 − 25 − 10) = 135 against 120 in the list, +15 pieces at 2 = +30. The
        // whole list is the one line drawn, so what the sample says of the whole is that same +30.
        const list = await stockList([{ itemCode: 'A', quantity: '120', unitCost: '2', unit: 'pcs' }], { day: LIST_DAY });
        const view = await countOf(list, '2026-01-08');
        await enter(view, '140', '2026-01-08');
        const run = await compare(view, list, [await january()]);
        expect(run.figures.outcomes.SURPLUS).toEqual({ lines: 1, value: '30', withoutValue: 0 });
        expect(await rowOf(run)).toMatchObject({ outcome: 'SURPLUS', atListDay: '135', moved: '-5', difference: '15', differenceValue: '30' });
        expect(run.projection).toMatchObject({ why: null, before: { total: '30', tooLow: '30', tooHigh: '0', errors: 1 } });
        // Every movement of the file was typed by nobody, so a write-off could not be told from a sale.
        expect(run.warnings).toContain('ADJUSTMENTS_NOT_TOLD_APART');
    });

    it('does not warn about adjustments when the file says what its movements were (7H)', async () => {
        const list = await stockList([{ itemCode: 'A', quantity: '120', unitCost: '2', unit: 'pcs' }], { day: LIST_DAY });
        const view = await countOf(list, '2026-01-08');
        await enter(view, '125', '2026-01-08');
        const typed = await moves([
            { itemCode: 'A', onDate: '2026-01-03', flow: 'IN', quantity: '40', movementType: 'PURCHASE' },
            { itemCode: 'A', onDate: '2026-01-05', flow: 'OUT', quantity: '-25' },
        ], '2026-01-01', '2026-01-31');
        const run = await compare(view, list, [typed]);
        expect(run.warnings).not.toContain('ADJUSTMENTS_NOT_TOLD_APART');
    });

    it('at the start of the day: 110, ten short, twenty in money', async () => {
        const list = await stockList([{ itemCode: 'A', quantity: '120', unitCost: '2', unit: 'pcs' }], { day: LIST_DAY });
        const view = await countOf(list, '2026-01-08', 'START_OF_DAY');
        await enter(view, '125', '2026-01-08');
        const row = await rowOf(await compare(view, list, [await january()]));
        expect(row).toMatchObject({ outcome: 'SHORTAGE', atListDay: '110', difference: '-10', differenceValue: '-20', edgeOn: '2026-01-07' });
    });

    it('the client’s own correction after the count: no difference when it is left out, a false shortage when it is not', async () => {
        const list = await stockList([{ itemCode: 'B', quantity: '95', unitCost: '1', unit: 'pcs' }], { day: LIST_DAY });
        const view = await countOf(list, '2025-12-15');
        await enter(view, '95', '2025-12-15');
        const december = await moves([{ itemCode: 'B', onDate: '2025-12-16', flow: 'OUT', quantity: '-5', movementType: 'COUNT CORRECTION' }], '2025-12-01', LIST_DAY);
        const left = await compare(view, list, [december], { leftOut: ['COUNT CORRECTION'] });
        expect(await rowOf(left)).toMatchObject({ outcome: 'EQUAL', atListDay: '95' });
        expect(left.figures.leftOut).toMatchObject({ lines: 1, quantity: '5' });
        const taken = await compare(view, list, [december]);
        expect(await rowOf(taken)).toMatchObject({ outcome: 'SHORTAGE', atListDay: '90', difference: '-5' });
    });

    it('a file that opens with the stock as receipts is refused, never read as 120 short', async () => {
        const list = await stockList([{ itemCode: 'A', quantity: '120', unitCost: '1', unit: 'pcs' }], { day: LIST_DAY });
        const view = await countOf(list, '2026-01-06');
        await enter(view, '125', '2026-01-06');
        const opening = await moves([{ itemCode: 'A', onDate: '2026-01-01', flow: 'IN', quantity: '120' }, { itemCode: 'A', onDate: '2026-01-05', flow: 'IN', quantity: '5' }], '2026-01-01', '2026-01-31');
        expect(await refusal(compare(view, list, [opening]))).toEqual([409, 'OPENING_READ_AS_RECEIPTS']);
        expect(await prisma.auditInventoryRun.count({ where: { tenantId: A } })).toBe(0);
    });
});

describe('what is refused before anything is compared', () => {
    it('a count on another day with no movements, and movements that do not reach the count', async () => {
        const list = await stockList([{ itemCode: 'A', quantity: '10', unitCost: '1' }], { day: LIST_DAY });
        const view = await countOf(list, '2026-01-08');
        await enter(view, '10', '2026-01-08');
        expect(await refusal(compare(view, list, []))).toEqual([409, 'MOVEMENTS_NEEDED']);
        const short = await moves([{ itemCode: 'A', onDate: '2026-01-02', flow: 'IN', quantity: '1' }], '2026-01-01', '2026-01-05');
        expect(await refusal(compare(view, list, [short]))).toEqual([409, 'PERIOD_NOT_COVERED']);
    });

    it('in Inflect Compliance', async () => {
        const list = await stockList([{ itemCode: 'A', quantity: '10', unitCost: '1' }], { day: LIST_DAY });
        const view = await countOf(list, LIST_DAY);
        await expect(makeComparisonRun(ctxOf(COMPLIANCE), MakeComparisonRunSchema.parse({ auditId: at[COMPLIANCE]!.audit, procedure: 'COUNT_COMPARISON', countId: view.id, datasetId: list, movements: [], leftOut: [], commandKey: randomUUID() }))).rejects.toMatchObject({ status: 403 });
        await expect(listComparisonRuns(ctxOf(COMPLIANCE), at[COMPLIANCE]!.audit)).rejects.toMatchObject({ status: 403 });
    });
});

describe('a run', () => {
    async function made() {
        const list = await stockList([{ itemCode: 'A', quantity: '120', unitCost: '2', unit: 'pcs' }], { day: LIST_DAY });
        const view = await countOf(list, '2026-01-08', 'START_OF_DAY');
        await enter(view, '125', '2026-01-08');
        const file = await moves([{ itemCode: 'A', onDate: '2026-01-03', flow: 'IN', quantity: '40' }, { itemCode: 'A', onDate: '2026-01-05', flow: 'OUT', quantity: '-25' }], '2026-01-01', '2026-01-31');
        return { view, list, file, run: await compare(view, list, [file]) };
    }

    it('says it was made before the last change once another number is recorded, and is the same request again', async () => {
        const { view, list, file, run } = await made();
        expect(run.madeBeforeLastChange).toBe(false);
        const key = randomUUID();
        const body = { auditId: at[A]!.audit, procedure: 'COUNT_COMPARISON', countId: view.id, datasetId: list, movements: [file], leftOut: [], commandKey: key };
        const first = await makeComparisonRun(ctxOf(), MakeComparisonRunSchema.parse(body));
        expect((await makeComparisonRun(ctxOf(), MakeComparisonRunSchema.parse(body))).id).toBe(first.id);
        await recordInventoryEntry(ctxOf(), view.id, RecordInventoryEntrySchema.parse({ lineId: view.lines[0]!.id, kind: 'COUNTED', round: 1, knownParts: 1, typed: '1', countedOn: '2026-01-08', commandKey: randomUUID() }));
        expect((await getComparisonRun(ctxOf(), run.id)).madeBeforeLastChange).toBe(true);
    });

    it('takes a decision about a shortage in quantity, and the projection follows it', async () => {
        const { run } = await made();
        const row = await rowOf(run);
        expect(row).toMatchObject({ outcome: 'SHORTAGE', about: '-10' });
        const decided = await decideComparisonResult(ctxOf(), run.id, DecideComparisonResultSchema.parse({ outcome: 'SHORTAGE', rank: 1, after: 0, code: 'GOODS_IN_TRANSIT', explained: '10', note: 'On the lorry', commandKey: randomUUID() }));
        expect(decided.row).toMatchObject({ left: '0' });
        expect(decided.run.projection).toMatchObject({ why: null, before: { total: '-20' }, after: { total: '0' } });
    });

    it('opens as an Excel file with a sheet for its lines', async () => {
        const { run } = await made();
        const { bytes, fileName } = await exportComparisonRun(ctxOf(), run.id, 'en');
        expect(fileName).toBe(`count-comparison-${run.number}.xlsx`);
        const zip = await JSZip.loadAsync(bytes);
        expect(Object.keys(zip.files).filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))).toHaveLength(4);
    });
});
