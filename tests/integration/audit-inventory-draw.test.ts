/**
 * Drawing a test count from a stock list (Infleqt Audit 7b), against a real
 * database:
 *
 *   - the worked example of the design, word for word;
 *   - the SQL draws what a plain walk over the lines draws, on random lists;
 *   - what is needed to draw the same again is kept and shown, and drawing again
 *     is seen;
 *   - the audit is not held while a draw works, and is asked again at its end;
 *   - each refusal has its name.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
const USUAL = { counts: 50, anHour: 1_000, ms: 30_000 };
const limits = { ...USUAL };
jest.mock('@/lib/audit-inventory/draw', () =>
    Object.defineProperties({ ...jest.requireActual('@/lib/audit-inventory/draw') }, { COUNTS_PER_AUDIT: { get: () => limits.counts }, DRAWS_AN_HOUR: { get: () => limits.anHour }, DRAW_TIMEOUT_MS: { get: () => limits.ms } }),
);

import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { inventoryWorld, refusal, refusalDetails, type StockLine } from '../helpers/inventory-world';
import { drawAtRandomPlainly, drawByValuePlainly } from '../helpers/inventory-draw-reference';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { intervalFromMisstatement, type Certainty } from '@/lib/audit-inventory/draw';
import { AuditInventoryReadRepository, type DrawnLine } from '@/app-layer/repositories/AuditInventoryReadRepository';
import { AuditRepository } from '@/app-layer/repositories/AuditRepository';
import { deleteAuditDataset, removeAuditDatasetLines } from '@/app-layer/usecases/audit-datasets';
import { getInventoryCount, listInventoryCounts, listInventoryPlaces, setInventoryCountAside, startInventoryCount } from '@/app-layer/usecases/audit-inventory-counts';
import { SetInventoryCountAsideSchema, StartInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = inventoryWorld(prisma);
const { A, B, at, ctxOf, stockList } = world;

beforeAll(world.make);
afterEach(async () => {
    Object.assign(limits, USUAL);
    jest.restoreAllMocks();
    resetMachine();
    await world.clearWork();
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

const inTenant = <T>(work: (db: PrismaTx) => Promise<T>) => runInTenantContext(ctxOf(A), work);
/** What becomes this start, in cents. The remainder and one. */
const startingAt = (start: string) => toMillionths(start) / BigInt(10_000) - BigInt(1);
const names = (lines: readonly DrawnLine[], basis?: DrawnLine['basis']) => lines.filter((line) => basis === undefined || line.basis === basis).map(({ code, place }) => (place ? `${code}@${place}` : code));

const byValue = (datasetId: string, size: { interval: string } | { asked: number }, start = '0.01', places: string[] = [], byPlace = false) =>
    inTenant((db) => AuditInventoryReadRepository.drawByValue(db, { tenantId: A }, { datasetId, byPlace, places }, size, startingAt(start)));
const atRandom = (datasetId: string, asked: number, seed: string, places: string[] = [], byPlace = false) => inTenant((db) => AuditInventoryReadRepository.drawAtRandom(db, { tenantId: A }, { datasetId, byPlace, places }, asked, seed));

type Draw = Record<string, unknown> & { method?: string };
const asked = (draw: Draw, more: object = {}, tenantId = A) =>
    StartInventoryCountSchema.parse({ auditId: at[tenantId]!.audit, label: 'Year end', countedOn: '2025-12-31', countMoment: 'END_OF_DAY', commandKey: randomUUID(), draw: { method: 'VALUE', ...(draw.method === 'RANDOM' || draw.method === 'NO_LIST' ? {} : { tolerable: '30000', certainty: 95 }), ...draw }, ...more });
const start = (draw: Draw, more: object = {}) => startInventoryCount(ctxOf(A), asked(draw, more));

/** The list of the worked example, in the order of its file. Quantity by price is each line's value. */
const VALUES: Array<[string, string, string | null]> = [
    ['A01', '100', '12'],
    ['A02', '1300', '20'],
    ['A03', '345', '10'],
    ['A04', '8', '100'],
    ['A05', '990', '10'],
    ['A06', '700', '20'],
    ['A07', '103', '50'],
    ['A08', '5', '100'],
    ['A09', '700', '10'],
    ['A10', '20', '100'],
    ['A11', '40', '0'],
    ['A12', '-35', '10'],
    ['A13', '6', null],
];
const EXAMPLE: StockLine[] = VALUES.map(([itemCode, quantity, unitCost]) => ({ itemCode, quantity, unitCost, itemName: `Item ${itemCode}`, unit: 'pcs' }));

