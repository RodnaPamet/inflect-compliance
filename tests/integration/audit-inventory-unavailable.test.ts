/**
 * Infleqt Audit 7H: a missing column makes a procedure unavailable with a reason, never a
 * zero. On the SAME data, the inventory page's readiness and the procedure itself say the same
 * code: the page never offers what the procedure then refuses, and the procedure never runs
 * over a column it lacks and reports nothing found. A column blank on every row counts as
 * missing (`filledColumns`), so each case is tried with the column absent and with it blank.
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
import { MakeAgeingRunSchema, MakeCutoffTestSchema, MakeInventoryRunSchema, StartInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { getInventoryReadiness } from '@/app-layer/usecases/audit-inventory';
import { startInventoryCount } from '@/app-layer/usecases/audit-inventory-counts';
import { makeInventoryRun } from '@/app-layer/usecases/audit-inventory-runs';
import { makeAgeingRun } from '@/app-layer/usecases/audit-inventory-ageing';
import { makeCutoffTest } from '@/app-layer/usecases/audit-inventory-cutoff';
import type { InventoryProcedure, NotEnough } from '@/lib/audit-datasets/column-uses';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const world = inventoryWorld(prisma);
const { A, at, ctxOf, dataset, stockList } = world;

beforeAll(world.make);
afterEach(async () => {
    resetMachine();
    await world.clearWork();
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

const DAY = '2025-12-31';
const audit = () => at[A]!.audit;

/** What the page says of a procedure over this list: why it cannot be done at all, and what it cannot be done by. */
async function pageSays(listId: string, procedure: InventoryProcedure): Promise<{ why: NotEnough | null; without: NotEnough[] }> {
    const { lists } = await getInventoryReadiness(ctxOf(), { auditId: audit() });
    const found = lists.find(({ id }) => id === listId)?.readiness.find((r) => r.procedure === procedure);
    if (!found) throw new Error(`the page lists no ${procedure} for ${listId}`);
    return { why: found.why, without: found.without };
}

const countBy = (datasetId: string, draw: object) =>
    startInventoryCount(ctxOf(), StartInventoryCountSchema.parse({ auditId: audit(), label: 'Year end', countedOn: DAY, countMoment: 'END_OF_DAY', commandKey: randomUUID(), draw: { datasetId, ...draw } }));
const valuation = (datasetId: string, choices: object = {}) =>
    makeInventoryRun(ctxOf(), MakeInventoryRunSchema.parse({ auditId: audit(), procedure: 'VALUATION', datasetId, groups: null, selling: null, purchases: null, smallest: { amount: '1', percent: '0' }, commandKey: randomUUID(), ...choices }));
const ageing = (datasetId: string, source: object = { from: 'LIST' }) =>
    makeAgeingRun(ctxOf(), MakeAgeingRunSchema.parse({ auditId: audit(), procedure: 'AGEING', datasetId, groups: null, slowDays: 180, obsoleteDays: 365, yearsLimit: '2', commandKey: randomUUID(), source }));
const cutoff = (datasetId: string) => makeCutoffTest(ctxOf(), MakeCutoffTestSchema.parse({ auditId: audit(), datasetId, periodEndOn: DAY, commandKey: randomUUID() }));

/** Each column left out of the file, and present but blank from top to bottom. */
const SHAPES = [
    ['absent', undefined],
    ['blank on every row', null],
] as const;

