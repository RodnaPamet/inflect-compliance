/**
 * Infleqt Audit 7H: the inventory pages hold at a million items. Not part of the suite: it
 * takes minutes and measures time, not behaviour. Run it by hand, against the test database:
 *
 *     JEST_INVENTORY_VOLUME=1 npm run test:inventory-volume
 *     JEST_INVENTORY_VOLUME=1 INVENTORY_VOLUME_ITEMS=100000 npm run test:inventory-volume
 *
 * It imports a stock list of `INVENTORY_VOLUME_ITEMS` items (a million by default) and two
 * movements for each, through the real loader and summaries, then times every read an
 * inventory page makes and every calculation an auditor starts, each through its usecase as
 * a member of the audit firm under row security. It prints one line for each, and fails when
 * a page takes longer than `PAGE_BUDGET_MS` or a calculation is refused: a calculation has
 * its own statement timeout (`CALCULATION_TIMEOUT_MS`), past which it is refused by name.
 * The figures it printed last are in
 * `docs/implementation-notes/2027-01-01-audit-inventory-hardening.md`.
 */
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
jest.mock('@/lib/audit-inventory/runs', () => ({ ...jest.requireActual('@/lib/audit-inventory/runs'), CALCULATIONS_AN_HOUR: 100_000 }));

import { prismaTestClient } from '../helpers/db';
import { inventoryWorld } from '../helpers/inventory-world';
import {
    InventoryItemsQuerySchema, MakeAgeingRunSchema, MakeComparisonRunSchema, MakeCutoffTestSchema, MakeInventoryRunSchema,
    RaiseInventoryFollowUpSchema, RecordInventoryEntrySchema, StartInventoryCountSchema,
} from '@/app-layer/schemas/audit-inventory.schemas';
import { getInventoryFacets, getInventoryItem, getInventoryReadiness, listInventoryItems } from '@/app-layer/usecases/audit-inventory';
import { startInventoryCount } from '@/app-layer/usecases/audit-inventory-counts';
import { recordInventoryEntry } from '@/app-layer/usecases/audit-inventory-counting';
import { getInventoryCountResults } from '@/app-layer/usecases/audit-inventory-count-results';
import { listInventoryResults, makeInventoryRun } from '@/app-layer/usecases/audit-inventory-runs';
import { listAgeingResults, makeAgeingRun } from '@/app-layer/usecases/audit-inventory-ageing';
import { listComparisonResults, makeComparisonRun } from '@/app-layer/usecases/audit-inventory-comparison';
import { findCutoffDocument, listCutoffDocuments, makeCutoffTest } from '@/app-layer/usecases/audit-inventory-cutoff';
import { listInventoryFollowUps, raiseInventoryFollowUp } from '@/app-layer/usecases/audit-inventory-follow-ups';

const ITEMS = Number(process.env.INVENTORY_VOLUME_ITEMS ?? 1_000_000);
/** What a person waits for when a page or a part of one opens. */
const PAGE_BUDGET_MS = 2_000;
const COUNTED = 200;

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(3 * 60 * 60 * 1000);
const world = inventoryWorld(prisma);
const { A, at, ctxOf, dataset, stockList } = world;
const audit = () => at[A]!.audit;

const measured: Array<{ read: string; ms: number; kind: 'page' | 'calculation' | 'load' }> = [];
async function timed<T>(read: string, kind: 'page' | 'calculation' | 'load', work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    const answer = await work();
    const ms = Math.round(performance.now() - started);
    measured.push({ read, ms, kind });
    process.stdout.write(`[inventory-volume] ${kind.padEnd(11)} ${String(ms).padStart(8)} ms  ${read}\n`);
    return answer;
}