describe('the worked example', () => {
    it('from a tolerable misstatement of 30,000 at 95%', async () => {
        const list = await stockList(EXAMPLE);
        const interval = intervalFromMisstatement('30000', 95);
        const TABLE: Array<[string, string[]]> = [
            ['0.01', ['A01', 'A05', 'A07']],
            ['4321.00', ['A03', 'A05', 'A09']],
            ['4650.00', ['A03', 'A05', 'A09']],
            ['4650.01', ['A04', 'A05', 'A09']],
            ['10000.00', ['A05', 'A07', 'A10']],
        ];
        for (const size of [{ interval }, { asked: 5 }]) {
            for (const [startAt, drawn] of TABLE) {
                const found = await byValue(list, size, startAt);
                expect([startAt, names(found.lines, 'CERTAIN'), names(found.lines, 'DRAWN')]).toEqual([startAt, ['A02', 'A06'], drawn]);
                expect(found).toMatchObject({ startAt, interval: '10000.00', units: 10, value: '70000', linesDrawn: 5 });
            }
        }
        const typed = await byValue(list, { asked: 5 });
        // A06 equals the first interval.
        expect(typed.rounds).toEqual([
            { total: '70000', asked: 5, interval: '14000.00', taken: 2, takenValue: '40000' },
            { total: '30000', asked: 3, interval: '10000.00', taken: 0, takenValue: '0' },
        ]);
        expect(typed.leftOut).toEqual(
            expect.arrayContaining([
                { reason: 'VALUE_NOT_POSITIVE', units: 1, value: '0' },
                { reason: 'QUANTITY_NOT_POSITIVE', units: 1, value: '-350' },
                { reason: 'NO_VALUE', units: 1, value: null },
            ]),
        );
        expect(typed.leftOut).toHaveLength(3);
        // Each hit stands with the running total that reached it.
        expect((await byValue(list, { interval }, '4321.00')).lines.filter(({ basis }) => basis === 'DRAWN').map(({ code, hitAt, runningTo }) => [code, hitAt, runningTo])).toEqual([
            ['A03', '4321', '4650'],
            ['A05', '14321', '15350'],
            ['A09', '24321', '28000'],
        ]);

        const wider = intervalFromMisstatement('45000', 95);
        for (const [startAt, drawn] of [['4321.00', ['A03', 'A06', 'A07']], ['14999.99', ['A05', 'A07']]] as const) {
            const found = await byValue(list, { interval: wider }, startAt);
            expect([names(found.lines, 'CERTAIN'), names(found.lines, 'DRAWN')]).toEqual([['A02'], drawn]);
        }
        expect(await refusalDetails(start({ datasetId: list, tolerable: '300000' }))).toMatchObject({ reason: 'LIST_SMALLER_THAN_INTERVAL', interval: '100000.00', value: '70000' });
    });

    it('ten units of 1.004 with 3 typed give four, and twelve of the first ten make everything certain', async () => {
        const small = await stockList(Array.from({ length: 10 }, (_, i) => ({ itemCode: `S${i + 1}`, quantity: '1', unitCost: '1.004' })));
        const four = await byValue(small, { asked: 3 });
        expect([four.interval, names(four.lines)]).toEqual(['3.34', ['S1', 'S4', 'S7', 'S10']]);

        const list = await stockList(EXAMPLE.slice(0, 10));
        const all = await byValue(list, { asked: 12 });
        expect(all).toMatchObject({ startAt: null, linesDrawn: 10 });
        expect(all.rounds).toHaveLength(3);
        expect(names(all.lines, 'CERTAIN')).toHaveLength(10);
    });

    it('at random, from the seed p7-example', async () => {
        const list = await stockList(EXAMPLE);
        const ORDER = ['A10', 'A03', 'A04', 'A06', 'A11', 'A13', 'A07', 'A01', 'A09', 'A02', 'A08', 'A05'];
        for (const asked of [3, 7, 12, 20]) {
            const found = await atRandom(list, asked, 'p7-example');
            expect(names(found.lines)).toEqual(ORDER.slice(0, asked).sort());
            // One of them has no value, so there is no total.
            expect(found).toMatchObject({ units: 12, value: null, leftOut: [{ reason: 'QUANTITY_NOT_POSITIVE', units: 1, value: '-350' }] });
        }
        const bare = await stockList(['B1', 'B2', 'B3', 'B4', 'B5'].map((itemCode) => ({ itemCode, quantity: '2' })));
        expect(names((await atRandom(bare, 3, 'p7-example')).lines)).toEqual(['B2', 'B3', 'B4']);
        expect(names((await atRandom(bare, 1, 'p7-example')).lines)).toEqual(['B4']);
    });
});