describe.each(SHAPES)('a column %s', (_shape, missing) => {
    it('a count by value: the list has no value, so the page offers no draw by value and the draw is refused', async () => {
        const list = await stockList([{ itemCode: 'K', quantity: '4', amount: missing, unit: 'pcs' }, { itemCode: 'L', quantity: '2', amount: missing, unit: 'pcs' }], { day: DAY });
        const says = await pageSays(list, 'COUNT');
        expect(says.without).toContain('STOCK_VALUE_MISSING');
        expect(await refusal(countBy(list, { method: 'VALUE', tolerable: '100', certainty: 95 }))).toEqual([409, 'STOCK_VALUE_MISSING']);
    });

    it('a count by place: the list has no place, so the page offers none and a draw naming one is refused', async () => {
        const list = await stockList([{ itemCode: 'K', quantity: '4', amount: '40', unit: 'pcs', warehouse: missing }], { day: DAY });
        expect((await pageSays(list, 'COUNT')).without).toContain('NO_PLACE_COLUMN');
        expect(await refusal(countBy(list, { method: 'RANDOM', asked: 1, sizeReason: 'All of it', places: ['Main'] }))).toEqual([400, 'NO_PLACE_COLUMN']);
    });

    it('a valuation: the list has no value, so there is nothing to carry at, whatever prices there are', async () => {
        const list = await stockList([{ itemCode: 'K', quantity: '4', amount: missing, unit: 'pcs' }], { day: DAY });
        const prices = await dataset('PRICE_LIST', [{ itemCode: 'K', unitPrice: '12', unit: 'pcs' }], { vatIncluded: true, label: 'Prices' });
        expect((await pageSays(list, 'VALUATION')).why).toBe('STOCK_VALUE_MISSING');
        const selling = { from: 'PRICE_LIST', datasetId: prices, sellingCost: '0', completionCost: '0', vatRate: '20', discount: '0', later: { days: 90, used: true } };
        expect(await refusal(valuation(list, { selling }))).toEqual([409, 'STOCK_VALUE_MISSING']);
    });

    it('a valuation: a value but no price of one piece, and no file to compare with', async () => {
        const list = await stockList([{ itemCode: 'K', quantity: '4', amount: '40', unitCost: missing, unit: 'pcs' }], { day: DAY });
        expect((await pageSays(list, 'VALUATION')).why).toBe('NO_PRICE_TO_COMPARE');
        expect(await refusal(valuation(list))).toEqual([409, 'NO_PRICE_TO_COMPARE']);
    });

    it('slow-moving stock: the list has no date of the last movement, and there are no movements', async () => {
        const list = await dataset('STOCK_LIST', [{ itemCode: 'K', quantity: '4', amount: '40', lastMovementOn: missing }], { label: 'Stock', day: DAY });
        expect((await pageSays(list, 'SLOW_MOVING')).why).toBe('NO_MOVEMENT_DATES');
        expect(await refusal(ageing(list))).toEqual([409, 'NO_MOVEMENT_DATES']);
    });

    it('a cut-off test: the movements have no document numbers to group into documents', async () => {
        const list = await stockList([{ itemCode: 'K', quantity: '4', amount: '40' }], { day: DAY });
        const moves = await dataset('STOCK_MOVEMENTS', [{ itemCode: 'K', onDate: '2025-12-30', flow: 'OUT', quantity: '-1', amount: '-10', docNo: missing }], { label: 'Moves', from: '2025-11-01', day: '2026-01-31' });
        expect((await pageSays(list, 'CUT_OFF')).why).toBe('DOCUMENT_NUMBER_MISSING');
        expect(await refusal(cutoff(moves))).toEqual([409, 'DOCUMENT_NUMBER_MISSING']);
    });
});

it('slow-moving stock: movements that stop before the list’s day do not reach it, on the page and in the procedure', async () => {
    const list = await stockList([{ itemCode: 'K', quantity: '4', amount: '40' }], { day: DAY });
    const moves = await dataset('STOCK_MOVEMENTS', [{ itemCode: 'K', onDate: '2025-06-01', flow: 'OUT', quantity: '-1' }], { label: 'Moves', from: '2025-01-01', day: '2025-11-30' });
    expect((await pageSays(list, 'SLOW_MOVING')).why).toBe('PERIOD_NOT_COVERED');
    expect(await refusal(ageing(list, { from: 'MOVEMENTS', datasetIds: [moves], basis: 'LAST_ISSUE', leftOut: [] }))).toEqual([409, 'PERIOD_NOT_COVERED']);
});

it('with every column there, the same list is offered everything and none of it is refused', async () => {
    const list = await dataset('STOCK_LIST', [{ itemCode: 'K', quantity: '4', amount: '40', unitCost: '10', unit: 'pcs', warehouse: 'Main', lastMovementOn: '2025-03-01' }], { label: 'Stock', day: DAY });
    const moves = await dataset('STOCK_MOVEMENTS', [{ itemCode: 'K', onDate: '2025-12-30', flow: 'OUT', quantity: '-1', amount: '-10', docNo: 'S-1' }], { label: 'Moves', from: '2025-11-01', day: '2026-01-31' });
    const { lists } = await getInventoryReadiness(ctxOf(), { auditId: audit() });
    expect(lists.find(({ id }) => id === list)!.readiness).toEqual([
        { procedure: 'COUNT', why: null, without: [] },
        { procedure: 'VALUATION', why: null, without: ['NO_PRICE_TO_COMPARE'] },
        { procedure: 'SLOW_MOVING', why: null, without: [] },
        { procedure: 'CUT_OFF', why: null, without: [] },
    ]);
    await expect(countBy(list, { method: 'VALUE', tolerable: '100', certainty: 95, places: ['Main'] })).resolves.toMatchObject({ progress: { all: 1 } });
    await expect(valuation(list)).resolves.toMatchObject({ procedure: 'VALUATION' });
    await expect(ageing(list)).resolves.toMatchObject({ procedure: 'AGEING' });
    await expect(cutoff(moves)).resolves.toMatchObject({ audit: { id: audit() } });
});
