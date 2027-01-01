/**
 * Slow-moving and obsolete stock (Infleqt Audit 7d), against a real database: the
 * calculation. The design's worked examples at a list of 31.12.2025, word for word; the
 * SQL says what a plain walk over the lines says, on random data; and what is refused
 * before anything is aged.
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
import { agePlainly, type PlainListLine, type PlainMovement } from '../helpers/inventory-ageing-reference';
import { AGEING_OUTCOMES, type AgeingOutcome } from '@/lib/audit-inventory/ageing';
import { listAgeingResults, listAgeingRuns, makeAgeingRun, type AgeingResultRow, type AgeingRunView } from '@/app-layer/usecases/audit-inventory-ageing';
import { DecideAgeingResultSchema, MakeAgeingRunSchema, type MakeAgeingRunInput } from '@/app-layer/schemas/audit-inventory.schemas';
import { decideAgeingResult } from '@/app-layer/usecases/audit-inventory-run-judgement';
import { exportAgeingRun } from '@/app-layer/usecases/audit-inventory-ageing-export';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const world = inventoryWorld(prisma);
const { A, at, ctxOf, dataset } = world;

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

type Choices = Partial<Pick<MakeAgeingRunInput, 'groups' | 'slowDays' | 'obsoleteDays' | 'yearsLimit'>> & { source?: MakeAgeingRunInput['source'] };
const make = (datasetId: string, choices: Choices = {}): Promise<AgeingRunView> =>
    makeAgeingRun(ctxOf(), MakeAgeingRunSchema.parse({ auditId: at[A]!.audit, procedure: 'AGEING', datasetId, groups: null, slowDays: 180, obsoleteDays: 365, yearsLimit: '2', commandKey: randomUUID(), source: { from: 'LIST' }, ...choices }));
const fromMovements = (datasetIds: string[], more: Partial<{ basis: 'LAST_ISSUE' | 'ANY_MOVEMENT'; leftOut: (string | null)[] }> = {}) => ({ from: 'MOVEMENTS' as const, datasetIds, basis: 'LAST_ISSUE' as const, leftOut: [], ...more });

const list = (lines: readonly PlainListLine[]) => dataset('STOCK_LIST', lines.map(({ itemCode, quantity, amount = '100', productGroup = null, unit = null, lastMovementOn = null }) => ({ itemCode, quantity, amount, productGroup, unit, lastMovementOn })), { label: 'Stock', day: LIST_DAY });
const movements = (lines: readonly PlainMovement[], from = '2025-01-01', day = LIST_DAY) => dataset('STOCK_MOVEMENTS', lines.map(({ itemCode, onDate, flow, quantity, movementType = null }) => ({ itemCode, onDate, flow, quantity, movementType })), { label: 'Moves', from, day });

async function every(runId: string, outcome: AgeingOutcome): Promise<AgeingResultRow[]> {
    const rows: AgeingResultRow[] = [];
    for (let after: string | undefined = undefined; ; ) {
        const page: Awaited<ReturnType<typeof listAgeingResults>> = await listAgeingResults(ctxOf(), runId, { outcome, after });
        rows.push(...page.rows);
        if (page.nextAfter === null) return rows;
        after = page.nextAfter;
    }
}
async function byCode(run: AgeingRunView): Promise<Map<string, AgeingResultRow>> {
    const rows = (await Promise.all(AGEING_OUTCOMES.map((outcome) => every(run.id, outcome)))).flat();
    return new Map(rows.map((row) => [row.code, row]));
}

describe('the worked examples at 31.12.2025', () => {
    it('ages by the last issue: 179 days moves, 180 is slow, 364 slow, 365 obsolete', async () => {
        const stock = await list(['A', 'B', 'C', 'D'].map((itemCode) => ({ itemCode, quantity: '10' })));
        const moves = await movements([
            { itemCode: 'A', onDate: '2025-07-05', flow: 'OUT', quantity: '-1' },
            { itemCode: 'B', onDate: '2025-07-04', flow: 'OUT', quantity: '-1' },
            { itemCode: 'C', onDate: '2025-01-01', flow: 'OUT', quantity: '-1' },
            { itemCode: 'D', onDate: '2024-12-31', flow: 'OUT', quantity: '-1' },
        ], '2024-01-01');
        // One issued in a year leaves 10 years of stock; that is the next test's.
        const run = await make(stock, { source: fromMovements([moves]), yearsLimit: '100' });
        const rows = await byCode(run);
        expect(rows.has('A')).toBe(false);
        expect([rows.get('B')!.outcome, rows.get('B')!.ageDays]).toEqual(['SLOW', 180]);
        expect([rows.get('C')!.outcome, rows.get('C')!.ageDays]).toEqual(['SLOW', 364]);
        expect([rows.get('D')!.outcome, rows.get('D')!.ageDays]).toEqual(['OBSOLETE', 365]);
        expect(run.figures.moving.items).toBe(1);
    });

    it('says "at least" for an item that never moved, and that obsolete cannot be told when the data is short', async () => {
        const stock = await list([{ itemCode: 'Z', quantity: '5' }, { itemCode: 'M', quantity: '5' }]);
        const year = await movements([{ itemCode: 'M', onDate: '2025-12-20', flow: 'OUT', quantity: '-1' }], '2025-01-01');
        const full = await byCode(await make(stock, { source: fromMovements([year]) }));
        expect([full.get('Z')!.outcome, full.get('Z')!.ageDays, full.get('Z')!.ageAtLeast]).toEqual(['OBSOLETE', 365, true]);
        await world.clearWork();
        const stock2 = await list([{ itemCode: 'Z', quantity: '5' }, { itemCode: 'M', quantity: '5' }]);
        const half = await movements([{ itemCode: 'M', onDate: '2025-12-20', flow: 'OUT', quantity: '-1' }], '2025-07-01');
        const run = await make(stock2, { source: fromMovements([half]) });
        const z = (await byCode(run)).get('Z')!;
        expect([z.outcome, z.ageDays, z.ageAtLeast, z.signs]).toEqual(['SLOW', 184, true, ['OBSOLETE_UNKNOWN']]);
        expect(run.figures.obsoleteUnknown.items).toBe(1);
    });

    it('takes new goods as no older than the oldest receipt needed, and says what was received since otherwise', async () => {
        const stock = await list([
            { itemCode: 'NEW', quantity: '10' },
            { itemCode: 'PART', quantity: '100' },
            { itemCode: 'BACK', quantity: '50' },
        ]);
        const moves = await movements([
            { itemCode: 'OPEN', onDate: '2025-01-01', flow: 'OPENING', quantity: '1' },
            { itemCode: 'NEW', onDate: '2025-12-01', flow: 'IN', quantity: '10' },
            { itemCode: 'PART', onDate: '2025-01-15', flow: 'OUT', quantity: '-5' },
            { itemCode: 'PART', onDate: '2025-12-01', flow: 'IN', quantity: '10' },
            { itemCode: 'BACK', onDate: '2025-01-10', flow: 'OUT', quantity: '-1' },
            { itemCode: 'BACK', onDate: '2025-03-01', flow: 'IN', quantity: '40' },
            { itemCode: 'BACK', onDate: '2025-11-01', flow: 'IN', quantity: '30' },
            { itemCode: 'BACK', onDate: '2025-12-01', flow: 'IN', quantity: '15' },
        ]);
        const rows = await byCode(await make(stock, { source: fromMovements([moves]) }));
        expect(rows.has('NEW')).toBe(false);
        expect([rows.get('PART')!.outcome, rows.get('PART')!.receivedSince]).toEqual(['SLOW', '10']);
        expect([rows.get('BACK')!.outcome, rows.get('BACK')!.agedFromOn, rows.get('BACK')!.ageDays]).toEqual(['SLOW', '2025-03-01', 305]);
    });

    it('leaves a ticked write-off out of the age, and an issue after the list day too', async () => {
        const stock = await list([{ itemCode: 'W', quantity: '10' }]);
        const moves = await movements(
            [
                { itemCode: 'W', onDate: '2025-02-01', flow: 'OUT', quantity: '-1', movementType: 'SALE' },
                { itemCode: 'W', onDate: '2025-12-20', flow: 'OUT', quantity: '-5', movementType: 'WRITE_OFF' },
                { itemCode: 'W', onDate: '2026-01-10', flow: 'OUT', quantity: '-1', movementType: 'SALE' },
            ],
            '2025-01-01',
            '2026-01-31',
        );
        const run = await make(stock, { source: fromMovements([moves], { leftOut: ['WRITE_OFF'] }) });
        const w = (await byCode(run)).get('W')!;
        expect([w.outcome, w.lastOutOn, w.ageDays, w.signs]).toEqual(['SLOW', '2025-02-01', 333, ['MOVED_AFTER_LIST_DAY']]);
        expect(run.figures.leftOut).toEqual({ lines: 1, quantity: '5', value: '0' });
        expect(run.warnings).toContain('MOVED_AFTER_LIST_DAY');
        // The file says what each movement was, so nothing warns that a write-off may have been taken for a sale.
        expect(run.warnings).not.toContain('ADJUSTMENTS_NOT_TOLD_APART');
    });

    it('warns that adjustments cannot be told apart when no movement of the file says what it was (7H)', async () => {
        const stock = await list([{ itemCode: 'W', quantity: '10' }]);
        const moves = await movements([
            { itemCode: 'W', onDate: '2025-02-01', flow: 'OUT', quantity: '-1' },
            { itemCode: 'W', onDate: '2025-12-20', flow: 'OUT', quantity: '-5' },
        ]);
        const run = await make(stock, { source: fromMovements([moves]) });
        expect(run.warnings).toContain('ADJUSTMENTS_NOT_TOLD_APART');
        // Nothing could be left out, because nothing said what to leave: the write-off on 20 December reads
        // as an issue 11 days before the list's day, so W counts as moving and is not in the list at all.
        expect((await byCode(run)).has('W')).toBe(false);
        expect(run.figures.moving.items).toBe(1);
    });

    it('lists more years of stock than the limit, even of an item that moved yesterday', async () => {
        const stock = await list([{ itemCode: 'Y', quantity: '600' }, { itemCode: 'K', quantity: '10000' }, { itemCode: 'S', quantity: '10' }]);
        const moves = await movements([
            ...Array.from({ length: 12 }, (_, m) => ({ itemCode: 'Y', onDate: `2025-${String(m + 1).padStart(2, '0')}-15`, flow: 'OUT' as const, quantity: '-20' })),
            { itemCode: 'K', onDate: '2025-12-30', flow: 'OUT', quantity: '-1' },
            { itemCode: 'S', onDate: '2025-12-30', flow: 'OUT', quantity: '-50' },
        ]);
        const rows = await byCode(await make(stock, { source: fromMovements([moves]) }));
        expect([rows.get('Y')!.outcome, rows.get('Y')!.yearsOfStock, rows.get('Y')!.issuedInYear]).toEqual(['MANY_YEARS_OF_STOCK', '2.5', '240']);
        expect([rows.get('K')!.outcome, rows.get('K')!.yearsOfStock]).toEqual(['MANY_YEARS_OF_STOCK', '10000']);
        expect(rows.has('S')).toBe(false);
    });

    it('works years of stock out over the days covered: 120 issued in 184 days is 2.52 years', async () => {
        const stock = await list([{ itemCode: 'H', quantity: '600' }]);
        const moves = await movements([{ itemCode: 'H', onDate: '2025-12-30', flow: 'OUT', quantity: '-120' }], '2025-07-01');
        const h = (await byCode(await make(stock, { source: fromMovements([moves]), yearsLimit: '2.5' }))).get('H')!;
        expect([h.outcome, h.yearsOfStock]).toEqual(['MANY_YEARS_OF_STOCK', '2.520548']);
    });

    it('ages from the list’s own date, and says why when a line has none', async () => {
        const stock = await list([
            { itemCode: 'L', quantity: '1', lastMovementOn: '2024-12-01' },
            { itemCode: 'Q', quantity: '1', lastMovementOn: null },
            { itemCode: 'F', quantity: '1', lastMovementOn: '2026-02-01' },
        ]);
        const run = await make(stock);
        const rows = await byCode(run);
        expect([rows.get('L')!.outcome, rows.get('L')!.ageDays]).toEqual(['OBSOLETE', 395]);
        expect([rows.get('Q')!.whyNot, rows.get('F')!.whyNot]).toEqual(['LAST_MOVEMENT_MISSING', 'DATE_AFTER_LIST_DAY']);
        expect(rows.get('Q')!.agedFromOn).toBeNull();
    });
});

describe('the Excel file', () => {
    it('holds the choices, every listed item and every decision, in either language', async () => {
        const stock = await list(['C', 'D'].map((itemCode) => ({ itemCode, quantity: '10' })));
        const moves = await movements([
            { itemCode: 'C', onDate: '2025-01-01', flow: 'OUT', quantity: '-1' },
            { itemCode: 'D', onDate: '2024-12-31', flow: 'OUT', quantity: '-1' },
        ], '2024-01-01');
        const run = await make(stock, { source: fromMovements([moves]), yearsLimit: '100' });
        const d = (await byCode(run)).get('D')!;
        await decideAgeingResult(ctxOf(), run.id, DecideAgeingResultSchema.parse({ outcome: d.outcome, rank: d.rank, after: 0, code: 'KEPT_ON_PURPOSE', explained: d.about, note: 'Spare parts for the client’s own presses', commandKey: randomUUID() }));
        for (const locale of ['en', 'bg'] as const) {
            const { bytes, fileName } = await exportAgeingRun(ctxOf(), run.id, locale);
            expect(fileName).toBe(`ageing-${run.number}.xlsx`);
            const zip = await JSZip.loadAsync(bytes);
            const text = (await Promise.all(Object.keys(zip.files).filter((name) => name.startsWith('xl/') && !zip.files[name]!.dir).map((name) => zip.file(name)!.async('string')))).join('\n');
            expect(text).not.toContain('<f>');
            for (const said of ['C', 'D', 'Spare parts for the client’s own presses', '180', '365']) expect(text).toContain(said);
        }
    });
});

describe('what is refused before anything is aged', () => {
    it('movements that leave days uncovered, or that cover the same days twice', async () => {
        const stock = await list([{ itemCode: 'A', quantity: '1' }]);
        const first = await movements([{ itemCode: 'A', onDate: '2025-02-01', flow: 'OUT', quantity: '-1' }], '2025-01-01', '2025-06-30');
        const gap = await movements([{ itemCode: 'A', onDate: '2025-08-01', flow: 'OUT', quantity: '-1' }], '2025-08-01', '2025-12-31');
        expect(await refusal(make(stock, { source: fromMovements([first, gap]) }))).toEqual([409, 'PERIOD_NOT_COVERED']);
        const again = await movements([{ itemCode: 'A', onDate: '2025-06-01', flow: 'OUT', quantity: '-1' }], '2025-06-01', '2025-12-31');
        expect(await refusal(make(stock, { source: fromMovements([first, again]) }))).toEqual([409, 'DATASETS_OVERLAP']);
        expect(await refusal(make(stock, { source: fromMovements([first]) }))).toEqual([409, 'PERIOD_NOT_COVERED']);
    });

    it('slow at or after obsolete, and a list without its own dates when no movement is chosen', async () => {
        const stock = await dataset('STOCK_LIST', [{ itemCode: 'A', quantity: '1', amount: '1' }], { day: LIST_DAY });
        expect(await refusal(make(stock, { slowDays: 365, obsoleteDays: 365 }))).toEqual([400, 'DAYS_NOT_IN_ORDER']);
        expect(await refusal(make(stock))).toEqual([409, 'NO_MOVEMENT_DATES']);
    });
});

describe('the form', () => {
    it('lists the movement types of each file with their flow, lines and quantity', async () => {
        await movements([
            { itemCode: 'A', onDate: '2025-02-01', flow: 'OUT', quantity: '-2', movementType: 'SALE' },
            { itemCode: 'A', onDate: '2025-03-01', flow: 'OUT', quantity: '-3', movementType: 'SALE' },
            { itemCode: 'A', onDate: '2025-04-01', flow: 'IN', quantity: '4', movementType: 'COUNT' },
        ]);
        const { choices } = await listAgeingRuns(ctxOf(), at[A]!.audit);
        expect(choices.movements[0]!.types).toEqual([
            { type: 'SALE', flow: 'OUT', lines: 2, quantity: '5' },
            { type: 'COUNT', flow: 'IN', lines: 1, quantity: '4' },
        ]);
    });
});

/** A small generator that gives the same data for the same seed. */
function randomOf(seed: number) {
    let state = seed;
    const next = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648);
    return { int: (n: number) => Math.floor(next() * n), pick: <T>(of: readonly T[]) => of[Math.floor(next() * of.length)]! };
}
const dayOf = (n: number) => new Date(Date.UTC(2025, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);

describe('the SQL says what a plain walk says', () => {
    it.each([1, 2, 3, 4])('on random data, seed %i', async (seed) => {
        const r = randomOf(seed);
        const items = Array.from({ length: 40 }, (_, i) => `I${String(i).padStart(3, '0')}`);
        const stockLines: PlainListLine[] = items.map((itemCode) => ({ itemCode, quantity: r.pick(['0', '1', '7', '25', '120', '-3']), amount: r.pick(['10', '250.5', null, '0']), productGroup: r.pick(['G1', 'G2', null]) }));
        const moveLines: PlainMovement[] = [];
        for (const itemCode of items) {
            for (let n = r.int(6); n > 0; n--) {
                const flow = r.pick(['IN', 'OUT', 'OUT', 'TRANSFER', 'OPENING'] as const);
                const size = String(1 + r.int(40));
                moveLines.push({ itemCode, onDate: flow === 'OPENING' ? '2025-01-01' : dayOf(r.int(400)), flow, quantity: flow === 'OUT' ? `-${size}` : size, movementType: r.pick(['SALE', 'BUY', 'SCRAP', null]) });
            }
        }
        const stock = await list(stockLines);
        const moves = await movements(moveLines, '2025-01-01', '2026-02-04');
        const basis = seed % 2 === 0 ? 'ANY_MOVEMENT' : 'LAST_ISSUE';
        const leftOut = seed > 2 ? ['SCRAP', null] : [];
        const groups = seed === 3 ? ['G1', null] : null;
        const run = await make(stock, { groups, source: fromMovements([moves], { basis, leftOut }), slowDays: 90, obsoleteDays: 200, yearsLimit: '1.5' });
        const expected = agePlainly(LIST_DAY, stockLines, moveLines, run.parameters, '2025-01-01');
        const rows = await byCode(run);
        const listed = expected.filter(({ outcome }) => outcome !== null);
        expect([...rows.keys()].sort()).toEqual(listed.map(({ code }) => code).sort());
        for (const one of listed) {
            const row = rows.get(one.code)!;
            expect({ code: one.code, outcome: row.outcome, whyNot: row.whyNot, lastOutOn: row.lastOutOn, lastMovementOn: row.lastMovementOn, agedFromOn: row.agedFromOn, ageDays: row.ageDays, ageAtLeast: row.ageAtLeast, receivedSince: row.receivedSince, issuedInYear: row.issuedInYear, yearsOfStock: row.yearsOfStock }).toEqual({
                code: one.code,
                outcome: one.outcome,
                whyNot: one.whyNot,
                lastOutOn: one.lastOutOn,
                lastMovementOn: one.lastMovementOn,
                agedFromOn: one.agedFromOn,
                ageDays: one.ageDays,
                ageAtLeast: one.ageAtLeast,
                receivedSince: one.receivedSince,
                issuedInYear: one.issuedInYear,
                yearsOfStock: one.yearsOfStock,
            });
            expect(row.signs.includes('OBSOLETE_UNKNOWN')).toBe(one.obsoleteUnknown);
            expect(row.signs.includes('MOVED_AFTER_LIST_DAY')).toBe(one.movedAfter);
        }
        expect(run.figures.all.items).toBe(expected.length);
        expect(run.figures.moving.items).toBe(expected.filter(({ outcome }) => outcome === null).length);
        for (const outcome of ['OBSOLETE', 'SLOW', 'MANY_YEARS_OF_STOCK'] as const) expect(run.figures.found[outcome].items).toBe(expected.filter((one) => one.outcome === outcome).length);
        expect(run.figures.nothingInStock).toBe(stockLines.filter(({ quantity, productGroup = null }) => quantity === '0' && (groups === null || groups.includes(productGroup))).length);
    });
});