describe('the SQL against a plain walk over the lines', () => {
    /** The same lists in every run. */
    let seed = 11;
    const next = (n: number) => Math.floor((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 65_536) % n;
    const PLACES = [null, 'Main', 'Shop', 'Склад 2'];

    function population(size: number): StockLine[] {
        const lines: StockLine[] = Array.from({ length: size }, () => ({
            itemCode: `${['A', 'а', 'Ж'][next(3)]}${next(size)}`,
            // Few different values, so that many units are worth the same.
            quantity: ['1', '1', '2', '10', '0.5', '0', '-1', '3.333333'][next(8)]!,
            unitCost: [null, '0', '1', '1', '5', '99.99', '1234.5678', '0.004'][next(8)]!,
            unit: ['pcs', 'Pcs.', 'pcs', 'box'][next(next(8) === 0 ? 4 : 3)]!,
            warehouse: PLACES[next(4)]!,
        }));
        // One larger than all the others together.
        if (next(2) === 0) lines[next(size)] = { itemCode: 'WHALE', quantity: '1', unitCost: '9999999', unit: 'pcs', warehouse: 'Main' };
        return lines;
    }

    it('draws the same lines, hit for hit, by value and at random', async () => {
        let compared = 0;
        for (let run = 0; run < 14; run++) {
            const lines = population(5 + next(run < 10 ? 60 : 900));
            const list = await stockList(lines);
            for (const byPlace of [false, true]) {
                const places = byPlace && next(2) === 0 ? ['Main', ''] : [];
                const from = { datasetId: list, byPlace, places };
                for (const size of [{ asked: 1 }, { asked: 1 + next(12) }, { asked: 500 }, { interval: intervalFromMisstatement(['1', '250', '40000'][next(3)]!, [95, 90, 80][next(3)] as Certainty) }]) {
                    const random = BigInt(next(1_000_000_000)) * BigInt(next(1_000_000_000));
                    const plain = drawByValuePlainly(lines, from, size, random);
                    const found = await inTenant((db) => AuditInventoryReadRepository.drawByValue(db, { tenantId: A }, from, size, random));
                    if (found.linesDrawn > 1_000) continue;
                    const what = { run, byPlace, places, size: JSON.stringify(size) };
                    expect({
                        ...what,
                        population: found.value,
                        rounds: found.rounds.map(({ interval, taken }) => ({ interval: fromMillionths(toMillionths(interval)), taken })),
                        startAt: found.startAt && fromMillionths(toMillionths(found.startAt)),
                        certain: names(found.lines, 'CERTAIN').sort(),
                        drawn: found.lines.filter(({ basis }) => basis === 'DRAWN').map((line) => [names([line])[0], line.hitAt, line.runningTo]),
                        leftOut: Object.fromEntries(found.leftOut.map(({ reason, units }) => [reason, units])),
                    }).toEqual({ ...what, ...plain });
                    expect(found.linesDrawn).toBe(found.lines.length);
                    // None is hit twice, whatever its value.
                    expect(new Set(names(found.lines)).size).toBe(found.lines.length);
                    compared += found.lines.length;
                }
                const asked = 1 + next(20);
                const plain = drawAtRandomPlainly(lines, from, asked, `seed-${run}`);
                const found = await inTenant((db) => AuditInventoryReadRepository.drawAtRandom(db, { tenantId: A }, from, asked, `seed-${run}`));
                expect({ drawn: names(found.lines).sort(), leftOut: Object.fromEntries(found.leftOut.map(({ reason, units }) => [reason, units])) }).toEqual({ drawn: [...plain.drawn].sort(), leftOut: plain.leftOut });
            }
            await world.clearWork();
        }
        expect(compared).toBeGreaterThan(1_000);
    });
});

describe('a draw that is recorded', () => {
    it('keeps what another person needs to repeat it, and the figures of each line', async () => {
        const lines = EXAMPLE.map((line, i) => ({ ...line, warehouse: i % 2 === 0 ? 'Main' : 'Shop' }));
        const list = await stockList(lines, { label: 'Stock at year end' });
        const count = await start({ datasetId: list, places: ['Shop', 'Main'], tolerable: '30000.00' });
        const dataset = await prisma.auditDataset.findUniqueOrThrow({ where: { id: list } });

        expect(Object.keys(count).sort()).toEqual(['audit', 'can', 'closed', 'conclusion', 'countMoment', 'countedOn', 'draw', 'drawnAt', 'drawnBy', 'draws', 'drawsFromList', 'id', 'label', 'lines', 'list', 'method', 'newerList', 'number', 'places', 'progress', 'setAside', 'version']);
        expect(count).toMatchObject({
            number: 1, label: 'Year end', method: 'VALUE', places: ['Main', 'Shop'], countedOn: '2025-12-31', countMoment: 'END_OF_DAY', drawsFromList: 1, setAside: null, version: 1, closed: false, newerList: null,
            list: { datasetId: list, label: 'Stock at year end', day: '2025-12-31', currency: 'EUR', contentHash: dataset.contentHash, deleted: false },
            drawnBy: { name: 'Ann Auditor' },
            draws: [{ number: 1, setAside: false, drawnBy: { name: 'Ann Auditor' } }],
            can: { count: true, setAside: true },
            draw: {
                file: { name: 'stock.csv', sha256: dataset.sourceFileSha256 },
                byPlace: true, methodVersion: 1, tolerable: '30000', certainty: 95, factor: '3.00', asked: null, sizeReason: null, populationUnits: 10, populationValue: '70000', interval: '10000.00', seed: null, redrawReason: null,
                rounds: [{ total: '70000', asked: null, interval: '10000.00', taken: 2, takenValue: '40000' }],
                leftOut: [{ reason: 'QUANTITY_NOT_POSITIVE', units: 1, value: '-350' }, { reason: 'NO_VALUE', units: 1, value: null }, { reason: 'VALUE_NOT_POSITIVE', units: 1, value: '0' }],
            },
        });
        const { startAt } = count.draw!;
        expect(Number(startAt)).toBeGreaterThan(0);
        expect(Number(startAt)).toBeLessThanOrEqual(10_000);
        // From what is shown alone, a plain walk over the file finds the same lines.
        const plain = drawByValuePlainly(lines, { byPlace: true, places: count.places }, { interval: count.draw!.interval! }, startingAt(startAt!));
        expect(count.lines.filter(({ basis }) => basis === 'DRAWN').map(({ code, place, hitAt, runningTo }) => [`${code}@${place}`, hitAt, runningTo])).toEqual(plain.drawn);
        expect(count.lines.find(({ code }) => code === 'A02')).toMatchObject({ basis: 'CERTAIN', name: 'Item A02', unit: 'pcs', place: 'Shop', bookQuantity: '1300', bookValue: '26000', inList: 'YES', listLineNo: 3, hitAt: null, runningTo: null, addedBy: null, state: 'TO_COUNT' });
        expect(count.progress).toEqual({ all: count.lines.length, toCount: count.lines.length, counted: 0, notCounted: 0, withdrawn: 0 });
        expect(await getInventoryCount(ctxOf(A), count.id)).toEqual(count);

        const trail = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: count.id } });
        expect(trail.map(({ action, detailsJson }) => [action, detailsJson])).toEqual([
            ['INVENTORY_COUNT_DRAWN', { category: 'custom', event: 'inventory_count_drawn', auditId: at[A]!.audit, number: 1, method: 'VALUE', datasetId: list, contentHash: dataset.contentHash, placesChosen: 2, lines: count.lines.length, drawsFromList: 1 }],
        ]);
    });

    it('at random keeps its seed, and one without a list has neither a size nor lines', async () => {
        const list = await stockList(EXAMPLE);
        const random = await start({ method: 'RANDOM', datasetId: list, asked: 4, sizeReason: 'A small shop' });
        expect(random).toMatchObject({ method: 'RANDOM', draw: { asked: 4, sizeReason: 'A small shop', tolerable: null, certainty: null, factor: null, rounds: [], interval: null, startAt: null, populationValue: null, seed: expect.stringMatching(/^[0-9a-f]{32}$/) } });
        expect(random.lines.map(({ code }) => code)).toEqual([...drawAtRandomPlainly(EXAMPLE, { byPlace: false, places: [] }, 4, random.draw!.seed!).drawn].sort());
        const [raw] = await prisma.$queryRaw<{ reason: string }[]>`SELECT "sizeReason" AS "reason" FROM "AuditInventoryCount" WHERE "id" = ${random.id}`;
        expect(raw!.reason).toMatch(/^v[12]:/);

        const bare = await start({ method: 'NO_LIST', places: ['Yard', 'Cold room'] });
        expect(bare).toMatchObject({ number: 2, method: 'NO_LIST', list: null, draw: null, draws: [], drawsFromList: 0, places: ['Cold room', 'Yard'], lines: [], progress: { all: 0 } });
    });

    it('says how many draws exist from its list, also from the same file imported again, and asks why', async () => {
        const list = await stockList(EXAMPLE);
        const first = await start({ datasetId: list });
        expect(await refusalDetails(start({ datasetId: list }))).toEqual({ reason: 'REDRAW_REASON_NEEDED', draws: 1 });
        expect(await refusal(start({ datasetId: list, redrawReason: '   ' }))).toEqual([400, 'REDRAW_REASON_NEEDED']);
        await setInventoryCountAside(ctxOf(A), first.id, SetInventoryCountAsideSchema.parse({ setAside: { code: 'WRONG_SETTINGS' }, expectedVersion: 1 }));
        // Set aside, it was still drawn.
        expect(await refusal(start({ method: 'RANDOM', datasetId: list, asked: 3, sizeReason: 'x' }))).toEqual([400, 'REDRAW_REASON_NEEDED']);
        const second = await start({ datasetId: list, redrawReason: 'The limit was typed wrongly' });
        expect(second).toMatchObject({ drawsFromList: 2, draws: [{ number: 1, setAside: true }, { number: 2, setAside: false }], draw: { redrawReason: 'The limit was typed wrongly' } });
        // Another list is another matter, and is said to be newer.
        const other = await stockList(EXAMPLE.slice(0, 9), { label: 'A newer list' });
        expect(await start({ datasetId: other, tolerable: '20000' })).toMatchObject({ drawsFromList: 1, newerList: null });
        expect((await getInventoryCount(ctxOf(A), second.id)).newerList).toMatchObject({ datasetId: other, label: 'A newer list' });
        expect((await listInventoryCounts(ctxOf(A), { auditId: at[A]!.audit })).counts.map(({ number, drawsFromList }) => [number, drawsFromList])).toEqual([[3, 1], [2, 2], [1, 2]]);

        // The rows were removed and the file imported again: another dataset with the same contents.
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } });
        await removeAuditDatasetLines(ctxOf(A), list);
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'IN_PROGRESS' } });
        expect(await refusal(start({ datasetId: list, redrawReason: 'x' }))).toEqual([409, 'DATASET_LINES_REMOVED']);
        const again = await stockList(EXAMPLE);
        expect(await refusal(start({ datasetId: again }))).toEqual([400, 'REDRAW_REASON_NEEDED']);
        expect(await start({ datasetId: again, redrawReason: 'The audit was reopened' })).toMatchObject({ drawsFromList: 3 });
    });

    it('the client’s file imported again as another day, or with a column left out, is the same list', async () => {
        const file = { file: 'the client’s stock' };
        const first = await start({ datasetId: await stockList(EXAMPLE, file) });
        const anotherDay = await stockList(EXAMPLE, { ...file, day: '2025-12-30' });
        const fewer = await stockList(EXAMPLE.map(({ unit: _, ...line }) => line), file);
        const hashes = await prisma.auditDataset.findMany({ where: { tenantId: A }, select: { contentHash: true } });
        expect(new Set(hashes.map(({ contentHash }) => contentHash)).size).toBe(3);
        for (const datasetId of [anotherDay, fewer]) expect(await refusalDetails(start({ datasetId }))).toEqual({ reason: 'REDRAW_REASON_NEEDED', draws: 1 });
        const second = await start({ datasetId: anotherDay, redrawReason: 'The day was wrong' });
        expect(second).toMatchObject({ drawsFromList: 2, draws: [{ number: 1 }, { number: 2 }] });
        expect((await listInventoryCounts(ctxOf(A), { auditId: at[A]!.audit })).counts.map(({ number, drawsFromList }) => [number, drawsFromList])).toEqual([[2, 2], [1, 2]]);
        expect((await getInventoryCount(ctxOf(A), first.id)).draws).toHaveLength(2);
        // Another sheet of one workbook is another list.
        const book = { file: 'two shops' };
        await start({ datasetId: await stockList(EXAMPLE.slice(0, 9), { ...book, sheet: 'North' }), tolerable: '20000' });
        expect(await start({ datasetId: await stockList(EXAMPLE.slice(0, 8), { ...book, sheet: 'South' }), tolerable: '20000' })).toMatchObject({ drawsFromList: 1 });
    });

    it('the same request sent again answers with the same count, and with anything else is refused', async () => {
        const list = await stockList(EXAMPLE);
        const once = asked({ datasetId: list });
        const first = await startInventoryCount(ctxOf(A), once);
        expect(await startInventoryCount(ctxOf(A), once)).toEqual(first);
        for (const other of [{ label: 'Another' }, { countedOn: '2025-12-30' }, { countMoment: 'START_OF_DAY' as const }, { draw: { ...once.draw, tolerable: '30001' } as typeof once.draw }, { draw: { ...once.draw, certainty: 90 } as typeof once.draw }]) {
            expect(await refusal(startInventoryCount(ctxOf(A), { ...once, ...other }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        }
        expect(await refusal(startInventoryCount(ctxOf(A, Role.ADMIN, { userId: world.people.boris }), once))).toEqual([409, 'COMMAND_KEY_REUSED']);
        const again = asked({ datasetId: list, redrawReason: 'The hall was closed' });
        expect(await startInventoryCount(ctxOf(A), again)).toEqual(await startInventoryCount(ctxOf(A), again));
        for (const redrawReason of ['Another reason', null]) expect(await refusal(startInventoryCount(ctxOf(A), { ...again, draw: { ...again.draw, redrawReason } as typeof again.draw }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        const bare = asked({ method: 'NO_LIST' });
        expect(await startInventoryCount(ctxOf(A), bare)).toEqual(await startInventoryCount(ctxOf(A), bare));
        expect(await prisma.auditInventoryCount.count({ where: { tenantId: A } })).toBe(3);
    });
});

describe('what the form of a draw is told', () => {
    it('is what can really be drawn, in the whole list and in each place', async () => {
        const lines: StockLine[] = [
            { itemCode: 'A', quantity: '10', unitCost: '1000', unit: 'pcs', warehouse: 'Main' },
            { itemCode: 'A', quantity: '5', unitCost: '1000', unit: 'pcs', warehouse: 'Shop' },
            // Sold before it was booked in: it lowers the total, and nothing of it can be drawn.
            { itemCode: 'B', quantity: '-8', unitCost: '1000', unit: 'pcs', warehouse: 'Main' },
            { itemCode: 'C', quantity: '3', unitCost: '100', unit: 'pcs', warehouse: 'Main' },
            { itemCode: 'C', quantity: '3', unitCost: '100', unit: 'box', warehouse: 'Main' },
            { itemCode: 'D', quantity: '1', unitCost: null, unit: 'pcs', warehouse: null },
        ];
        const placed = await stockList(lines);
        expect(await listInventoryPlaces(ctxOf(A), { datasetId: placed })).toEqual({
            byPlace: true,
            cut: false,
            drawable: { units: 2, value: '15000' },
            places: [
                { place: '', lines: 1, value: null, linesWithoutValue: 1, drawable: { units: 0, value: '0' } },
                { place: 'Main', lines: 4, value: '2600', linesWithoutValue: 0, drawable: { units: 1, value: '10000' } },
                { place: 'Shop', lines: 1, value: '5000', linesWithoutValue: 0, drawable: { units: 1, value: '5000' } },
            ],
        });
        for (const [places, value] of [[[], '15000'], [['Main'], '10000']] as const) {
            expect((await start({ datasetId: placed, places, tolerable: '3000', redrawReason: 'x' })).draw).toMatchObject({ populationValue: value });
        }
        const bare = await stockList(lines.map(({ warehouse: _, ...line }) => line));
        expect(await listInventoryPlaces(ctxOf(A), { datasetId: bare })).toEqual({ byPlace: false, places: [], cut: false, drawable: { units: 1, value: '15000' } });
    });
});

describe('a draw is refused', () => {
    it('by its size', async () => {
        const list = await stockList(EXAMPLE);
        for (const size of [0, -1, 501]) expect(await refusal(start({ datasetId: list, asked: size, sizeReason: 'x' }))).toEqual([400, 'SAMPLE_SIZE_INVALID']);
        for (const sizeReason of [null, ' ']) expect(await refusal(start({ datasetId: list, asked: 5, sizeReason }))).toEqual([400, 'SAMPLE_REASON_NEEDED']);
        expect(await refusal(start({ method: 'RANDOM', datasetId: list, asked: 5 }))).toEqual([400, 'SAMPLE_REASON_NEEDED']);
        // 0.33 of 70,000 would be more than 200,000 lines; A01 to A10 are all it has.
        const long = await stockList(Array.from({ length: 1_200 }, (_, i) => ({ itemCode: `L${i}`, quantity: '1', unitCost: '1' })));
        expect(await refusalDetails(start({ datasetId: long, tolerable: '3' }))).toEqual({ reason: 'SAMPLE_TOO_LARGE', lines: 1_200, max: 1_000 });
        for (const tolerable of ['0', '0.00', '-5', '1.234', '1e3', '']) expect(StartInventoryCountSchema.safeParse({ ...asked({ datasetId: list }), draw: { method: 'VALUE', datasetId: list, tolerable, certainty: 95 } }).success).toBe(false);
        expect(StartInventoryCountSchema.safeParse({ ...asked({ datasetId: list }), countedOn: '2025-02-30' }).success).toBe(false);
        expect(await prisma.auditInventoryCount.count({ where: { tenantId: A } })).toBe(0);
    });

    it('by what the list has', async () => {
        const list = await stockList(EXAMPLE);
        expect(await refusal(start({ datasetId: list, places: ['Main'] }))).toEqual([400, 'NO_PLACE_COLUMN']);
        const placed = await stockList(EXAMPLE.map((line, i) => ({ ...line, warehouse: i < 3 ? null : 'Main' })));
        expect(await refusal(start({ datasetId: placed, places: ['Main', 'Shop'] }))).toEqual([400, 'PLACE_NOT_IN_LIST']);
        // What has no place is a place too.
        expect((await start({ datasetId: placed, places: [''], tolerable: '9000' })).lines.every(({ place, code }) => place === '' && code! <= 'A03')).toBe(true);
        expect((await listInventoryPlaces(ctxOf(A), { datasetId: placed })).places.map(({ place }) => place)).toEqual(['', 'Main']);

        const free = await stockList([{ itemCode: 'K', quantity: '1', unitCost: '0' }]);
        expect(await refusal(start({ datasetId: free }))).toEqual([409, 'STOCK_VALUE_MISSING']);
        expect(await start({ method: 'RANDOM', datasetId: free, asked: 1, sizeReason: 'All of it' })).toMatchObject({ progress: { all: 1 } });
        const empty = await stockList([{ itemCode: 'K', quantity: '0' }, { itemCode: 'L', quantity: '1', unit: 'box' }, { itemCode: 'L', quantity: '1', unit: 'pcs' }]);
        expect(await refusalDetails(start({ method: 'RANDOM', datasetId: empty, asked: 1, sizeReason: 'x' }))).toEqual({ reason: 'NOTHING_TO_DRAW', leftOut: [{ reason: 'SEVERAL_UNITS', units: 1, value: null }, { reason: 'QUANTITY_NOT_POSITIVE', units: 1, value: null }] });
        expect(await refusal(start({ datasetId: 'none' }))).toEqual([404, null]);
    });

    it('when the audit holds as many counts as it can, and is completed', async () => {
        const list = await stockList(EXAMPLE);
        limits.counts = 1;
        const last = asked({ datasetId: list });
        await startInventoryCount(ctxOf(A), last);
        expect(await refusal(start({ method: 'NO_LIST' }))).toEqual([409, 'COUNTS_MAX']);
        expect(await startInventoryCount(ctxOf(A), last)).toMatchObject({ number: 1 });
        limits.counts = 50;
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } });
        for (const draw of [{ method: 'NO_LIST' }, { datasetId: list, redrawReason: 'x' }]) expect(await refusal(start(draw))).toEqual([409, 'AUDIT_CLOSED']);
        expect(await startInventoryCount(ctxOf(A), last)).toMatchObject({ number: 1, closed: true, can: { count: false, setAside: false } });
        expect(await listInventoryCounts(ctxOf(A), { auditId: at[A]!.audit })).toMatchObject({ closed: true, can: { start: false } });
    });

    it('while another draw works in the workspace, and after too many in an hour', async () => {
        const list = await stockList(EXAMPLE);
        await inTenant(async (db) => {
            expect(await AuditInventoryReadRepository.takeDrawTurn(db, { tenantId: A })).toBe(true);
            expect(await refusal(start({ datasetId: list }))).toEqual([409, 'DRAW_BUSY']);
        });
        await start({ datasetId: list });
        await start({ method: 'NO_LIST' });
        limits.anHour = 1;
        const busy = await refusalDetails(start({ datasetId: list, redrawReason: 'x' }));
        expect(busy).toMatchObject({ reason: 'DRAW_BUSY' });
        expect(new Date(busy!.after as string).getTime()).toBeGreaterThan(Date.now() + 3_500_000);
        // A count without a list reads none.
        expect(await start({ method: 'NO_LIST' })).toMatchObject({ number: 3 });
    });

    it('when it takes too long, and nothing else that fails is called slow', async () => {
        const list = await stockList(EXAMPLE);
        limits.ms = 200;
        const spy = jest.spyOn(AuditInventoryReadRepository, 'drawByValue').mockImplementation(async (db) => (await db.$queryRaw`SELECT pg_sleep(5)::text`) as never);
        expect(await refusal(start({ datasetId: list }))).toEqual([409, 'DRAW_TOO_LONG']);
        spy.mockImplementation(async (db) => (await db.$queryRaw`SELECT 1 / 0`) as never);
        expect((await refusal(start({ datasetId: list })))?.[1]).not.toBe('DRAW_TOO_LONG');
    });
});

describe('while a draw works', () => {
    /** Hold a draw after it has read the list, until `meanwhile` is done. */
    function during(meanwhile: () => Promise<unknown>): Promise<unknown> {
        const real = AuditInventoryReadRepository.drawByValue.bind(AuditInventoryReadRepository);
        jest.spyOn(AuditInventoryReadRepository, 'drawByValue').mockImplementationOnce(async (...args) => {
            const drawn = await real(...args);
            await meanwhile();
            return drawn;
        });
        return Promise.resolve();
    }

    it('the audit is not held: others work, and completing it or deleting the list refuses the draw', async () => {
        const list = await stockList(EXAMPLE);
        await during(() => start({ method: 'NO_LIST' }));
        expect(await start({ datasetId: list })).toMatchObject({ number: 2 });

        await during(() => prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } }));
        expect(await refusal(start({ datasetId: list, redrawReason: 'x' }))).toEqual([409, 'AUDIT_CLOSED']);
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'IN_PROGRESS' } });

        // Drawn from by somebody else meanwhile, it needs a reason after all.
        const twice = await stockList(EXAMPLE.slice(0, 9));
        await during(async () => {
            jest.spyOn(AuditInventoryReadRepository, 'takeDrawTurn').mockResolvedValue(true);
            await start({ datasetId: twice, tolerable: '20000' });
        });
        expect(await refusalDetails(start({ datasetId: twice, tolerable: '20000' }))).toEqual({ reason: 'REDRAW_REASON_NEEDED', draws: 1 });

        const other = await stockList(EXAMPLE.slice(0, 10));
        await during(() => deleteAuditDataset(ctxOf(A), other));
        expect(await refusal(start({ datasetId: other }))).toEqual([404, null]);
        expect(await prisma.auditInventoryCount.count({ where: { tenantId: A } })).toBe(3);
    });
});

