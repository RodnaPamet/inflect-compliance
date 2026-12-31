/**
 * The results of a test count at the desk (Infleqt Audit 7b-2), against a real database:
 *
 *   - the worked example of the design, from the client's list to the one sentence;
 *   - a decision speaks of one difference, a conclusion of everything recorded when it
 *     was given, and another person reviews it;
 *   - evidence is attached and taken off, and the Excel file holds all of it, with
 *     nothing in it that runs;
 *   - the sheet of whoever counts, and its refusals, still know nothing of the book;
 *   - nobody outside the workspace or without the standing does any of it.
 */
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import JSZip from 'jszip';
import { Prisma, Role, type PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
const USUAL = { decisions: 50, signOffs: 100, attachments: 200 };
/** `version`: of the rules, when they are to have changed. */
const limits: typeof USUAL & { version?: number } = { ...USUAL };
jest.mock('@/lib/audit-inventory/draw', () => Object.defineProperties({ ...jest.requireActual('@/lib/audit-inventory/draw') }, { DRAWS_AN_HOUR: { value: 1_000 } }));
jest.mock('@/lib/audit-inventory/results', () =>
    Object.defineProperties({ ...jest.requireActual('@/lib/audit-inventory/results') }, { DECISIONS_PER_LINE: { get: () => limits.decisions }, SIGN_OFFS_PER_COUNT: { get: () => limits.signOffs }, ATTACHMENTS_PER_COUNT: { get: () => limits.attachments }, rulesVersionOf: { value: (of: { method: string; methodVersion: number }) => limits.version ?? jest.requireActual('@/lib/audit-inventory/results').rulesVersionOf(of) } }),
);

import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { inventoryWorld, refusal, refusalDetails, type StockLine } from '../helpers/inventory-world';
import { freshBytes, openTestStore, sendParts, start as startUpload, type TestStore } from '../helpers/pieces-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import { finishStoredUpload } from '@/app-layer/services/stored-upload-finish';
import { completeStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { getProviderByName } from '@/lib/storage';
import { AuditInventoryReadRepository } from '@/app-layer/repositories/AuditInventoryReadRepository';
import { getInventoryItem, getInventoryReadiness, listInventoryItems } from '@/app-layer/usecases/audit-inventory';
import { listInventoryCounts, setInventoryCountAside, startInventoryCount, type CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { addInventoryLine, getInventoryCountSheet, recordInventoryEntry, recordInventoryPlace } from '@/app-layer/usecases/audit-inventory-counting';
import { concludeInventoryCount, decideInventoryDifference, getInventoryCountResults, reviewInventoryCount, type CountResultsView } from '@/app-layer/usecases/audit-inventory-count-results';
import { attachInventoryEvidence, detachInventoryEvidence } from '@/app-layer/usecases/audit-inventory-count-evidence';
import { amountCell, exportInventoryCount } from '@/app-layer/usecases/audit-inventory-count-export';
import { downloadEvidenceFile } from '@/app-layer/usecases/evidence';
import {
    AddInventoryLineSchema, AttachInventoryEvidenceSchema, ConcludeInventoryCountSchema, DecideInventoryDifferenceSchema, RecordInventoryEntrySchema, RecordInventoryPlaceSchema, ReviewInventoryCountSchema, SetInventoryCountAsideSchema, StartInventoryCountSchema,
} from '@/app-layer/schemas/audit-inventory.schemas';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = inventoryWorld(prisma);
const { A, B, COMPLIANCE, at, ctxOf, stockList } = world;

beforeAll(world.make);
afterEach(async () => {
    Object.assign(limits, USUAL, { version: undefined });
    jest.restoreAllMocks();
    resetMachine();
    await world.clearWork();
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

const ann = () => ctxOf(A);
/** An assistant: does fieldwork, reviews nothing. */
const boris = () => ctxOf(A, Role.EDITOR, { userId: world.people.boris });
/** The same person as a manager. */
const manager = () => ctxOf(A, Role.ADMIN, { userId: world.people.boris });
const DAY = '2025-12-31';

const starting = (draw: object, more: object = {}, tenantId = A) => StartInventoryCountSchema.parse({ auditId: at[tenantId]!.audit, label: 'Year end', countedOn: DAY, countMoment: 'END_OF_DAY', commandKey: randomUUID(), draw, ...more });
const entryOf = (lineId: string, typed: string | null, more: object = {}) => RecordInventoryEntrySchema.parse({ lineId, kind: 'COUNTED', round: 1, knownParts: 0, typed, countedOn: DAY, commandKey: randomUUID(), ...more });
const count = (ctx: RequestContext, countId: string, lineId: string, typed: string | null, more: object = {}) => recordInventoryEntry(ctx, countId, entryOf(lineId, typed, more));
const add = (ctx: RequestContext, countId: string, line: object) => addInventoryLine(ctx, countId, AddInventoryLineSchema.parse({ basis: 'FLOOR', commandKey: randomUUID(), ...line }));
const place = (ctx: RequestContext, countId: string, record: object) => recordInventoryPlace(ctx, countId, RecordInventoryPlaceSchema.parse({ place: '', after: 0, commandKey: randomUUID(), ...record }));
const results = (countId: string, ctx = ann()) => getInventoryCountResults(ctx, countId);
/** Asked about a difference nobody has decided on yet, unless `after` says otherwise. */
const decision = (lineId: string, about: string, more: object = {}) => DecideInventoryDifferenceSchema.parse({ lineId, about, after: 0, code: 'ERROR', note: 'We asked the store keeper', commandKey: randomUUID(), ...more });
const decide = (ctx: RequestContext, countId: string, lineId: string, about: string, more: object = {}) => decideInventoryDifference(ctx, countId, decision(lineId, about, more));
const conclude = (ctx: RequestContext, countId: string, { standsOn, lastSignOff }: Pick<CountResultsView, 'standsOn' | 'lastSignOff'>, conclusion = 'The books are right within what we accept') => concludeInventoryCount(ctx, countId, ConcludeInventoryCountSchema.parse({ conclusion, standsOn, after: lastSignOff, commandKey: randomUUID() }));
const review = (ctx: RequestContext, countId: string, conclusion: number) => reviewInventoryCount(ctx, countId, ReviewInventoryCountSchema.parse({ conclusion, commandKey: randomUUID() }));
const idOf = (view: Pick<CountView, 'lines'> | CountResultsView, code: string) => (view.lines as Array<{ id: string; code: string | null }>).find((line) => line.code === code)!.id;
const lineOf = (view: CountResultsView, code: string) => view.lines.find((line) => line.code === code)!;

/** The list of the design's example, in the order of the file. */
const EXAMPLE: StockLine[] = ([
    ['A01', '120', '10'], ['A02', '1300', '20'], ['A03', '345', '10'], ['A04', '80', '10'], ['A05', '990', '10'], ['A06', '1400', '10'], ['A07', '515', '10'], ['A08', '50', '10'], ['A09', '700', '10'], ['A10', '200', '10'], ['A11', '5', '0'], ['A12', '-35', '10'], ['A13', '3', null],
] as const).map(([itemCode, quantity, unitCost]) => ({ itemCode, quantity, unitCost, itemName: `Name of ${itemCode}`, unit: 'pcs' }));

const asItIs = AuditInventoryReadRepository.drawByValue.bind(AuditInventoryReadRepository);
/** Drawn by value, each step's hit 4,321.00 into it: A02 and A06 for certain, then A03, A05 and A09. */
async function example(): Promise<CountView> {
    jest.spyOn(AuditInventoryReadRepository, 'drawByValue').mockImplementation((db, ctx, from, size) => asItIs(db, ctx, from, size, { start: '4321.00' }));
    const view = await startInventoryCount(ann(), starting({ method: 'VALUE', datasetId: await stockList(EXAMPLE), tolerable: '30000', certainty: 95 }));
    expect([view.draw!.startAt, view.lines.map(({ code }) => code)]).toEqual(['4321.00', ['A02', 'A03', 'A05', 'A06', 'A09']]);
    return view;
}
async function countAll(view: CountView, typed: Record<string, string>, more: Record<string, object> = {}): Promise<void> {
    for (const [code, number] of Object.entries(typed)) await count(ann(), view.id, idOf(view, code), number, more[code]);
}
const COUNTED = { A02: '1267.5', A03: '351.9', A05: '940.5', A06: '1400', A09: '700' };

/** From the seed of the draw's own worked example: A05 is drawn by the hits of steps 0 and 1, A09 by the last one. */
async function drawnTwice(): Promise<CountView> {
    jest.spyOn(AuditInventoryReadRepository, 'drawByValue').mockImplementation((db, ctx, from, size) => asItIs(db, ctx, from, size, { seed: '0123456789abcdef0123456789abcdef' }));
    return startInventoryCount(ann(), starting({ method: 'VALUE', datasetId: await stockList(EXAMPLE), tolerable: '30000', certainty: 95 }));
}

describe('a line drawn twice', () => {
    it('makes a conclusion of a release that knows nothing of it one given under other rules', async () => {
        const view = await drawnTwice();
        await countAll(view, { A02: '1300', A05: '940.5', A06: '1400', A09: '700' });
        const given = await conclude(ann(), view.id, await results(view.id));
        expect(given.conclusions).toMatchObject([{ rulesChanged: false }]);
        const { id: _id, signedAt: _at, figures, ...stored } = await prisma.auditInventorySignOff.findFirstOrThrow({ where: { countId: view.id } });
        expect(stored.rulesVersion).toBe(2);
        // What such a release writes: the same, under the rules it has.
        await prisma.auditInventorySignOff.create({ data: { ...stored, figures: figures!, rulesVersion: 1, ordinal: 2, commandKey: randomUUID() } });
        expect(await results(view.id)).toMatchObject({ conclusionOutOfDate: false, conclusions: [{ ordinal: 2, rulesChanged: true }, { ordinal: 1, rulesChanged: false }] });
        // A count drawn at random has the rules it had.
        const random = await startInventoryCount(ann(), starting({ method: 'RANDOM', datasetId: view.list!.datasetId, asked: 2, sizeReason: 'A small shop', redrawReason: 'x' }));
        await conclude(ann(), random.id, await results(random.id));
        expect((await prisma.auditInventorySignOff.findFirstOrThrow({ where: { countId: random.id } })).rulesVersion).toBe(1);
    });

    it('with an error in every line says there are too many errors, not that there are more lines with one than there are', async () => {
        // Each is worth 0.99 of a step, so many are drawn twice: well over a hundred hits on fewer than a hundred lines.
        const lines = Array.from({ length: 110 }, (_, i): StockLine => ({ itemCode: `N${i}`, quantity: '100', unitCost: '0.99' }));
        jest.spyOn(AuditInventoryReadRepository, 'drawByValue').mockImplementation((db, ctx, from, size) => asItIs(db, ctx, from, size, { seed: 'many-0' }));
        const view = await startInventoryCount(ann(), starting({ method: 'VALUE', datasetId: await stockList(lines), tolerable: '300', certainty: 95 }));
        const hits = view.lines.reduce((sum, { secondHitAt }) => sum + (secondHitAt === null ? 1 : 2), 0);
        expect([hits > 100, view.lines.length < 100]).toEqual([true, true]);
        await countAll(view, Object.fromEntries(view.lines.map(({ code }) => [code!, '99'])));
        expect((await results(view.id)).projection.before).toMatchObject({ errors: view.lines.length, limit: null, verdict: 'TOO_MANY_ERRORS' });
        for (const [locale, sheet, limit] of [['en', 'Summary', 'None: far too many errors'], ['bg', 'Обобщение', 'Няма: твърде много грешки']] as const) {
            const values = (await sheetsIn((await exportInventoryCount(ann(), view.id, locale)).bytes))[sheet]!.map(([, value]) => value);
            expect(values.filter((value) => value === limit)).toHaveLength(2);
            expect(values.filter((value) => /100 (errors|грешки)/.test(String(value)))).toEqual([]);
        }
    });

    it('is one line to count, stands for both steps in every figure, and is told of in the file', async () => {
        const view = await drawnTwice();
        expect(view.lines.map(({ code, secondHitAt }) => [code, secondHitAt])).toEqual([['A02', null], ['A05', '14544.71'], ['A06', null], ['A09', null]]);
        await countAll(view, { A02: '1300', A05: '940.5', A06: '1400', A09: '700' });
        const found = await results(view.id);
        // A05 is 5% too high, for two steps of 10,000. In the limit it is two errors: 1.75 and 1.55 of 5% of a step.
        expect(found.projection.before).toMatchObject({ total: '-1000', errors: 1, limit: { amount: '31650', forErrors: '1650' }, verdict: 'NOT_ENOUGH' });
        expect(found.lines.map(({ code, hits, projected }) => [code, hits, projected])).toEqual([['A02', 1, '0'], ['A05', 2, '-1000'], ['A06', 1, '0'], ['A09', 1, '0']]);
        const { Summary: record, Lines: lines } = await sheetsIn((await exportInventoryCount(ann(), view.id, 'en')).bytes);
        expect(new Map(record!.map(([what, value]) => [what, value])).get('Lines drawn twice')).toBe('1 line was drawn twice, by the hits of two steps in a row. It is counted once, and in the figures it stands for both steps.');
        const second = lines![0]!.indexOf('Second point that drew it');
        expect(lines!.slice(1).map((row) => row[second])).toEqual([null, 14_544.71, null, null]);
    });
});

describe('the worked example', () => {
    it('is worked out once every line has an answer: 950 too high, up to 31,525, not enough', async () => {
        const view = await example();
        const { A09, ...first } = COUNTED;
        await countAll(view, first);
        expect(await results(view.id)).toMatchObject({ projection: { why: 'LINES_TO_COUNT', lines: { all: 5, toCount: 1 }, before: null, after: null }, open: { toCount: 1, undecided: 3 } });
        await countAll(view, { A09 });
        const said = await results(view.id);
        expect(said.draw).toEqual({ method: 'VALUE', tolerable: '30000', certainty: 95, interval: '10000.00', populationUnits: 10, populationValue: '70000', leftOut: [{ reason: 'QUANTITY_NOT_POSITIVE', units: 1, value: '-350' }, { reason: 'NO_VALUE', units: 1, value: null }, { reason: 'VALUE_NOT_POSITIVE', units: 1, value: '0' }] });
        expect(said.projection).toMatchObject({
            why: null,
            before: { certain: '-650', drawn: '-300', total: '-950', tooHigh: '-1150', tooLow: '200', errors: 3, limit: { amount: '31525', noErrors: '30000', forErrors: '875', certain: '650', notDrawnFrom: '0' }, verdict: 'NOT_ENOUGH' },
        });
        expect(said.projection.after).toEqual(said.projection.before);
        expect(said.lines.map(({ code, basis, bookQuantity, bookValue, counted, difference, differenceValue, projected }) => [code, basis, bookQuantity, bookValue, counted, difference, differenceValue, projected])).toEqual([
            ['A02', 'CERTAIN', '1300', '26000', '1267.5', '-32.5', '-650', '-650'],
            ['A03', 'DRAWN', '345', '3450', '351.9', '6.9', '69', '200'],
            ['A05', 'DRAWN', '990', '9900', '940.5', '-49.5', '-495', '-500'],
            ['A06', 'CERTAIN', '1400', '14000', '1400', '0', '0', '0'],
            ['A09', 'DRAWN', '700', '7000', '700', '0', '0', '0'],
        ]);
        expect(said).toMatchObject({ open: { toCount: 0, undecided: 3, needsComparison: 0, damaged: 0 }, conclusions: [], conclusionOutOfDate: false, attachments: [], can: { record: true, review: false, export: true } });
        expect(said.lines.map(({ canDecide }) => canDecide)).toEqual([true, true, true, false, false]);
    });

    it('with no error it is enough; 700 of 700 that are not the client\'s stand for 10,000', async () => {
        const right = await example();
        await countAll(right, { A02: '1300', A03: '345', A05: '990', A06: '1400', A09: '700' });
        expect((await results(right.id)).projection.after).toMatchObject({ total: '0', errors: 0, limit: { amount: '30000' }, verdict: 'ENOUGH' });
        const others = await startInventoryCount(ann(), starting({ method: 'VALUE', datasetId: right.list!.datasetId, tolerable: '30000', certainty: 95, redrawReason: 'Another day' }));
        await countAll(others, COUNTED, { A09: { notClients: '700' } });
        const said = await results(others.id);
        expect(lineOf(said, 'A09')).toMatchObject({ counted: '0', notClients: '700', difference: '-700', differenceValue: '-7000', projected: '-10000' });
        expect(said.projection.before).toMatchObject({ total: '-10950', limit: { amount: '48925' }, verdict: 'NOT_ENOUGH' });
    });

    it('after "goods in transit", all of it: 450 and 30,650, and the figures before stay', async () => {
        const view = await example();
        await countAll(view, COUNTED);
        const said = await decide(boris(), view.id, idOf(view, 'A05'), '-49.5', { code: 'GOODS_IN_TRANSIT', explained: '49,5', note: 'Invoice 17 of 30 December' });
        expect(said.projection).toMatchObject({ before: { total: '-950', limit: { amount: '31525' } }, after: { total: '-450', errors: 2, limit: { amount: '30650' }, verdict: 'NOT_ENOUGH' } });
        expect(lineOf(said, 'A05')).toMatchObject({
            difference: '-49.5', decision: 'STANDS', error: '0', errorValue: '0', projected: '0',
            decisions: [{ ordinal: 1, about: '-49.5', explained: '-49.5', code: 'GOODS_IN_TRANSIT', note: 'Invoice 17 of 30 December', by: { id: world.people.boris, name: 'Борис Преброител' }, at: expect.any(String) }],
        });
        expect(said.open.undecided).toBe(2);
    });
});

describe('a line', () => {
    it('counted 100 and asked again, 110: 10 too few, worth 125, and both rounds are there', async () => {
        const view = await startInventoryCount(ann(), starting({ method: 'VALUE', datasetId: await stockList([{ itemCode: 'Q-1', quantity: '120', unitCost: '12.5' }, { itemCode: 'Q-2', quantity: '100', unitCost: '5' }]), tolerable: '3', certainty: 95 }));
        const [q1, q2] = [idOf(view, 'Q-1'), idOf(view, 'Q-2')];
        await count(ann(), view.id, q1, '100');
        // Asked for from the results, with what the results give.
        const { round, parts } = lineOf(await results(view.id), 'Q-1');
        await count(ann(), view.id, q1, null, { kind: 'ASKED_AGAIN', round, knownParts: parts });
        expect(lineOf(await results(view.id), 'Q-1')).toMatchObject({ state: 'TO_COUNT', askedAgain: true, round: 2, parts: 0, why: 'TO_COUNT', difference: null });
        await count(boris(), view.id, q1, '110', { round: 2 });
        await count(ann(), view.id, q2, '40', { spot: 'Shelf' });
        await count(boris(), view.id, q2, '60', { spot: 'Back', knownParts: 1, damaged: '7' });
        const said = await results(view.id);
        expect(lineOf(said, 'Q-1')).toMatchObject({ bookValue: '1500', counted: '110', difference: '-10', differenceValue: '-125', round: 2, parts: 1 });
        expect(lineOf(said, 'Q-1').entries.map(({ kind, round: of, quantity, counts, by }) => [kind, of, quantity, counts, by.name])).toEqual([['COUNTED', 1, '100', false, 'Ann Auditor'], ['ASKED_AGAIN', 2, null, false, 'Ann Auditor'], ['COUNTED', 2, '110', true, 'Борис Преброител']]);
        expect(lineOf(said, 'Q-2')).toMatchObject({ counted: '100', damaged: '7', difference: '0', parts: 2 });
        expect(said.open.damaged).toBe(1);
    });

    it('at another moment than the list\'s it cannot be compared, until the record of its place corrects the day', async () => {
        const view = await example();
        await countAll(view, COUNTED, { A05: { countedOn: '2026-01-15' } });
        const said = await results(view.id);
        expect(lineOf(said, 'A05')).toMatchObject({ counted: '940.5', why: 'COUNT_NEEDS_COMPARISON', difference: null, canDecide: false });
        expect(said).toMatchObject({ projection: { why: 'COUNT_NEEDS_COMPARISON', lines: { notComparable: 1 } }, open: { needsComparison: 1 } });
        expect(await refusalDetails(decide(ann(), view.id, idOf(view, 'A05'), '-49.5'))).toEqual({ reason: 'NO_DIFFERENCE', why: 'COUNT_NEEDS_COMPARISON' });
        await place(ann(), view.id, { correctDay: { countedOn: '2026-01-01', countMoment: 'START_OF_DAY' } });
        const corrected = await results(view.id);
        expect(corrected.projection.before).toMatchObject({ total: '-950' });
        expect(lineOf(corrected, 'A05').entries[0]).toMatchObject({ countedOn: '2026-01-01', countMoment: 'START_OF_DAY', dayCorrected: true });
    });

    it('that could not be counted is a whole error; checked another way it is as counted; found and unknown, it has no difference', async () => {
        const view = await example();
        const { A05: _, ...rest } = COUNTED;
        await countAll(view, rest);
        const a05 = idOf(view, 'A05');
        await count(ann(), view.id, a05, null, { kind: 'NOT_COUNTED', remarkCode: 'NO_ACCESS' });
        const said = await results(view.id);
        expect(lineOf(said, 'A05')).toMatchObject({ state: 'NOT_COUNTED', counted: '0', difference: '-990', projected: '-10000', canDecide: false });
        expect(said.projection.lines.notCounted).toBe(1);
        expect(await refusal(decide(ann(), view.id, a05, '-990', { code: 'OTHER', explained: '990' }))).toEqual([409, 'COUNT_LINE_NOT_COUNTED']);
        await count(ann(), view.id, a05, '990', { kind: 'CHECKED_OTHERWISE', remarkCode: 'CONFIRMED_BY_HOLDER' });
        await add(boris(), view.id, { name: 'A box without a code', counted: { typed: '3', countedOn: DAY } });
        const checked = await results(view.id);
        expect(lineOf(checked, 'A05')).toMatchObject({ state: 'COUNTED', difference: '0' });
        expect(checked.lines.at(-1)).toMatchObject({ code: null, name: 'A box without a code', counted: '3', why: 'NOT_IN_LIST', projected: null });
        expect(checked.projection).toMatchObject({ why: null, lines: { all: 5 }, before: { total: '-450' } });
    });
});

it('at random the errors are carried by value: 90 of 9,000 is 700 of 70,000; without every value nothing is said', async () => {
    const list = await stockList([{ itemCode: 'R-1', quantity: '100', unitCost: '90' }, ...Array.from({ length: 61 }, (_, i) => ({ itemCode: `S-${i}`, quantity: '1', unitCost: '1000' }))]);
    const view = await startInventoryCount(ann(), starting({ method: 'RANDOM', datasetId: list, asked: 62, sizeReason: 'All of them' }));
    // Every one is drawn, so the other lines are put aside by hand to leave the one of the example.
    await prisma.$transaction(async (tx) => {
        await tx.auditInventoryCountLine.deleteMany({ where: { countId: view.id, itemCode: { not: 'R-1' } } });
    });
    await count(ann(), view.id, idOf(view, 'R-1'), '99');
    expect((await results(view.id)).projection).toMatchObject({ why: null, before: { total: '-700', limit: null, verdict: null } });

    const bare = await startInventoryCount(ann(), starting({ method: 'RANDOM', datasetId: await stockList([{ itemCode: 'B1', quantity: '4' }, { itemCode: 'B2', quantity: '4' }]), asked: 2, sizeReason: 'All of them' }));
    await countAll(bare, { B1: '3', B2: '4' });
    const said = await results(bare.id);
    expect(said.projection).toMatchObject({ why: 'VALUE_MISSING', before: null });
    expect(lineOf(said, 'B1')).toMatchObject({ difference: '-1', differenceValue: null });
});

describe('a decision', () => {
    it('speaks of one difference: counted again, it is out of date and explains nothing', async () => {
        const view = await example();
        await countAll(view, COUNTED);
        const a05 = idOf(view, 'A05');
        await decide(ann(), view.id, a05, '-49.5', { code: 'MOVED_DURING_COUNT', explained: '10' });
        expect(lineOf(await results(view.id), 'A05')).toMatchObject({ decision: 'STANDS', error: '-39.5', errorValue: '-395' });
        await count(ann(), view.id, a05, '950', { again: true, knownParts: 1 });
        const later = await results(view.id);
        expect(lineOf(later, 'A05')).toMatchObject({ difference: '-40', decision: 'OUT_OF_DATE', error: '-40' });
        expect(later.open.undecided).toBe(3);
        // Whoever still sees the old difference is told, and the new decision stands beside the old one.
        expect(await refusal(decide(ann(), view.id, a05, '-49.5'))).toEqual([409, 'DIFFERENCE_CHANGED']);
        // Whoever has not seen the other decision reads it first.
        expect(await refusal(decide(boris(), view.id, a05, '-40'))).toEqual([409, 'DECISION_CHANGED']);
        const again = await decide(boris(), view.id, a05, '-40', { after: 1 });
        expect(lineOf(again, 'A05')).toMatchObject({ decision: 'STANDS', error: '-40', decisions: [{ ordinal: 1 }, { ordinal: 2, code: 'ERROR', explained: '0' }] });
    });

    it('is refused with its reason, and sent again it is one', async () => {
        const view = await example();
        await countAll(view, COUNTED);
        const [a05, a06, a03] = [idOf(view, 'A05'), idOf(view, 'A06'), idOf(view, 'A03')];
        expect(await refusal(decide(ann(), view.id, a05, '-49.5', { note: '  ' }))).toEqual([400, 'NOTE_NEEDED']);
        expect(await refusal(decide(ann(), view.id, a05, '-49.5', { code: 'OTHER', explained: '0' }))).toEqual([400, 'EXPLAINED_NEEDED']);
        expect(await refusal(decide(ann(), view.id, a05, '-49.5', { code: 'OTHER', explained: '49.500001' }))).toEqual([400, 'EXPLAINED_TOO_MUCH']);
        expect(await refusalDetails(decide(ann(), view.id, a05, '-49.5', { code: 'OTHER', explained: 'half' }))).toEqual({ reason: 'QUANTITY_INVALID', field: 'explained', why: 'NOT_A_QUANTITY' });
        expect(await refusalDetails(decide(ann(), view.id, a06, '1'))).toEqual({ reason: 'NO_DIFFERENCE', why: 'EQUAL' });
        expect(await refusal(decide(ann(), view.id, 'none', '1'))).toEqual([404, null]);
        for (const wrong of [{ code: 'ERROR', explained: '1' }, { code: 'OTHER' }, { about: '1e3' }, { about: '+1' }, { extra: 1 }, { after: undefined }, { code: 'CORRECTED_AFTER_COUNT', explained: '1' }]) {
            expect(DecideInventoryDifferenceSchema.safeParse({ lineId: a05, about: '-49.5', after: 0, code: 'ERROR', note: 'x', commandKey: randomUUID(), ...wrong }).success).toBe(false);
        }
        expect(await prisma.auditInventoryDecision.count({ where: { countId: view.id } })).toBe(0);

        // Too many can be explained as well.
        const sent = decision(a03, '6.9', { code: 'UNIT_DIFFERENCE', explained: '3*2' });
        const [one, twin] = await Promise.all([decideInventoryDifference(ann(), view.id, sent), decideInventoryDifference(ann(), view.id, sent)]);
        expect([lineOf(one, 'A03').decisions.length, lineOf(twin, 'A03').decisions.length]).toEqual([1, 1]);
        expect(lineOf(one, 'A03')).toMatchObject({ error: '0.9', decisions: [{ about: '6.9', explained: '6' }] });
        for (const other of [{ explained: '5' }, { note: 'Another' }, { code: 'OTHER' }, { lineId: a05 }]) expect(await refusal(decideInventoryDifference(ann(), view.id, { ...sent, ...other } as typeof sent))).toEqual([409, 'COMMAND_KEY_REUSED']);
        expect(await refusal(decideInventoryDifference(boris(), view.id, sent))).toEqual([409, 'COMMAND_KEY_REUSED']);
        limits.decisions = 1;
        expect(await refusal(decide(ann(), view.id, a03, '6.9', { after: 1 }))).toEqual([409, 'DECISIONS_MAX']);
    });
});

it('a decision about goods that were counted explains nothing once they could not be counted', async () => {
    const view = await example();
    await countAll(view, { ...COUNTED, A05: '0' });
    const a05 = idOf(view, 'A05');
    const explained = await decide(ann(), view.id, a05, '-990', { code: 'GOODS_IN_TRANSIT', explained: '990' });
    expect(lineOf(explained, 'A05')).toMatchObject({ decision: 'STANDS', error: '0', projected: '0' });
    await count(ann(), view.id, a05, null, { kind: 'ASKED_AGAIN', knownParts: 1 });
    await count(ann(), view.id, a05, null, { kind: 'NOT_COUNTED', round: 2, remarkCode: 'NO_ACCESS' });
    const said = await results(view.id);
    // The same 990, and this time nobody saw them.
    expect(lineOf(said, 'A05')).toMatchObject({ state: 'NOT_COUNTED', difference: '-990', decision: 'OUT_OF_DATE', error: '-990', projected: '-10000' });
    expect(said.projection.after).toMatchObject({ total: said.projection.before!.total });
    expect(said.open.notCounted).toBe(1);
});

it('one command for two lines at once is one decision, and the other line is refused by name', async () => {
    const view = await example();
    await countAll(view, COUNTED);
    for (let i = 0; i < 3; i++) {
        const sent = decision(idOf(view, 'A05'), '-49.5', { after: i });
        const answers = await Promise.all([sent, { ...sent, lineId: idOf(view, 'A03'), about: '6.9', after: 0 }].map((one) => refusal(decideInventoryDifference(ann(), view.id, one))));
        expect(answers.filter((answer) => answer === null)).toHaveLength(1);
        expect(answers.find((answer) => answer !== null)).toEqual([409, 'COMMAND_KEY_REUSED']);
        await prisma.auditInventoryDecision.deleteMany({ where: { countId: view.id, countLineId: idOf(view, 'A03') } });
        const [{ decisions }] = [lineOf(await results(view.id), 'A05')];
        if (decisions.length <= i) await decide(ann(), view.id, idOf(view, 'A05'), '-49.5', { after: i });
    }
});

it('two who decide or conclude on the same page at once: the second reads the first', async () => {
    const view = await example();
    await countAll(view, COUNTED);
    const twice = (work: (ctx: RequestContext) => Promise<unknown>) => Promise.all([refusal(work(ann())), refusal(work(boris()))]);
    const decided = await twice((ctx) => decide(ctx, view.id, idOf(view, 'A05'), '-49.5'));
    expect(decided.filter((answer) => answer !== null)).toEqual([[409, 'DECISION_CHANGED']]);
    const read = await results(view.id);
    const concluded = await twice((ctx) => conclude(ctx, view.id, read));
    expect(concluded.filter((answer) => answer !== null)).toEqual([[409, 'CONCLUSION_CHANGED']]);
    expect(await results(view.id)).toMatchObject({ lastSignOff: 1, conclusions: [{ ordinal: 1 }] });
});

it('a shortage that goes by another number or another check is said: how many, beside the figures and in what a conclusion stands on', async () => {
    const view = await example();
    await countAll(view, { ...COUNTED, A09: '0' });
    const a09 = idOf(view, 'A09');
    await count(ann(), view.id, a09, '700', { kind: 'CHECKED_OTHERWISE', remarkCode: 'CONFIRMED_BY_HOLDER', knownParts: 1, replacesEntryId: lineOf(await results(view.id), 'A09').entries[0]!.id });
    await add(ann(), view.id, { code: 'A01', counted: { typed: '100', countedOn: DAY } });
    const said = await results(view.id);
    expect(said.projection.lines).toMatchObject({ all: 5, checkedOtherwise: 1, saidOtherwise: 1 });
    expect(lineOf(said, 'A09')).toMatchObject({ checkedOtherwise: true, saidOtherwise: true, difference: '0' });
    // What nobody drew is in no figure, and is added up apart.
    expect(said.byHand).toEqual({ errors: 1, withoutValue: 0, tooHigh: '-200', tooLow: '0' });
    expect(said.projection.after).toMatchObject({ total: '-950' });
});

it('one item in two places: the corrected day of one place says nothing of the other, in the register, the item and the results', async () => {
    const list = await stockList(['Main', 'Shop'].map((warehouse) => ({ itemCode: 'T-1', quantity: '10', unitCost: '5', warehouse })));
    const view = await startInventoryCount(ann(), starting({ method: 'VALUE', datasetId: list, tolerable: '3', certainty: 95 }));
    expect(view.lines.map((line) => line.place).sort()).toEqual(['Main', 'Shop']);
    const lineIn = (name: string) => view.lines.find((line) => line.place === name)!.id;
    await count(ann(), view.id, lineIn('Main'), '10', { countedOn: '2026-01-15' });
    await count(ann(), view.id, lineIn('Shop'), '10', { countedOn: '2026-01-15' });
    await place(ann(), view.id, { place: 'Shop', correctDay: { countedOn: '2026-01-01', countMoment: 'START_OF_DAY' } });
    const why = { Main: 'COUNT_NEEDS_COMPARISON', Shop: null };
    expect(Object.fromEntries((await results(view.id)).lines.map((line) => [line.place, line.why]))).toEqual(why);
    const item = await getInventoryItem(ann(), { datasetId: list, code: 'T-1' });
    expect(Object.fromEntries(item.counts[0]!.lines.map((line) => [line.place, line.why]))).toEqual(why);
    const { items } = await listInventoryItems(ann(), { datasetId: list, order: 'code' } as Parameters<typeof listInventoryItems>[1]);
    expect(items.map(({ tested }) => tested)).toEqual(['NOT_COMPARED']);
});

it('the results name the other draws from the list and what they found, set aside or not', async () => {
    const first = await example();
    await countAll(first, COUNTED);
    await decide(ann(), first.id, idOf(first, 'A05'), '-49.5', { code: 'GOODS_IN_TRANSIT', explained: '49.5' });
    await setInventoryCountAside(ann(), first.id, SetInventoryCountAsideSchema.parse({ setAside: { code: 'WRONG_SETTINGS', note: 'Too few lines' }, expectedVersion: 1 }));
    const second = await startInventoryCount(ann(), starting({ method: 'VALUE', datasetId: first.list!.datasetId, tolerable: '20000', certainty: 95, redrawReason: 'Not enough' }));
    expect((await results(second.id)).otherDraws).toEqual([
        { id: first.id, number: 1, label: 'Year end', setAside: { code: 'WRONG_SETTINGS', note: 'Too few lines' }, lines: { all: 5, answered: 5, errors: 2 }, currency: 'EUR', certainty: 95, tolerable: '30000', figures: (await results(first.id)).projection.after },
    ]);
    expect((await results(first.id)).otherDraws).toMatchObject([{ number: 2, setAside: null, lines: { answered: 0, errors: 0 }, figures: null }]);
});

describe('a conclusion and its review', () => {
    it('keeps the figures it was given on, and says what was recorded after it', async () => {
        const view = await example();
        await countAll(view, COUNTED);
        const before = await results(view.id);
        const given = await conclude(ann(), view.id, before);
        const figures = { why: null, said: { total: '-950', tooHigh: '-1150', tooLow: '200', errors: 3, limit: '31525', verdict: 'NOT_ENOUGH' }, open: before.open, records: { lines: 5, entries: 5, places: 0, decisions: 0 } };
        expect(given).toMatchObject({ conclusions: [{ figures, rulesChanged: false }], since: null, evidenceSince: { attached: 0, takenOff: 0 } });
        const { attachments: [letter] } = await attachInventoryEvidence(ann(), view.id, { evidenceId: (await evidenceOf(A)).id, entryId: null });
        // Evidence is no number: it is said, and the conclusion stands.
        expect(await results(view.id)).toMatchObject({ conclusionOutOfDate: false, evidenceSince: { attached: 1, takenOff: 0 } });
        const again = await conclude(ann(), view.id, await results(view.id));
        expect(again.evidenceSince).toEqual({ attached: 0, takenOff: 0 });
        await detachInventoryEvidence(boris(), view.id, letter!.id);
        expect(await results(view.id)).toMatchObject({ conclusionOutOfDate: false, evidenceSince: { attached: 0, takenOff: 1 } });

        await count(boris(), view.id, idOf(view, 'A05'), '950', { again: true, knownParts: 1 });
        await decide(ann(), view.id, idOf(view, 'A03'), '6.9');
        await add(ann(), view.id, { name: 'A box', counted: { typed: '3', countedOn: DAY } });
        await place(ann(), view.id, {});
        const a05 = { lineId: idOf(view, 'A05'), name: 'Name of A05' };
        const said = await results(view.id);
        const box = said.lines.find(({ name }) => name === 'A box')!;
        expect(said).toMatchObject({
            conclusionOutOfDate: true,
            since: { lines: [{ lineId: box.id, name: 'A box' }], numbers: [{ lineId: box.id }, a05], decisions: [{ lineId: idOf(view, 'A03') }], places: [''] },
        });
        // What it was given on stays as it was.
        expect(said.conclusions[0]!.figures.said).toEqual(figures.said);
        const { Summary: summary } = await sheetsIn((await exportInventoryCount(ann(), view.id, 'en')).bytes);
        expect(summary!.filter(([what]) => what === 'Recorded after the last conclusion').map(([, value]) => value)).toEqual(['number: A box', 'number: Name of A05', 'decision: Name of A03', 'line added: A box', 'record of a place: No place given']);
    });

    it('a new version of the rules makes no conclusion old, and is said beside it', async () => {
        const view = await example();
        await countAll(view, COUNTED);
        await conclude(ann(), view.id, await results(view.id));
        limits.version = 3;
        expect(await results(view.id)).toMatchObject({ conclusionOutOfDate: false, conclusions: [{ rulesChanged: true, figures: { said: { limit: '31525' } } }] });
    });

    it('is given on what was read, reviewed by another person, and grows old with the first change', async () => {
        const view = await example();
        const { A09, ...first } = COUNTED;
        await countAll(view, first);
        const early = await results(view.id);
        await countAll(view, { A09 });
        expect(await refusal(conclude(ann(), view.id, early))).toEqual([409, 'RESULTS_CHANGED']);
        expect(await refusal(review(manager(), view.id, 1))).toEqual([409, 'NOT_CONCLUDED']);
        const read = await results(view.id);
        expect(await refusal(conclude(ann(), view.id, read, ' '))).toEqual([400, 'CONCLUSION_NEEDED']);
        const given = await conclude(ann(), view.id, read, 'Count more in spring');
        expect(given).toMatchObject({ conclusions: [{ ordinal: 1, text: 'Count more in spring', by: { name: 'Ann Auditor' }, review: null }], conclusionOutOfDate: false, can: { review: false }, count: { conclusion: { outOfDate: false, reviewed: null } } });
        expect(given.standsOn).toBe(read.standsOn);

        // Not oneself, and not without the standing.
        expect(await refusal(review(ann(), view.id, 1))).toEqual([403, 'OWN_CONCLUSION']);
        expect(await refusal(review(boris(), view.id, 1))).toEqual([403, 'NOT_REVIEWER']);
        expect((await results(view.id, manager())).can.review).toBe(true);
        const reviewed = await review(manager(), view.id, 1);
        expect(reviewed).toMatchObject({ conclusions: [{ review: { by: { name: 'Борис Преброител' } } }], can: { review: false }, count: { conclusion: { reviewed: { by: { id: world.people.boris } } } } });
        expect(await refusal(review(manager(), view.id, 1))).toEqual([409, 'ALREADY_REVIEWED']);

        // Each kind of record makes it old: a number, a decision, a place.
        const old = async () => (await results(view.id)).conclusionOutOfDate;
        await decide(ann(), view.id, idOf(view, 'A05'), '-49.5');
        expect(await old()).toBe(true);
        expect((await listInventoryCounts(ann(), { auditId: at[A]!.audit })).counts[0]!.conclusion).toMatchObject({ outOfDate: true });
        const second = await conclude(manager(), view.id, await results(view.id), 'Enough after all');
        expect(second).toMatchObject({ conclusions: [{ ordinal: 3, text: 'Enough after all', review: null }, { ordinal: 1, review: { by: { id: world.people.boris } } }], conclusionOutOfDate: false });
        expect(await refusal(review(ann(), view.id, 1))).toEqual([409, 'CONCLUSION_CHANGED']);
        await place(ann(), view.id, {});
        expect(await old()).toBe(true);
        expect(await refusal(review(ann(), view.id, 3))).toEqual([409, 'CONCLUSION_OUT_OF_DATE']);
    });

    it('sent again is one, and with another text it is refused', async () => {
        const view = await example();
        const { standsOn } = await results(view.id);
        // Nothing is counted yet: it can be concluded all the same, and it says so.
        const sent = ConcludeInventoryCountSchema.parse({ conclusion: 'The store was shut', standsOn, after: 0, commandKey: randomUUID() });
        const [one, twin] = await Promise.all([concludeInventoryCount(ann(), view.id, sent), concludeInventoryCount(ann(), view.id, sent)]);
        expect([one.conclusions.length, twin.conclusions.length, one.open.toCount]).toEqual([1, 1, 5]);
        // Also after something was added.
        await count(ann(), view.id, idOf(view, 'A05'), '1');
        expect((await concludeInventoryCount(ann(), view.id, sent)).conclusionOutOfDate).toBe(true);
        expect(await refusal(concludeInventoryCount(ann(), view.id, { ...sent, conclusion: 'Another' }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        await conclude(ann(), view.id, await results(view.id));
        const reviewing = ReviewInventoryCountSchema.parse({ conclusion: 2, commandKey: randomUUID() });
        const reviews = await Promise.all([reviewInventoryCount(manager(), view.id, reviewing), reviewInventoryCount(manager(), view.id, reviewing)]);
        expect(reviews.map(({ conclusions }) => conclusions[0]!.review !== null)).toEqual([true, true]);
        expect(await refusal(reviewInventoryCount(manager(), view.id, { ...reviewing, conclusion: 1 }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        expect(await refusal(concludeInventoryCount(manager(), view.id, { ...sent, commandKey: reviewing.commandKey }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        expect(await prisma.auditInventorySignOff.count({ where: { countId: view.id } })).toBe(3);
        limits.signOffs = 3;
        expect(await refusal(conclude(ann(), view.id, await results(view.id)))).toEqual([409, 'SIGN_OFFS_MAX']);
    });

    it('a number that comes while somebody concludes is under the conclusion or refuses it', async () => {
        const view = await example();
        for (let i = 0; i < 6; i++) {
            const read = await results(view.id);
            const [concluded, counted] = await Promise.all([refusal(conclude(ann(), view.id, read)), refusal(count(boris(), view.id, idOf(view, 'A05'), String(i), { knownParts: 99 }))]);
            expect(counted).toBeNull();
            expect([null, 'RESULTS_CHANGED']).toContain(concluded && concluded[1]);
            const after = await results(view.id);
            // Whichever came first, the conclusion never passes for one given on the later number.
            if (concluded === null) expect(after.conclusionOutOfDate).toBe(true);
        }
    });

    it('is missing for good when the audit is completed; everything is read and exported, and nothing recorded', async () => {
        const [one, two] = [await example(), await startInventoryCount(ann(), starting({ method: 'NO_LIST' }))];
        await countAll(one, COUNTED);
        const aside = await startInventoryCount(ann(), starting({ method: 'NO_LIST' }));
        await setInventoryCountAside(ann(), aside.id, SetInventoryCountAsideSchema.parse({ setAside: { code: 'COUNT_CANCELLED' }, expectedVersion: 1 }));
        const counts = async () => (await getInventoryReadiness(ann(), { auditId: at[A]!.audit })).counts;
        expect(await counts()).toEqual({ all: 2, withoutConclusion: 2, conclusionOutOfDate: 0, notReviewed: 0 });
        const read = await conclude(ann(), one.id, await results(one.id));
        expect(await counts()).toEqual({ all: 2, withoutConclusion: 1, conclusionOutOfDate: 0, notReviewed: 1 });
        await review(manager(), one.id, 1);
        expect(await counts()).toEqual({ all: 2, withoutConclusion: 1, conclusionOutOfDate: 0, notReviewed: 0 });
        const evidence = await evidenceOf(A);
        const attached = await attachInventoryEvidence(ann(), one.id, AttachInventoryEvidenceSchema.parse({ evidenceId: evidence.id }));
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } });

        expect(await counts()).toMatchObject({ all: 2, withoutConclusion: 1 });
        const closed = await results(one.id);
        expect(closed).toMatchObject({ closed: true, can: { record: false, review: false, export: true }, projection: { before: { total: '-950' } } });
        expect(closed.lines.some(({ canDecide }) => canDecide)).toBe(false);
        for (const act of [
            decide(ann(), one.id, idOf(one, 'A05'), '-49.5'), conclude(ann(), one.id, read), review(manager(), one.id, 1),
            attachInventoryEvidence(ann(), one.id, { evidenceId: evidence.id, entryId: closed.lines[0]!.entries[0]!.id }), detachInventoryEvidence(ann(), one.id, attached.attachments[0]!.id),
        ]) {
            expect(await refusal(act)).toEqual([409, 'AUDIT_CLOSED']);
        }
        expect((await exportInventoryCount(ann(), one.id, 'en')).fileName).toBe('test-count-1.xlsx');
        // One set aside takes nothing either, and can still be exported.
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'IN_PROGRESS' } });
        expect(await refusal(conclude(ann(), aside.id, await results(aside.id)))).toEqual([409, 'COUNT_SET_ASIDE']);
        expect((await exportInventoryCount(ann(), aside.id, 'bg')).bytes.length).toBeGreaterThan(1_000);
        expect(two.number).toBe(2);
    });
});

/** An Evidence record with a file, as the evidence upload leaves one. */
async function evidenceOf(tenantId: string): Promise<{ id: string; fileId: string }> {
    const file = await prisma.fileRecord.create({ data: { tenantId, pathKey: `tenants/${tenantId}/${randomUUID()}`, originalName: 'sheet.pdf', mimeType: 'application/pdf', sizeBytes: 10, sha256: 'b'.repeat(64), status: 'STORED', uploadedByUserId: world.people.ann } });
    const { id } = await prisma.evidence.create({ data: { tenantId, type: 'FILE', title: 'Signed sheet', fileRecordId: file.id, fileName: 'sheet.pdf' } });
    return { id, fileId: file.id };
}

it('the register and an item say what the counts that stand found, by the same rules', async () => {
    const view = await example();
    const { datasetId } = view.list!;
    const said = async (codes: string[]) => {
        const { items } = await listInventoryItems(ann(), { datasetId, order: 'code' } as Parameters<typeof listInventoryItems>[1]);
        return codes.map((code) => items.find((item) => item.code === code)!.tested);
    };
    expect(await said(['A01', 'A05', 'A06'])).toEqual([null, 'TO_COUNT', 'TO_COUNT']);
    await countAll(view, { A05: '940.5', A06: '1400', A09: '700' }, { A09: { countedOn: '2026-01-15' } });
    await decide(ann(), view.id, idOf(view, 'A05'), '-49.5');
    expect(await said(['A05', 'A06', 'A09'])).toEqual(['DIFFERENCE', 'NO_DIFFERENCE', 'NOT_COMPARED']);
    // A part of it explained leaves a difference; all of it does not.
    await decide(ann(), view.id, idOf(view, 'A05'), '-49.5', { after: 1, code: 'OTHER', explained: '20' });
    expect(await said(['A05'])).toEqual(['DIFFERENCE']);
    await decide(ann(), view.id, idOf(view, 'A05'), '-49.5', { after: 2, code: 'OTHER', explained: '49.5' });
    expect(await said(['A05'])).toEqual(['EXPLAINED']);
    await decide(ann(), view.id, idOf(view, 'A05'), '-49.5', { after: 3 });
    const { counts } = await getInventoryItem(boris(), { datasetId, code: 'A05' });
    expect(counts).toEqual([
        { id: view.id, number: 1, label: 'Year end', setAside: false, currency: 'EUR', lines: [{ place: '', unit: 'pcs', bookQuantity: '990', state: 'COUNTED', counted: '940.5', why: null, difference: '-49.5', differenceValue: '-495', error: '-49.5', decision: 'ERROR' }] },
    ]);
    // The record of the place corrects the day, here as in the results.
    await place(ann(), view.id, { correctDay: { countedOn: '2026-01-01', countMoment: 'START_OF_DAY' } });
    expect(await said(['A09'])).toEqual(['NO_DIFFERENCE']);
    await setInventoryCountAside(ann(), view.id, SetInventoryCountAsideSchema.parse({ setAside: { code: 'WRONG_LIST' }, expectedVersion: 1 }));
    expect(await said(['A05'])).toEqual([null]);
    expect((await getInventoryItem(ann(), { datasetId, code: 'A05' })).counts).toMatchObject([{ setAside: true, lines: [{ difference: '-49.5' }] }]);
});

describe('evidence', () => {
    describe('too large for one request', () => {
        const root = `/tmp/count-evidence-${randomUUID().slice(0, 8)}`;
        let store: TestStore;
        beforeAll(async () => { store = await openTestStore('local', root); });
        afterAll(async () => {
            await prisma.storedUpload.deleteMany({ where: { tenantId: { in: world.tenants } } });
            await store.close();
        });
        const sent = async (ctx: RequestContext, countId: string, details: object = {}) => {
            const bytes = freshBytes(1000);
            const upload = await startUpload(ctx, bytes, { purpose: 'INVENTORY_COUNT_EVIDENCE', targetId: countId, details });
            await sendParts(ctx, upload, bytes);
            await completeStoredUpload(ctx, STAFF_UPLOADS, upload.id);
            return upload.id;
        };
        const finish = (uploadId: string) => finishStoredUpload({ tenantId: A, uploadId });

        it('comes in pieces and is attached as it is recorded, or not at all', async () => {
            await prisma.tenantMembership.createMany({ data: (['ann', 'boris'] as const).map((who) => ({ tenantId: A, userId: world.people[who], role: 'ADMIN' as const, status: 'ACTIVE' as const })), skipDuplicates: true });
            const view = await example();
            await countAll(view, { A05: '1' });
            const entryId = lineOf(await results(view.id), 'A05').entries[0]!.id;
            expect(await finish(await sent(ann(), view.id, { entryId }))).toEqual({ outcome: 'DONE' });
            const { attachments } = await results(view.id);
            expect(attachments).toMatchObject([{ entryId, evidence: { title: 'report.pdf', file: { name: 'report.pdf' }, deleted: false }, by: { id: world.people.ann } }]);

            const evidence = () => prisma.evidence.count({ where: { tenantId: A } });
            const before = await evidence();
            expect(await refusal(sent(ann(), 'none'))).toEqual([404, null]);
            expect(await refusal(sent(ann(), view.id, { entryId: 'none' }))).toEqual([404, null]);
            expect(await refusal(sent(ctxOf(B), view.id))).toEqual([404, null]);
            expect(await refusal(sent(ctxOf(COMPLIANCE), view.id))).toEqual([403, 'NOT_IN_EDITION']);
            expect(await refusal(sent(ctxOf(A, Role.READER), view.id))).toEqual([403, expect.anything()]);
            // The count was set aside while the file was on its way.
            const late = await sent(ann(), view.id);
            await setInventoryCountAside(ann(), view.id, SetInventoryCountAsideSchema.parse({ setAside: { code: 'WRONG_LIST' }, expectedVersion: 1 }));
            await finish(late);
            expect(await prisma.storedUpload.findUniqueOrThrow({ where: { id: late } })).toMatchObject({ status: 'FAILED' });
            expect([await evidence(), (await results(view.id)).attachments.length]).toEqual([before, 1]);
        });
    });

    it('is attached to the count or to one number, once, and taken off again', async () => {
        const view = await example();
        await countAll(view, { A05: '1' });
        const [mine, elsewhere] = [await evidenceOf(A), await evidenceOf(B)];
        const attach = (more: object = {}, ctx = ann()) => attachInventoryEvidence(ctx, view.id, AttachInventoryEvidenceSchema.parse({ evidenceId: mine.id, ...more }));
        const before = await results(view.id);
        const [first, twin] = await Promise.all([attach(), attach({}, boris())]);
        expect([first.attachments.length, twin.attachments.length]).toEqual([1, 1]);
        const entryId = lineOf(before, 'A05').entries[0]!.id;
        const both = await attach({ entryId });
        expect(both.attachments).toEqual([
            { id: expect.any(String), entryId: null, evidence: { id: mine.id, title: 'Signed sheet', file: { fileId: mine.fileId, name: 'sheet.pdf' }, deleted: false }, by: expect.objectContaining({ id: expect.any(String) }), at: expect.any(String), takenOff: null },
            expect.objectContaining({ entryId }),
        ]);
        // It changes no number, so no conclusion grows old by it.
        expect(both.standsOn).toBe(before.standsOn);

        expect(await refusal(attach({ evidenceId: elsewhere.id }))).toEqual([404, null]);
        expect(await refusal(attach({ entryId: 'none' }))).toEqual([404, null]);
        const own = ann();
        const blind = { ...own, appPermissions: { ...own.appPermissions, evidence: { ...own.appPermissions.evidence, view: false } } };
        expect(await refusal(attach({}, blind))).toEqual([403, null]);
        expect((await results(view.id, blind)).attachments.map(({ evidence }) => evidence)).toEqual([null, null]);
        limits.attachments = 2;
        const other = await evidenceOf(A);
        expect(await refusal(attach({ evidenceId: other.id }))).toEqual([409, 'ATTACHMENTS_MAX']);

        // Whoever may only read a file that belongs to something reads this one; taken off, no longer.
        const auditor = ctxOf(A, Role.AUDITOR, { userId: world.people.boris });
        jest.spyOn(getProviderByName('local'), 'readStream').mockImplementation(() => Readable.from('sheet'));
        const reading = () => downloadEvidenceFile(auditor, mine.fileId).then(() => 'read', (err: Error) => err.message);
        expect(await reading()).toBe('read');
        for (const { id } of both.attachments) await detachInventoryEvidence(boris(), view.id, id);
        expect(await reading()).toMatch(/linked to a control/);
        // The record of it stays, with who and when, and counts towards what a count holds.
        expect((await results(view.id)).attachments).toMatchObject([{ entryId: null, takenOff: { by: { id: world.people.boris }, at: expect.any(String) } }, { entryId, takenOff: { by: { id: world.people.boris } } }]);
        expect(await refusal(attach())).toEqual([409, 'ATTACHMENTS_MAX']);
        limits.attachments = 3;
        expect((await attach()).attachments.map(({ takenOff }) => takenOff === null)).toEqual([false, false, true]);
        expect(await refusal(detachInventoryEvidence(ann(), view.id, both.attachments[0]!.id))).toEqual([404, null]);
        expect(await prisma.evidence.count({ where: { id: mine.id } })).toBe(1);
    });

    it('that is deleted says so, and purged it is gone', async () => {
        const view = await example();
        const { id } = await evidenceOf(A);
        await attachInventoryEvidence(ann(), view.id, { evidenceId: id, entryId: null });
        await prisma.evidence.update({ where: { id }, data: { deletedAt: new Date() } });
        expect((await results(view.id)).attachments).toMatchObject([{ evidence: { id, deleted: true } }]);
        await prisma.$executeRaw`DELETE FROM "Evidence" WHERE "id" = ${id}`;
        expect((await results(view.id)).attachments).toEqual([]);
    });
});

/** Each sheet as rows of cells: a number as a number, a text as its text. */
async function sheetsIn(bytes: Uint8Array): Promise<Record<string, Array<Array<string | number | null>>>> {
    const zip = await JSZip.loadAsync(bytes);
    const names = [...(await zip.file('xl/workbook.xml')!.async('string')).matchAll(/<sheet name="([^"]+)"/g)].map((match) => match[1]!);
    const read = await Promise.all(names.map(async (name, i) => {
        const xml = await zip.file(`xl/worksheets/sheet${i + 1}.xml`)!.async('string');
        // Nothing runs: no formula, and every text is one.
        expect(xml.match(/<f[ >]/g)).toBeNull();
        const rows = [...xml.matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)].map((row) =>
            [...row[1]!.matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map(({ 1: inside }) => {
                if (inside === undefined) return null;
                const number = /^<v>(.*)<\/v>$/.exec(inside);
                return number ? Number(number[1]) : [...inside.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g)].map((text) => text[1]!).join('').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
            }),
        );
        return [name, rows] as const;
    }));
    return Object.fromEntries(read);
}

describe('the Excel file', () => {
    it('has the record, the lines, every number, every decision and every draw', async () => {
        const view = await example();
        await countAll(view, COUNTED, { A05: { note: '=1+1', spot: '+back' } });
        await count(boris(), view.id, idOf(view, 'A03'), '351.9', { knownParts: 1, again: true });
        await add(ann(), view.id, { name: '=cmd|calc', place: '', counted: { typed: '2*3', countedOn: DAY } });
        await decide(ann(), view.id, idOf(view, 'A05'), '-49.5', { code: 'GOODS_IN_TRANSIT', explained: '49.5', note: '@invoice 17' });
        const memo = (record: object) => place(ann(), view.id, record);
        await memo({ lastReceiptNo: 'R-17', attendedByNames: 'Vera', memo: [{ question: 'ORDER_AND_COMMISSION', answer: 'YES', note: 'Order 5' }] });
        await conclude(ann(), view.id, await results(view.id), 'Too early');
        await memo({ after: 1, lastReceiptNo: 'R-18', correctDay: { countedOn: '2026-01-01', countMoment: 'START_OF_DAY' } });
        await conclude(ann(), view.id, await results(view.id), 'Count more in spring');
        await review(manager(), view.id, 2);
        const papers = (await evidenceOf(A)).id;
        const { attachments: [toTakeOff] } = await attachInventoryEvidence(ann(), view.id, { evidenceId: papers, entryId: lineOf(await results(view.id), 'A05').entries[0]!.id });
        await detachInventoryEvidence(ann(), view.id, toTakeOff!.id);
        await attachInventoryEvidence(ann(), view.id, { evidenceId: papers, entryId: null });

        const { bytes } = await exportInventoryCount(boris(), view.id, 'en');
        const { Summary: record, Lines: lines, Entries: entries, Decisions: decisions, Places: places, Conclusions: conclusions, Evidence: evidence, Draws: draws, ...none } = await sheetsIn(bytes);
        expect(none).toEqual({});
        const said = new Map(record!.map(([what, value]) => [what, value]));
        expect(Object.fromEntries([...said].filter(([what]) => !/^To draw it again|^Drawn by|^This file|^SHA-256|^Concluded by|^Reviewed by/.test(String(what))))).toEqual({
            What: 'Value', Client: `${A} Ltd`, 'Audit firm': expect.stringMatching(/-firm$/), Audit: 'FY2025', 'Test count': '1. Year end', State: 'In use', 'Counted on': '2025-12-31, at the end of the day',
            'The client’s file': 'stock.csv', 'Stock list': 'Stock', 'Day of the list': DAY, Currency: 'EUR', 'What is drawn': 'An item, in the order of the file', 'Place chosen': 'All places',
            Method: 'Sample by value', 'Version of the method': 2, 'Tolerable misstatement': 30_000, 'How sure to be, in percent': 95, 'Factor for no errors': 3, 'Items drawn from': 10, 'Their value': 70_000,
            'Left out: Quantity zero or below': 1, 'Left out: No value, or not on every row': 1, 'Left out: Value zero or below': 1, 'Its value': 0,
            'Round 1: drawn from': 70_000, 'Round 1: step': 10_000, 'Round 1: items taken for certain': 2, 'Round 1: their value': 40_000,
            'Step of the draw (J)': 10_000, Seed: view.draw!.seed, 'Draws from this list in the audit': 1,
            'Lines still to count': 0, 'Differences without a decision': 2, 'Goods found that the list does not have there': 1, 'What the sample is about': expect.stringContaining('Quantity zero or below: 1 item, -350.00 EUR'), 'Lines of the sample checked another way and not counted': 0, 'Lines of the sample that had another number before': 0, 'Lines that could not be counted, taken as nothing there': 0, 'How to read the amounts below': 'Minus: the books are too high. Plus: the books are too low.',
            'Projected misstatement, before decisions': -950, 'Books too high, before decisions': -1_150, 'Books too low, before decisions': 200, 'Of it, in what was taken for certain, before decisions': -650,
            'Upper limit of what the books are too high by, before decisions': 31_525, 'Upper limit: with no errors, before decisions': 30_000, 'Upper limit: for the errors found, before decisions': 875, 'Upper limit: in what was taken for certain, before decisions': 650, 'Upper limit: value of what was not drawn from, before decisions': 0,
            'What the sample says, before decisions': 'The sample is not enough: the upper limit, 31,525.00 EUR, is above the tolerable misstatement, 30,000.00 EUR.',
            'Projected misstatement, after decisions': -450, 'Books too high, after decisions': -650, 'Books too low, after decisions': 200, 'Of it, in what was taken for certain, after decisions': -650,
            'Upper limit of what the books are too high by, after decisions': 30_650, 'Upper limit: with no errors, after decisions': 30_000, 'Upper limit: for the errors found, after decisions': 0, 'Upper limit: in what was taken for certain, after decisions': 650, 'Upper limit: value of what was not drawn from, after decisions': 0,
            'What the sample says, after decisions': 'The sample is not enough: the upper limit, 30,650.00 EUR, is above the tolerable misstatement, 30,000.00 EUR.',
            Conclusion: 'Count more in spring', 'Given before the last change': 'No', 'Every conclusion and review is on its own sheet': 2,
        });
        expect([said.get('SHA-256 of the file'), said.get('SHA-256 of the imported rows')]).toEqual([view.draw!.file!.sha256, view.list!.contentHash]);
        expect(said.get('Reviewed by')).toMatch(/^Борис Преброител, \d{4}-\d\d-\d\d \d\d:\d\d UTC$/);
        expect([...said.keys()].filter((what) => String(what).startsWith('To draw it again')).length).toBeGreaterThan(4);

        const column = (sheet: Array<Array<string | number | null>>, name: string) => sheet.slice(1).map((row) => row[sheet[0]!.indexOf(name)]);
        expect(column(lines!, 'Code')).toEqual(['A02', 'A03', 'A05', 'A06', 'A09', null]);
        expect(column(lines!, 'Name').at(-1)).toBe('=cmd|calc');
        expect(column(lines!, 'Running total')).toEqual([null, 4_650, 15_350, null, 28_000, null]);
        expect(column(lines!, 'Point that drew it')).toEqual([null, 4_321, 14_321, null, 24_321, null]);
        expect(column(lines!, 'First row in the file')).toEqual([3, 4, 6, 7, 10, null]);
        expect(column(lines!, 'Error in quantity')).toEqual([-32.5, 6.9, 0, 0, 0, null]);
        expect(column(lines!, 'Projected')).toEqual([-650, 200, 0, 0, 0, null]);
        expect(column(entries!, 'Counts')).toEqual(['Yes', 'No', 'Yes', 'Yes', 'Yes', 'Yes', 'Yes']);
        expect(column(entries!, 'Typed as').at(-1)).toBe('2*3');
        expect([column(entries!, 'Note')[3], column(entries!, 'Where exactly')[3]]).toEqual(['=1+1', '+back']);
        expect(decisions!.slice(1).map((row) => row.slice(0, 9))).toEqual([['A05', 'Name of A05', 'No place given', 1, -49.5, 'Goods on the way', -49.5, '@invoice 17', 'Yes']]);
        expect(column(draws!, 'Test count')).toEqual([1]);
        expect([column(draws!, 'Lines drawn'), column(draws!, 'Lines with an answer'), column(draws!, 'Lines with an error')]).toEqual([[5], [5], [2]]);
        expect(places).toHaveLength(3);
        expect([column(places!, 'Last receipt document'), column(places!, 'There for the client'), column(places!, 'Day corrected to')]).toEqual([['R-17', 'R-18'], ['Vera', null], [null, '2026-01-01, at the start of the day']]);
        expect(column(places!, 'Did the client issue a written order and name a commission?')).toEqual(['Yes. Order 5', null]);
        expect([column(conclusions!, 'Conclusion'), column(conclusions!, 'Now'), column(conclusions!, 'Reviewed by')]).toEqual([['Too early', 'Count more in spring'], ['A later one replaced it', 'The last one'], [null, 'Борис Преброител']]);
        expect(String(column(conclusions!, 'What the results said then')[1])).toContain('30,650.00 EUR');
        expect([column(evidence!, 'Evidence'), column(evidence!, 'File'), column(evidence!, 'Belongs to'), column(evidence!, 'Its number'), column(evidence!, 'Taken off by')]).toEqual([['Signed sheet', 'Signed sheet'], ['sheet.pdf', 'sheet.pdf'], ['Name of A05', 'The whole count'], [1, null], ['Ann Auditor', null]]);
    });

    it('keeps every digit: what a spreadsheet would change is text', async () => {
        expect(['12.5', '-0.000001', '999999999999999', '-99999999999.9999', '9999999999999999', '123456789012.3456', '-0.1234567890123456', '0', null].map(amountCell)).toEqual([12.5, -0.000001, 999999999999999, -99999999999.9999, '9999999999999999', '123456789012.3456', '-0.1234567890123456', 0, null]);
        const view = await startInventoryCount(ann(), starting({ method: 'RANDOM', datasetId: await stockList([{ itemCode: '=1+1', quantity: '123456789012.345678', unitCost: '1' }]), asked: 1, sizeReason: 'All' }));
        await count(ann(), view.id, view.lines[0]!.id, '123456789012.345677');
        const { Редове: lines } = await sheetsIn((await exportInventoryCount(ann(), view.id, 'bg')).bytes);
        const row = Object.fromEntries(lines![0]!.map((name, i) => [name, lines![1]![i]]));
        expect(row).toMatchObject({ Код: '=1+1', 'Количество по счетоводни данни': '123456789012.345678', 'Преброено, на клиента': '123456789012.345677', 'Разлика в количеството': -0.000001 });
    });

    it('in either language has a word for everything', async () => {
        const view = await example();
        await countAll(view, { A02: '1267.5', A03: '1', A06: '1', A09: '1' });
        await count(ann(), view.id, idOf(view, 'A05'), null, { kind: 'NOT_COUNTED', remarkCode: 'NO_ACCESS' });
        const bare = await startInventoryCount(ann(), starting({ method: 'NO_LIST', places: ['Shop'] }));
        await add(ann(), bare.id, { code: 'X-1', place: 'Shop', counted: { typed: '1', countedOn: DAY } });
        for (const locale of ['en', 'bg'] as const) {
            for (const id of [view.id, bare.id]) {
                const text = JSON.stringify(await sheetsIn((await exportInventoryCount(ann(), id, locale)).bytes));
                // A key without a text is shown as its own path.
                expect(text.match(/countWorkbook|auditInventoryCount|auditDatasets|MISSING/g)).toBeNull();
            }
        }
    });
});

it('whoever counts still learns nothing of the book, of a difference, a decision or a conclusion', async () => {
    const view = await example();
    await countAll(view, COUNTED);
    await decide(ann(), view.id, idOf(view, 'A05'), '-49.5', { note: 'Word of a decision' });
    await conclude(ann(), view.id, await results(view.id), 'Word of a conclusion');
    await attachInventoryEvidence(ann(), view.id, { evidenceId: (await evidenceOf(A)).id, entryId: null });
    const sheet = await getInventoryCountSheet(boris(), view.id);
    expect(Object.keys(sheet).sort()).toEqual(['audit', 'can', 'closed', 'count', 'lines', 'placeRecords', 'places']);
    expect(Object.keys(sheet.count).sort()).toEqual(['byPlace', 'countMoment', 'countedOn', 'drawsFromList', 'id', 'label', 'method', 'number', 'setAside']);
    const a05 = idOf(view, 'A05');
    const told = [
        await refusalDetails(count(boris(), view.id, a05, '5')),
        await refusalDetails(count(boris(), view.id, a05, '5', { round: 9 })),
        await refusalDetails(add(boris(), view.id, { code: 'A05' })),
        await refusalDetails(count(boris(), view.id, a05, 'x')),
    ];
    expect(told.map((details) => Object.keys(details!).sort())).toEqual([['parts', 'reason', 'round'], ['reason'], ['lineId', 'reason', 'withdrawn'], ['field', 'reason', 'why']]);
    // His own answer neither: only that others counted.
    const answer = await count(boris(), view.id, a05, '3', { knownParts: 1 });
    const said = JSON.stringify([sheet, told, answer]).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '');
    for (const secret of ['990', '9900', '26000', '940.5', '49.5', 'Word of', 'difference', 'conclusion', 'decision', 'book', 'projection', 'standsOn', 'CERTAIN', 'DRAWN', 'Signed sheet']) {
        expect([secret, new RegExp(`(?<!\\w)${secret.replace('.', '\\.')}`).test(said)]).toEqual([secret, false]);
    }
});

it('the audit trail names no item, quantity, amount, person or word', async () => {
    const since = new Date();
    const view = await example();
    await countAll(view, COUNTED);
    await decide(ann(), view.id, idOf(view, 'A05'), '-49.5', { code: 'OTHER', explained: '40.5', note: 'Word of a decision' });
    await conclude(ann(), view.id, await results(view.id), 'Word of a conclusion');
    await review(manager(), view.id, 1);
    const { attachments } = await attachInventoryEvidence(ann(), view.id, { evidenceId: (await evidenceOf(A)).id, entryId: null });
    await detachInventoryEvidence(ann(), view.id, attachments[0]!.id);
    await exportInventoryCount(ann(), view.id, 'en');
    const rows = await prisma.auditLog.findMany({ where: { tenantId: A, createdAt: { gte: since }, entity: { startsWith: 'AuditInventory' } }, orderBy: { createdAt: 'asc' } });
    const own = rows.filter(({ action }) => !/COUNT_DRAWN|ENTRY_RECORDED/.test(action));
    expect(own.map(({ action }) => action)).toEqual(['INVENTORY_DIFFERENCE_DECIDED', 'INVENTORY_CONCLUDED', 'INVENTORY_REVIEWED', 'INVENTORY_EVIDENCE_ATTACHED', 'INVENTORY_EVIDENCE_DETACHED', 'INVENTORY_EXPORTED']);
    const said = JSON.stringify(own.map(({ details, detailsJson, diffJson }) => ({ details, detailsJson, diffJson })));
    // The short ones each on its own: an id, a hash or a time may hold one by chance.
    const holds = (text: string, secret: string) => new RegExp(`(?<!\\w)${secret.replace('.', '\\.')}(?!\\w)`).test(text);
    expect(['{"quantity":"940.5"}', '{"quantity":-940}', '{"id":"cm940x"}', '{"at":"10:00:00.940Z"}'].map((text) => holds(text, '940'))).toEqual([true, true, false, false]);
    for (const secret of ['A05', '49.5', '40.5', '940', 'Ann', '30000']) expect([secret, holds(said, secret)]).toEqual([secret, false]);
    for (const secret of ['Word of', 'Name of', 'Борис', 'Signed sheet']) expect([secret, said.includes(secret)]).toEqual([secret, false]);
    // The words are not in the clear in the database either.
    const raw = await prisma.$queryRaw<Array<{ text: string }>>`SELECT "inventoryDecisionNote" AS "text" FROM "AuditInventoryDecision" WHERE "countId" = ${view.id} UNION ALL SELECT "inventoryConclusion" FROM "AuditInventorySignOff" WHERE "countId" = ${view.id} AND "inventoryConclusion" IS NOT NULL`;
    expect(raw).toEqual([{ text: expect.stringMatching(/^v[12]:/) }, { text: expect.stringMatching(/^v[12]:/) }]);
});

it('no decision or conclusion is changed, for every role; the app\'s own takes off evidence and nothing else', async () => {
    const view = await example();
    await countAll(view, COUNTED);
    await decide(ann(), view.id, idOf(view, 'A05'), '-49.5');
    await conclude(ann(), view.id, await results(view.id));
    await attachInventoryEvidence(ann(), view.id, { evidenceId: (await evidenceOf(A)).id, entryId: null });
    const where = { countId: view.id };
    for (const data of [{ explained: '-1' }, { inventoryDecisionNote: 'x' }, { decisionCode: 'OTHER' }]) await expect(prisma.auditInventoryDecision.updateMany({ where, data })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
    for (const data of [{ inventoryConclusion: 'x' }, { standsOn: 'x' }, { figures: { said: null } }, { rulesVersion: 9 }]) await expect(prisma.auditInventorySignOff.updateMany({ where, data })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
    const off = { takenOffAt: new Date(), takenOffByUserId: world.people.ann };
    for (const data of [{ entryId: 'x' }, { ...off, attachedAt: new Date(0) }]) await expect(prisma.auditInventoryEvidence.updateMany({ where, data })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
    await expect(prisma.auditInventoryEvidence.updateMany({ where, data: { takenOffAt: new Date() } })).rejects.toThrow(/taken_off_by_somebody/);
    // Taken off is taken off: neither put back nor taken off by somebody else.
    await prisma.auditInventoryEvidence.updateMany({ where, data: off });
    for (const data of [{ takenOffAt: null, takenOffByUserId: null }, { takenOffByUserId: world.people.boris }]) await expect(prisma.auditInventoryEvidence.updateMany({ where, data })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
    // A key rotation wraps the text again, under the workspace's key or the deployment's.
    for (const version of ['v2:', 'v1:']) {
        await prisma.$executeRaw`UPDATE "AuditInventoryDecision" SET "inventoryDecisionNote" = ${version} || substr("inventoryDecisionNote", 4) WHERE "countId" = ${view.id}`;
        await prisma.$executeRaw`UPDATE "AuditInventorySignOff" SET "inventoryConclusion" = ${version} || substr("inventoryConclusion", 4) WHERE "countId" = ${view.id}`;
    }
    for (const verb of ['DELETE FROM "AuditInventoryDecision"', 'DELETE FROM "AuditInventorySignOff"', 'UPDATE "AuditInventoryDecision" SET "commandKey" = \'x\'', 'UPDATE "AuditInventorySignOff" SET "commandKey" = \'x\'', 'UPDATE "AuditInventoryEvidence" SET "entryId" = NULL', 'DELETE FROM "AuditInventoryEvidence"']) {
        await expect(runInTenantContext(ann(), (db) => db.$executeRawUnsafe(verb))).rejects.toThrow(/permission denied/);
    }
    // The last line behind the usecases.
    const decided = await prisma.auditInventoryDecision.findFirstOrThrow({ where });
    const { id: _i, ordinal: _o, commandKey: _c, ...same } = decided;
    for (const wrong of [{ explained: '-50' }, { explained: '1' }, { decisionCode: 'OTHER' }, { explained: '-1' }, { about: '0' }, { source: 'RESULT' }, { countLineId: null }]) {
        await expect(prisma.auditInventoryDecision.create({ data: { ...same, ordinal: 9, commandKey: randomUUID(), ...wrong } })).rejects.toThrow(/AuditInventoryDecision_/);
    }
    const signed = await prisma.auditInventorySignOff.findFirstOrThrow({ where });
    const { id: _s, ordinal: _n, commandKey: _k, ...given } = signed;
    for (const wrong of [{ inventoryConclusion: null }, { step: 'REVIEWED' }, { step: 'REVIEWED', inventoryConclusion: null }, { step: 'REVIEWED', inventoryConclusion: null, figures: Prisma.DbNull, reviewedByUserId: given.concludedByUserId }, { source: 'RUN' }, { figures: Prisma.DbNull }, { rulesVersion: 0 }]) {
        await expect(prisma.auditInventorySignOff.create({ data: { ...given, figures: given.figures as Prisma.InputJsonValue, ordinal: 9, commandKey: randomUUID(), ...wrong } })).rejects.toThrow(/AuditInventorySignOff_/);
    }
});

describe('who may', () => {
    const acts = (ctx: RequestContext, view: CountView, evidenceId: string) => ({
        read: () => results(view.id, ctx),
        decide: () => decide(ctx, view.id, view.lines[0]!.id, '-1'),
        conclude: () => conclude(ctx, view.id, { standsOn: 'a'.repeat(64), lastSignOff: 0 }),
        review: () => review(ctx, view.id, 1),
        attach: () => attachInventoryEvidence(ctx, view.id, { evidenceId, entryId: null }),
        detach: () => detachInventoryEvidence(ctx, view.id, 'none'),
        export: () => exportInventoryCount(ctx, view.id, 'en'),
    });

    it('a Client, an External auditor, a key, an agent and a job do nothing; a reader reads; a manager alone reviews', async () => {
        const view = await example();
        const { id } = await evidenceOf(A);
        const asked = async (ctx: RequestContext) => {
            const answers: Record<string, unknown> = {};
            for (const [act, run] of Object.entries(acts(ctx, view, id))) answers[act] = (await refusal(run()))?.[0] ?? null;
            return answers;
        };
        const nothing = Object.fromEntries(Object.keys(acts(ann(), view, id)).map((act) => [act, 403]));
        for (const role of [Role.CLIENT, Role.EXTERNAL_AUDITOR]) expect([role, await asked(ctxOf(A, role))]).toEqual([role, nothing]);
        for (const as of [{ apiKeyId: 'key' }, { agentId: 'agent' }, { actorType: 'JOB' } as Partial<RequestContext>]) expect([as, await asked(ctxOf(A, Role.OWNER, as))]).toEqual([as, nothing]);
        for (const role of [Role.READER, Role.AI_ADMIN]) expect([role, await asked(ctxOf(A, role))]).toEqual([role, { ...nothing, read: null }]);
        const reader = await results(view.id, ctxOf(A, Role.READER));
        expect(reader.can).toEqual({ record: false, review: false, export: false });
        // Staff do the work: what stops them here is the count, not who they are.
        const staff = { read: null, decide: 409, conclude: 409, review: 403, attach: null, detach: 404, export: null };
        expect(await asked(boris())).toEqual(staff);
        expect(await asked(ctxOf(A, Role.AUDITOR, { userId: world.people.boris }))).toEqual(staff);
        expect(await asked(manager())).toEqual({ ...staff, review: 409 });
    });

    it('another workspace of the same firm finds nothing, and one outside the edition is refused before anything is read', async () => {
        const view = await example();
        const { id } = await evidenceOf(A);
        for (const [act, run] of Object.entries(acts(ctxOf(B), view, id))) expect([act, (await refusal(run()))?.[0]]).toEqual([act, 404]);
        for (const [act, run] of Object.entries(acts(ctxOf(COMPLIANCE), view, id))) expect([act, await refusal(run())]).toEqual([act, [403, 'NOT_IN_EDITION']]);
        expect(await refusal(decide(ctxOf(COMPLIANCE), view.id, 'x', '1', { code: 'OTHER', explained: 'not a number', note: '' }))).toEqual([403, 'NOT_IN_EDITION']);
        expect(await refusal(conclude(ctxOf(COMPLIANCE), view.id, { standsOn: 'a'.repeat(64), lastSignOff: 0 }, ''))).toEqual([403, 'NOT_IN_EDITION']);
        // The database keeps the workspaces apart too.
        await countAll(view, COUNTED);
        await decide(ann(), view.id, idOf(view, 'A05'), '-49.5');
        await conclude(ann(), view.id, await results(view.id));
        const seen = await runInTenantContext(ctxOf(B), async (db) => [await db.$queryRaw`SELECT 1 FROM "AuditInventoryDecision"`, await db.$queryRaw`SELECT 1 FROM "AuditInventorySignOff"`, await db.$queryRaw`SELECT 1 FROM "AuditInventoryEvidence"`]);
        expect(seen).toEqual([[], [], []]);
        const decided = await prisma.auditInventoryDecision.findFirstOrThrow({ where: { countId: view.id } });
        const { id: _i, ordinal: _o, commandKey: _c, ...same } = decided;
        await expect(runInTenantContext(ctxOf(B), (db) => db.auditInventoryDecision.create({ data: { ...same, ordinal: 2, commandKey: randomUUID() } }))).rejects.toThrow(/row-level security/);
        // And a decision of one workspace cannot stand on a line of another.
        await expect(prisma.auditInventoryDecision.create({ data: { ...same, tenantId: B, auditId: at[B]!.audit, ordinal: 2, commandKey: randomUUID() } })).rejects.toThrow(/Foreign key/i);
    });
});

it('a count of 1,000 lines, each counted twice, is read, decided and exported in a moment', async () => {
    const list = await stockList(Array.from({ length: 1_000 }, (_, i) => ({ itemCode: `L-${String(i).padStart(4, '0')}`, quantity: '100', unitCost: '3', itemName: `Name number ${i}`, unit: 'pcs', warehouse: i % 2 ? 'Main' : 'Shop' })));
    const view = await startInventoryCount(ann(), starting({ method: 'VALUE', datasetId: list, tolerable: '300', certainty: 95 }));
    expect(view.lines).toHaveLength(1_000);
    const entry = (lineId: string, i: number, ordinal: number) => ({ tenantId: A, countId: view.id, lineId, ordinal, round: 1, kind: 'COUNTED', quantity: ordinal === 1 ? '60' : String(40 - (i % 3)), countedOn: new Date(DAY), commandKey: randomUUID(), recordedByUserId: ordinal === 1 ? world.people.ann : world.people.boris });
    await prisma.auditInventoryCountEntry.createMany({ data: view.lines.flatMap(({ id }, i) => [entry(id, i, 1), entry(id, i, 2)]) });
    const took = async <T,>(what: string, work: Promise<T>): Promise<T> => {
        const from = performance.now();
        const done = await work;
        times[what] = Math.round(performance.now() - from);
        return done;
    };
    const times: Record<string, number> = {};
    const said = await took('results', results(view.id));
    times.kilobytes = Math.round(JSON.stringify(said).length / 1024);
    expect(said.projection.before).toMatchObject({ errors: 666, total: '-2997' });
    const wrong = said.lines.find(({ difference }) => difference !== '0')!;
    await took('decide', decide(ann(), view.id, wrong.id, wrong.difference!));
    await took('conclude', conclude(ann(), view.id, await results(view.id)));
    const { bytes } = await took('export', exportInventoryCount(ann(), view.id, 'bg'));
    times.workbookKilobytes = Math.round(bytes.length / 1024);
    await took('list', listInventoryCounts(ann(), { auditId: at[A]!.audit }));
    await took('readiness', getInventoryReadiness(ann(), { auditId: at[A]!.audit }));
    process.stdout.write(`results of 1,000 lines: ${JSON.stringify(times)}\n`);
    // Far above what it takes: this holds the shape of the work, not the machine.
    for (const what of ['results', 'decide', 'conclude', 'export']) expect([what, times[what]! < 15_000]).toEqual([what, true]);
});