const PLACES = ['Main', 'North', 'South', 'East', 'West'];
const code = (i: number) => `I${String(i).padStart(7, '0')}`;
const quantityOf = (i: number) => (i % 1_000 === 0 ? 0 : 1 + (i % 50));
/** In quarters, so every product below is exact; written as canonical lines write a number, without trailing zeros. */
const costOf = (i: number) => 2 + (i % 97) / 4;
const text = (value: number) => String(value);
const day = (from: string, plus: number) => new Date(Date.parse(`${from}T00:00:00Z`) + plus * 86_400_000).toISOString().slice(0, 10);

beforeAll(world.make);
afterAll(async () => {
    process.stdout.write(`[inventory-volume] ${ITEMS} items, ${2 * ITEMS} movements\n`);
    for (const { read, ms, kind } of measured) process.stdout.write(`| ${read} | ${kind} | ${ms} ms |\n`);
    await world.clear();
    await prisma.$disconnect();
});

it(`holds at ${ITEMS} items`, async () => {
    // A list at 31.12.2025: every thousandth item has nothing on hand, in five places and twenty groups.
    const list = await timed('load and add up the stock list', 'load', () =>
        stockList(
            Array.from({ length: ITEMS }, (_, i) => ({
                itemCode: code(i), itemName: `Item ${i}`, productGroup: `G${i % 20}`, unit: 'pcs', warehouse: PLACES[i % 5]!,
                quantity: text(quantityOf(i)), unitCost: text(costOf(i)), amount: text(quantityOf(i) * costOf(i)),
            })),
            { day: '2025-12-31' },
        ),
    );
    // Two movements of each item from 1 January 2025 to 31 January 2026: a purchase in the first half of the year,
    // a sale on any day, three lines to a document, so about five thousand lines fall on each day.
    const moves = await timed('load and add up the movements', 'load', () =>
        dataset(
            'STOCK_MOVEMENTS',
            Array.from({ length: ITEMS }, (_, i) => [
                { itemCode: code(i), onDate: day('2025-01-01', i % 180), flow: 'IN', quantity: text(quantityOf(i) + 5), amount: text((quantityOf(i) + 5) * costOf(i)), warehouse: PLACES[i % 5]!, unit: 'pcs', docNo: `R-${Math.floor(i / 3)}`, movementType: 'PURCHASE' },
                { itemCode: code(i), onDate: day('2025-01-01', (i * 7) % 396), flow: 'OUT', quantity: '-5', amount: text(-5 * costOf(i)), warehouse: PLACES[i % 5]!, unit: 'pcs', docNo: `S-${Math.floor(i / 3)}`, movementType: 'SALE' },
            ]).flat(),
            // About two million item-months, so it is added up without its months (PARTIAL) above half a million items.
            { label: 'Moves', from: '2025-01-01', day: '2026-01-31', summary: ITEMS * 2 > 1_500_000 ? 'PARTIAL' : 'READY' },
        ),
    );

    const page = <T>(read: string, work: () => Promise<T>) => timed(read, 'page', work);
    const items = (query: object) => listInventoryItems(ctxOf(), InventoryItemsQuerySchema.parse({ datasetId: list, ...query }));

    // The register.
    await page('what the data is enough for', () => getInventoryReadiness(ctxOf(), { auditId: audit() }));
    await page('the register, a page by code', () => items({}));
    await page('the register, a page by value', () => items({ order: 'value' }));
    await page('the register, the beginning of a code', () => items({ q: code(Math.floor(ITEMS / 2)).slice(0, 6) }));
    await page('the register, one group by value', () => items({ group: '=G7', order: 'value' }));
    const zero = await page('the register, items with nothing on hand', () => items({ look: 'ZERO_QUANTITY' }));
    await page('the register, the counts of each look and group', () => getInventoryFacets(ctxOf(), { datasetId: list }));
    await page('the register, one item', () => getInventoryItem(ctxOf(), { datasetId: list, code: code(Math.floor(ITEMS / 3)) }));

    // Valuation from the list's own arithmetic, and the slow-moving stock from the movements.
    const valuation = await timed('valuation over every item', 'calculation', () =>
        makeInventoryRun(ctxOf(), MakeInventoryRunSchema.parse({ auditId: audit(), procedure: 'VALUATION', datasetId: list, groups: null, selling: null, purchases: null, smallest: { amount: '1', percent: '0' }, commandKey: randomUUID() })),
    );
    await page('valuation, a page of its results', () => listInventoryResults(ctxOf(), valuation.id, { outcome: 'DOES_NOT_MULTIPLY' }));
    const ageing = await timed('slow-moving stock over every item and movement', 'calculation', () =>
        makeAgeingRun(ctxOf(), MakeAgeingRunSchema.parse({ auditId: audit(), procedure: 'AGEING', datasetId: list, groups: null, slowDays: 180, obsoleteDays: 365, yearsLimit: '2', commandKey: randomUUID(), source: { from: 'MOVEMENTS', datasetIds: [moves], basis: 'LAST_ISSUE', leftOut: [] } })),
    );
    await page('slow-moving stock, a page of its results', () => listAgeingResults(ctxOf(), ageing.id, { outcome: 'SLOW' }));

    // A test count on 8 January 2026, its results, and the count brought back to the list's day.
    const count = await timed(`a count drawn at random, ${COUNTED} items`, 'calculation', () =>
        startInventoryCount(ctxOf(), StartInventoryCountSchema.parse({ auditId: audit(), label: 'Volume', countedOn: '2026-01-08', countMoment: 'END_OF_DAY', commandKey: randomUUID(), draw: { method: 'RANDOM', datasetId: list, asked: COUNTED, sizeReason: 'Volume' } })),
    );
    for (const [n, line] of count.lines.entries()) {
        await recordInventoryEntry(ctxOf(), count.id, RecordInventoryEntrySchema.parse({ lineId: line.id, kind: 'COUNTED', round: 1, knownParts: 0, typed: String(n % 7), countedOn: '2026-01-08', commandKey: randomUUID() }));
    }
    await page('the results of the count', () => getInventoryCountResults(ctxOf(), count.id));
    const comparison = await timed('the count brought back to the list’s day through the movements', 'calculation', () =>
        makeComparisonRun(ctxOf(), MakeComparisonRunSchema.parse({ auditId: audit(), procedure: 'COUNT_COMPARISON', countId: count.id, datasetId: list, movements: [moves], leftOut: [], commandKey: randomUUID() })),
    );
    await page('the comparison, a page of its results', () => listComparisonResults(ctxOf(), comparison.id, { outcome: 'SHORTAGE' }));

    // A cut-off test over the seven days each side of 31 December.
    const cutoff = await timed('a cut-off test, 7 days each side', 'calculation', () =>
        makeCutoffTest(ctxOf(), MakeCutoffTestSchema.parse({ auditId: audit(), datasetId: moves, periodEndOn: '2025-12-31', commandKey: randomUUID() })),
    );
    const documents = await page('the cut-off test, a page of its documents', () => listCutoffDocuments(ctxOf(), cutoff.id, {}));
    await page('the cut-off test, the next page', () => listCutoffDocuments(ctxOf(), cutoff.id, { after: documents.nextAfter ?? undefined }));
    await page('the cut-off test, one document by its number', () => findCutoffDocument(ctxOf(), cutoff.id, { docNo: documents.documents[0]!.docNo, flow: documents.documents[0]!.flow }));

    // A finding from items of the register, and what was raised.
    const codes = zero.items.slice(0, 20).map(({ code: itemCode }) => itemCode);
    await page('a finding raised from 20 items of the register', () =>
        raiseInventoryFollowUp(ctxOf(), RaiseInventoryFollowUpSchema.parse({ source: 'ITEM', datasetId: list, codes, kind: 'FINDING', title: 'Items with nothing on hand', description: '', severity: 'LOW', commandKey: randomUUID() })),
    );
    await page('what was raised in the audit', () => listInventoryFollowUps(ctxOf(), { auditId: audit() }));

    const slow = measured.filter(({ kind, ms }) => kind === 'page' && ms > PAGE_BUDGET_MS);
    expect(slow).toEqual([]);
});