describe('a count set aside', () => {
    const aside = (id: string, setAside: object, expectedVersion = 1, ctx = ctxOf(A)) => setInventoryCountAside(ctx, id, SetInventoryCountAsideSchema.parse({ setAside, expectedVersion }));

    it('stays, says who and why, and lets its list go', async () => {
        const list = await stockList(EXAMPLE);
        const count = await start({ datasetId: list });
        expect(await refusalDetails(deleteAuditDataset(ctxOf(A), list))).toEqual({ reason: 'DATASET_IN_USE', uses: [{ kind: 'COUNT', id: count.id, number: 1 }] });
        expect(await refusal(aside(count.id, { code: 'OTHER_REASON', note: ' ' }))).toEqual([400, 'NOTE_NEEDED']);
        expect(await refusal(aside(count.id, { code: 'WRONG_LIST' }, 2))).toEqual([409, 'COUNT_CHANGED']);
        const done = await aside(count.id, { code: 'OTHER_REASON', note: 'The client sent another list' });
        expect(done).toMatchObject({ version: 2, setAside: { code: 'OTHER_REASON', note: 'The client sent another list', by: { name: 'Ann Auditor' } }, can: { count: false, setAside: false } });
        expect(done.lines).toEqual(count.lines);
        // Sent again, it is answered; in another way it is refused.
        expect(await aside(count.id, { code: 'OTHER_REASON', note: 'The client sent another list' })).toEqual(done);
        expect(await refusal(aside(count.id, { code: 'WRONG_LIST' }, 2))).toEqual([409, 'COUNT_SET_ASIDE']);

        expect(await deleteAuditDataset(ctxOf(A), list)).toMatchObject({ deleted: true });
        // Its own copy of the figures stays, and the file is still named.
        expect(await getInventoryCount(ctxOf(A), count.id)).toMatchObject({ list: { deleted: true, label: 'Stock' }, draw: { file: { name: 'stock.csv' }, populationValue: '70000' }, lines: count.lines });
        const trail = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'INVENTORY_COUNT_SET_ASIDE', entityId: count.id } });
        expect(trail.map(({ detailsJson }) => detailsJson)).toEqual([{ category: 'custom', event: 'inventory_count_set_aside', auditId: at[A]!.audit, number: 1, code: 'OTHER_REASON', lines: count.lines.length, explained: true }]);
        expect(JSON.stringify(trail)).not.toContain('another list');
    });

    it('is refused in a completed audit', async () => {
        const count = await start({ method: 'NO_LIST' });
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'CANCELLED' } });
        expect(await refusal(aside(count.id, { code: 'COUNT_CANCELLED' }))).toEqual([409, 'AUDIT_CLOSED']);
    });
});

describe('the database itself', () => {
    it('changes no count but to set it aside once, for every role', async () => {
        const list = await stockList(EXAMPLE);
        const { id } = await start({ datasetId: list });
        for (const change of [{ label: 'x' }, { startAt: '1' }, { version: 2 }, { setAsideAt: new Date(), setAsideByUserId: 'x', setAsideCode: 'WRONG_LIST' }, { setAsideAt: new Date(), setAsideByUserId: 'x', setAsideCode: 'WRONG_LIST', version: 2, interval: '1' }]) {
            await expect(prisma.auditInventoryCount.update({ where: { id }, data: change })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
        }
        await prisma.auditInventoryCount.update({ where: { id }, data: { setAsideAt: new Date(), setAsideByUserId: 'x', setAsideCode: 'WRONG_LIST', version: 2 } });
        await expect(prisma.auditInventoryCount.update({ where: { id }, data: { setAsideCode: 'WRONG_SETTINGS', version: 3 } })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
        const line = await prisma.auditInventoryCountLine.findFirstOrThrow({ where: { countId: id } });
        await expect(prisma.auditInventoryCountLine.update({ where: { id: line.id }, data: { bookQuantity: '1' } })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
        // The app's own role may not even try, nor delete.
        for (const table of ['AuditInventoryCount', 'AuditInventoryCountLine']) await expect(inTenant((db) => db.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = '${A}'`))).rejects.toThrow(/permission denied/);
        await expect(inTenant((db) => db.$executeRawUnsafe(`UPDATE "AuditInventoryCountLine" SET "place" = 'x' WHERE "tenantId" = '${A}'`))).rejects.toThrow(/permission denied/);
        expect(await runInTenantContext(ctxOf(B), (db) => db.auditInventoryCount.count())).toBe(0);
    });
});

it('two people hold an audit together, and completing it waits for them', async () => {
    const order: string[] = [];
    let release = () => {};
    const both = new Promise<void>((resolve) => (release = resolve));
    const counting = (who: string) =>
        inTenant(async (db) => {
            expect(await AuditRepository.lockStatusShared(db, ctxOf(A), at[A]!.audit)).toEqual({ status: 'IN_PROGRESS' });
            order.push(who);
            if (order.length === 2) release();
            await both;
            await new Promise((resolve) => setTimeout(resolve, 200));
            order.push(`${who} done`);
        });
    const people = [counting('one'), counting('two')];
    await both;
    await inTenant(async (db) => {
        await AuditRepository.lockStatus(db, ctxOf(A), at[A]!.audit);
        order.push('completed');
    });
    await Promise.all(people);
    expect(order.at(-1)).toBe('completed');
});
