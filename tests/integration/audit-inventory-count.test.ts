/**
 * The day of a test count (Infleqt Audit 7b), against a real database:
 *
 *   - parts make a line, a round replaces the earlier ones, a correction its part;
 *   - it is blind: the sheet, every answer and every refusal have an exact list of
 *     keys, and nothing of the book or of another person in them;
 *   - a number sent again is recorded once, also by two people at the same moment
 *     and while the audit is being completed;
 *   - what is found is traced to the list without saying whether it is there;
 *   - nobody outside the workspace or without the standing does any of it.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
const USUAL = { lines: 1_000, entries: 100, records: 1_000 };
const limits = { ...USUAL };
jest.mock('@/lib/audit-inventory/draw', () => Object.defineProperties({ ...jest.requireActual('@/lib/audit-inventory/draw') }, { COUNT_LINES_MAX: { get: () => limits.lines }, DRAWS_AN_HOUR: { value: 1_000 } }));
jest.mock('@/lib/audit-inventory/count', () =>
    Object.defineProperties({ ...jest.requireActual('@/lib/audit-inventory/count') }, { ENTRIES_PER_LINE: { get: () => limits.entries }, PLACE_RECORDS_PER_COUNT: { get: () => limits.records } }),
);

import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { inventoryWorld, refusal, refusalDetails, type StockLine } from '../helpers/inventory-world';
import { reportWording } from '@/lib/pdf/wording';
import PDFDocument from 'pdfkit';
import { countSheetPages, renderCountSheets } from '@/lib/pdf/inventory-count-sheet';
import { runInTenantContext } from '@/lib/db-context';
import { MEMO_QUESTIONS, standingOf, type EntryKind } from '@/lib/audit-inventory/count';
import { AuditInventoryReadRepository } from '@/app-layer/repositories/AuditInventoryReadRepository';
import { AuditRepository } from '@/app-layer/repositories/AuditRepository';
import { removeAuditDatasetLines } from '@/app-layer/usecases/audit-datasets';
import { getInventoryCount, listInventoryCounts, listInventoryPlaces, setInventoryCountAside, startInventoryCount, type CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { addInventoryLine, getInventoryCountSheet, recordInventoryEntry, recordInventoryPlace } from '@/app-layer/usecases/audit-inventory-counting';
import { getInventoryItem } from '@/app-layer/usecases/audit-inventory';
import { printInventoryCount } from '@/app-layer/usecases/audit-inventory-count-print';
import { AddInventoryLineSchema, RecordInventoryEntrySchema, RecordInventoryPlaceSchema, SetInventoryCountAsideSchema, StartInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = inventoryWorld(prisma);
const { A, B, COMPLIANCE, at, ctxOf, stockList } = world;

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

const ann = () => ctxOf(A);
const boris = () => ctxOf(A, Role.EDITOR, { userId: world.people.boris });
const DAY = '2025-12-31';

/** Figures and words that a count never says to whoever counts: no other text of the test has them. */
const BOOK = { quantity: '7413', cost: '19.37', value: '143589.81' };
const LIST: StockLine[] = [
    { itemCode: 'K-20', quantity: BOOK.quantity, unitCost: BOOK.cost, itemName: 'Kettle', productGroup: 'Kitchen', unit: 'pcs', warehouse: 'Main' },
    { itemCode: 'K-3', quantity: BOOK.quantity, unitCost: BOOK.cost, itemName: 'Pan', productGroup: 'Kitchen', unit: 'pcs', warehouse: 'Main' },
    { itemCode: 'K-3', quantity: BOOK.quantity, unitCost: BOOK.cost, itemName: 'Pan', productGroup: 'Kitchen', unit: 'pcs', warehouse: 'Shop' },
];

const starting = (draw: object, tenantId = A, more: object = {}) => StartInventoryCountSchema.parse({ auditId: at[tenantId]!.audit, label: 'Year end', countedOn: DAY, countMoment: 'END_OF_DAY', commandKey: randomUUID(), draw, ...more });
/** Every unit of the list is worth the interval or more, so each is a line. */
async function drawn(lines: readonly StockLine[] = LIST, more: object = {}): Promise<CountView> {
    return startInventoryCount(ann(), starting({ method: 'VALUE', datasetId: await stockList(lines), tolerable: '3', certainty: 95, ...more }));
}
const bare = (places: string[] = []) => startInventoryCount(ann(), starting({ method: 'NO_LIST', places }));

const entryOf = (lineId: string, typed: string | null, more: object = {}) =>
    RecordInventoryEntrySchema.parse({ lineId, kind: 'COUNTED', round: 1, knownParts: 0, typed, countedOn: DAY, commandKey: randomUUID(), ...more });
const count = (ctx: RequestContext, countId: string, lineId: string, typed: string | null, more: object = {}) => recordInventoryEntry(ctx, countId, entryOf(lineId, typed, more));
const add = (ctx: RequestContext, countId: string, line: object) => addInventoryLine(ctx, countId, AddInventoryLineSchema.parse({ basis: 'FLOOR', commandKey: randomUUID(), ...line }));
const place = (ctx: RequestContext, countId: string, record: object) => recordInventoryPlace(ctx, countId, RecordInventoryPlaceSchema.parse({ place: '', after: 0, commandKey: randomUUID(), ...record }));
const lineOf = (view: CountView, code: string, where = 'Main') => view.lines.find((line) => line.code === code && line.place === where)!.id;

/** The keys of everything in a value, deep. */
function keysIn(value: unknown, path = ''): string[] {
    if (Array.isArray(value)) return [...new Set(value.flatMap((item) => keysIn(item, `${path}[]`)))];
    if (typeof value !== 'object' || value === null) return [];
    return Object.entries(value).flatMap(([key, inner]) => [`${path}.${key}`, ...keysIn(inner, `${path}.${key}`)]);
}
const keys = (value: unknown) => [...new Set(keysIn(value))].sort();
const LINE_KEYS = ['askedAgain', 'canWithdraw', 'code', 'earlier', 'id', 'mine', 'name', 'others', 'parts', 'place', 'round', 'state', 'unit'];
const MINE_KEYS = ['cameIn', 'countedAt', 'countedOn', 'damaged', 'fromPaper', 'id', 'kind', 'note', 'notClients', 'quantity', 'recordedAt', 'remarkCode', 'round', 'spot', 'typedAs', 'wentOut'];
const OTHERS_KEYS = ['at', 'by', 'by.id', 'by.name'];
const lineKeys = (path: string) => [...LINE_KEYS.map((key) => `${path}.${key}`), ...MINE_KEYS.flatMap((key) => [`${path}.mine[].${key}`, `${path}.earlier[].${key}`]), ...OTHERS_KEYS.map((key) => `${path}.others[].${key}`)];
/** Nothing of the book, and none of these numbers: each looked for on its own, for an id or a time may hold a short one by chance. */
function expectBlind(value: unknown, ...numbers: string[]) {
    const said = JSON.stringify(value).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '');
    for (const secret of [...Object.values(BOOK), 'Kitchen', 'CERTAIN', 'DRAWN', 'inList']) expect([secret, said.includes(secret)]).toEqual([secret, false]);
    for (const number of numbers) expect([number, new RegExp(`(?<!\\w)${number}(?!\\w)`).test(said)]).toEqual([number, false]);
}

describe('a line', () => {
    it('is the parts of everybody: 40 on the shelf and 60 in the back are 100', async () => {
        const view = await drawn();
        const line = lineOf(view, 'K-3');
        await count(ann(), view.id, line, '40', { spot: 'Shelf', countedAt: '2025-12-31T16:05:00+02:00' });
        // Boris had not seen it. He is told who and when, and no number.
        const his = entryOf(line, '60', { spot: 'Back' });
        const told = await refusalDetails(recordInventoryEntry(boris(), view.id, his));
        expect(told).toEqual({ reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: 1, parts: [{ by: { id: world.people.ann, name: 'Ann Auditor' }, at: expect.any(String) }] });
        expectBlind(told, '40');
        // "Another place."
        const answer = await recordInventoryEntry(boris(), view.id, { ...his, knownParts: 1 });
        expect(answer.line).toMatchObject({ state: 'COUNTED', parts: 2, round: 1, mine: [{ quantity: '60', spot: 'Back' }], others: [{ by: { name: 'Ann Auditor' } }] });
        const stored = await prisma.auditInventoryCountEntry.findMany({ where: { lineId: line }, orderBy: { ordinal: 'asc' } });
        expect(stored.map(({ ordinal, round, quantity, recordedByUserId }) => [ordinal, round, Number(quantity), recordedByUserId])).toEqual([[1, 1, 40, world.people.ann], [2, 1, 60, world.people.boris]]);
        expect((await getInventoryCount(ann(), view.id)).progress).toEqual({ all: 3, toCount: 2, counted: 1, notCounted: 0, withdrawn: 0 });
    });

    it('"the same goods again" is a new round, and both stay', async () => {
        const view = await drawn();
        const line = lineOf(view, 'K-3');
        const first = await count(ann(), view.id, line, '100');
        const second = await count(boris(), view.id, line, '110', { knownParts: 1, again: true });
        expect(second.line).toMatchObject({ round: 2, parts: 1, mine: [{ quantity: '110', round: 2 }], others: [] });
        // Ann's phone still shows the first round.
        const late = await refusalDetails(count(ann(), view.id, line, '7', { knownParts: 1 }));
        expect(late).toEqual({ reason: 'COUNT_ROUND_OVER', round: 2 });
        expect(await refusal(count(ann(), view.id, line, '99', { replacesEntryId: first.entryId, remarkCode: 'TYPING_MISTAKE' }))).toEqual([409, 'COUNT_ROUND_OVER']);
        expect(await refusal(count(ann(), view.id, line, '99', { round: 2, replacesEntryId: first.entryId, remarkCode: 'TYPING_MISTAKE' }))).toEqual([409, 'COUNT_ROUND_OVER']);
        expect(await refusal(count(ann(), view.id, line, '1', { round: 3 }))).toEqual([400, 'COUNT_ROUND_UNKNOWN']);

        // Asked for, it has no number until somebody counts.
        const asked = await count(ann(), view.id, line, null, { kind: 'ASKED_AGAIN', round: 2, note: 'They do not agree' });
        expect(asked.line).toMatchObject({ round: 3, parts: 0, state: 'TO_COUNT', askedAgain: true });
        expect(await refusal(count(boris(), view.id, line, null, { kind: 'ASKED_AGAIN', round: 3 }))).toEqual([409, 'COUNT_NOTHING_TO_REPEAT']);
        expect((await count(boris(), view.id, line, '110', { round: 3 })).line).toMatchObject({ round: 3, parts: 1, state: 'COUNTED', askedAgain: false });
        expect(await prisma.auditInventoryCountEntry.count({ where: { lineId: line } })).toBe(4);
    });

    it('takes a sum, keeps what was typed, and a correction with its reason', async () => {
        const view = await drawn();
        const line = lineOf(view, 'K-20');
        const first = await count(ann(), view.id, line, '12 * 48 + 6', { notClients: '12', damaged: '1,5', cameIn: '3', wentOut: '2', fromPaper: true, note: 'Boxes of 48' });
        expect(first.line.mine).toEqual([
            { id: first.entryId, round: 1, kind: 'COUNTED', quantity: '582', typedAs: '12 * 48 + 6', notClients: '12', damaged: '1.5', spot: null, countedOn: DAY, countedAt: null, cameIn: '3', wentOut: '2', fromPaper: true, remarkCode: null, note: 'Boxes of 48', recordedAt: expect.any(String) },
        ]);
        const raw = await prisma.$queryRaw<{ note: string }[]>`SELECT "stockCountNote" AS "note" FROM "AuditInventoryCountEntry" WHERE "id" = ${first.entryId}`;
        expect(raw).toEqual([{ note: expect.stringMatching(/^v[12]:/) }]);

        expect(await refusalDetails(count(ann(), view.id, line, '580', { replacesEntryId: first.entryId }))).toEqual({ reason: 'REMARK_NEEDED', codes: ['TYPING_MISTAKE', 'COUNTED_AGAIN', 'OTHER'] });
        expect(await refusal(count(ann(), view.id, line, '580', { replacesEntryId: first.entryId, remarkCode: 'OTHER' }))).toEqual([400, 'NOTE_NEEDED']);
        const second = await count(ann(), view.id, line, '580', { replacesEntryId: first.entryId, remarkCode: 'TYPING_MISTAKE' });
        expect(second.line).toMatchObject({ parts: 1, mine: [{ id: second.entryId, quantity: '580', typedAs: null }] });
        // Twice is once too many.
        expect(await refusal(count(ann(), view.id, line, '579', { replacesEntryId: first.entryId, remarkCode: 'TYPING_MISTAKE' }))).toEqual([409, 'COUNT_PART_CHANGED']);
        expect(await refusal(count(ann(), view.id, line, '579', { replacesEntryId: 'none', remarkCode: 'TYPING_MISTAKE' }))).toEqual([404, null]);
        const other = await count(ann(), view.id, lineOf(view, 'K-3'), '1');
        expect(await refusal(count(ann(), view.id, line, '579', { replacesEntryId: other.entryId, remarkCode: 'TYPING_MISTAKE' }))).toEqual([404, null]);
    });

    it('takes no number that is none, and says which', async () => {
        const view = await drawn();
        const line = lineOf(view, 'K-20');
        for (const [typed, why] of [['1 000', 'NOT_A_QUANTITY'], ['1,000', 'MEANS_THOUSANDS'], ['', 'EMPTY'], ['-3', 'NOT_A_QUANTITY'], ['0.0001*0.0001', 'TOO_MANY_DECIMALS']]) {
            expect(await refusalDetails(count(ann(), view.id, line, typed!))).toEqual({ reason: 'QUANTITY_INVALID', field: 'quantity', why });
        }
        expect(await refusalDetails(count(ann(), view.id, line, '5', { damaged: 'x' }))).toEqual({ reason: 'QUANTITY_INVALID', field: 'damaged', why: 'NOT_A_QUANTITY' });
        expect(await refusal(count(ann(), view.id, line, '5', { notClients: '3', damaged: '3' }))).toEqual([400, 'PARTS_OVER_QUANTITY']);
        expect(await refusal(count(ann(), view.id, line, '5', { countedOn: '2099-01-01' }))).toEqual([400, 'COUNT_DAY_IN_FUTURE']);
        expect(await refusal(count(ann(), view.id, line, '5', { remarkCode: 'NO_ACCESS' }))).toEqual([400, 'REMARK_NEEDED']);
        expect(await refusal(count(ann(), view.id, line, null, { kind: 'NOT_COUNTED', remarkCode: 'NO_ACCESS', cameIn: '1' }))).toEqual([400, 'QUANTITY_NOT_COUNTED']);
        for (const wrong of [{ typed: null }, { kind: 'NOT_COUNTED' }, { again: true, replacesEntryId: 'x' }, { kind: 'WITHDRAWN', typed: null, replacesEntryId: 'x' }, { round: 0 }, { extra: 1 }]) {
            expect(RecordInventoryEntrySchema.safeParse({ lineId: line, kind: 'COUNTED', round: 1, knownParts: 0, typed: '5', countedOn: DAY, commandKey: randomUUID(), ...wrong }).success).toBe(false);
        }
        expect(await prisma.auditInventoryCountEntry.count({ where: { lineId: line } })).toBe(0);
        // Zero is a count.
        expect((await count(ann(), view.id, line, '0')).line).toMatchObject({ state: 'COUNTED', mine: [{ quantity: '0' }] });
    });

    it('may be impossible to count, and be checked another way', async () => {
        const view = await drawn();
        const line = lineOf(view, 'K-20');
        expect(await refusal(count(ann(), view.id, line, null, { kind: 'NOT_COUNTED' }))).toEqual([400, 'REMARK_NEEDED']);
        expect((await count(ann(), view.id, line, null, { kind: 'NOT_COUNTED', remarkCode: 'NO_ACCESS' })).line).toMatchObject({ state: 'NOT_COUNTED', parts: 0 });
        expect((await getInventoryCount(ann(), view.id)).progress).toMatchObject({ notCounted: 1, toCount: 2 });
        expect(await refusal(count(ann(), view.id, line, '7', { kind: 'CHECKED_OTHERWISE', remarkCode: 'NO_ACCESS' }))).toEqual([400, 'REMARK_NEEDED']);
        expect((await count(ann(), view.id, line, '7', { kind: 'CHECKED_OTHERWISE', remarkCode: 'CONFIRMED_BY_HOLDER' })).line).toMatchObject({ state: 'COUNTED', parts: 1 });
        // A number corrected to "could not be counted" counts no longer, in the figures as in the rule they follow.
        const other = lineOf(view, 'K-3');
        const first = await count(ann(), view.id, other, '5');
        const corrected = await count(ann(), view.id, other, null, { kind: 'NOT_COUNTED', remarkCode: 'NO_ACCESS', replacesEntryId: first.entryId });
        const entries = await prisma.auditInventoryCountEntry.findMany({ where: { lineId: other } });
        expect([entries.length, corrected.line.state, standingOf(entries.map((entry) => ({ ...entry, kind: entry.kind as EntryKind }))).state]).toEqual([2, 'NOT_COUNTED', 'NOT_COUNTED']);
        expect((await getInventoryCount(ann(), view.id)).progress).toEqual({ all: 3, toCount: 1, counted: 1, notCounted: 1, withdrawn: 0 });
        // A drawn line is never withdrawn.
        expect(await refusal(count(ann(), view.id, line, null, { kind: 'WITHDRAWN', knownParts: 1 }))).toEqual([400, 'COUNT_LINE_WAS_DRAWN']);
    });

    it('holds only so many entries', async () => {
        const view = await drawn();
        const line = lineOf(view, 'K-20');
        limits.entries = 2;
        await count(ann(), view.id, line, '1');
        await count(ann(), view.id, line, '2', { knownParts: 1 });
        expect(await refusal(count(ann(), view.id, line, '3', { knownParts: 2 }))).toEqual([409, 'COUNT_ENTRIES_MAX']);
    });
});

describe('a number sent again', () => {
    it('is recorded once, and with another number it is refused', async () => {
        const view = await drawn();
        const line = lineOf(view, 'K-3');
        const sent = entryOf(line, '40', { spot: 'Shelf' });
        const [first, twin] = await Promise.all([recordInventoryEntry(ann(), view.id, sent), recordInventoryEntry(ann(), view.id, sent)]);
        expect(twin.entryId).toBe(first.entryId);
        expect(await recordInventoryEntry(ann(), view.id, sent)).toEqual(first);
        for (const other of [{ typed: '41' }, { spot: 'Back' }, { damaged: '1' }, { countedOn: '2025-12-30' }, { fromPaper: true }, { lineId: lineOf(view, 'K-20') }]) {
            expect(await refusal(recordInventoryEntry(ann(), view.id, { ...sent, ...other }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        }
        expect(await refusal(recordInventoryEntry(boris(), view.id, sent))).toEqual([409, 'COMMAND_KEY_REUSED']);
        expect(await prisma.auditInventoryCountEntry.count({ where: { countId: view.id } })).toBe(1);
        // Saved is saved, also when the audit was completed and the count set aside meanwhile.
        await setInventoryCountAside(ann(), view.id, SetInventoryCountAsideSchema.parse({ setAside: { code: 'COUNT_CANCELLED' }, expectedVersion: 1 }));
        expect(await recordInventoryEntry(ann(), view.id, sent)).toEqual(first);
        expect(await refusal(count(ann(), view.id, line, '1', { knownParts: 1 }))).toEqual([409, 'COUNT_SET_ASIDE']);
        expect(await refusal(add(ann(), view.id, { code: 'X' }))).toEqual([409, 'COUNT_SET_ASIDE']);
        expect(await refusal(place(ann(), view.id, {}))).toEqual([409, 'COUNT_SET_ASIDE']);
    });

    it('is taken only from whoever typed it: a page left open on a shared phone does not send it as the next person', async () => {
        const view = await drawn();
        const hers = entryOf(lineOf(view, 'K-3'), '40', { typedByUserId: world.people.ann });
        expect(await refusal(recordInventoryEntry(boris(), view.id, hers))).toEqual([409, 'TYPED_BY_ANOTHER_PERSON']);
        expect((await recordInventoryEntry(ann(), view.id, hers)).line.state).toBe('COUNTED');
        expect(await refusal(recordInventoryEntry(boris(), view.id, hers))).toEqual([409, 'TYPED_BY_ANOTHER_PERSON']);
    });

    it('by two people at the same moment, one is told of the other', async () => {
        const view = await drawn();
        const line = lineOf(view, 'K-3');
        const both = [entryOf(line, '40'), entryOf(line, '60')];
        const told = await Promise.all([refusal(recordInventoryEntry(ann(), view.id, both[0]!)), refusal(recordInventoryEntry(boris(), view.id, both[1]!))]);
        expect(told.filter((r) => r === null)).toHaveLength(1);
        expect(told.find((r) => r !== null)).toEqual([409, 'COUNT_LINE_HAS_ANOTHER_PART']);
        // Two parts, each known to be one: both are taken.
        const other = lineOf(view, 'K-20');
        await Promise.all([count(ann(), view.id, other, '1', { knownParts: 5 }), count(boris(), view.id, other, '2', { knownParts: 5 })]);
        const stored = await prisma.auditInventoryCountEntry.findMany({ where: { lineId: other } });
        expect(stored.map(({ ordinal }) => ordinal).sort()).toEqual([1, 2]);
    });

    it('while the audit is completed, each of twenty is in or is refused by name', async () => {
        const view = await drawn(Array.from({ length: 20 }, (_, i) => ({ itemCode: `T-${i}`, quantity: '1', unitCost: '5' })));
        const sent = view.lines.map(({ id }) => count(ann(), view.id, id, '1'));
        const completed = runInTenantContext(ann(), async (db) => {
            await AuditRepository.lockStatus(db, ann(), at[A]!.audit);
            await db.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } });
        });
        const answers = await Promise.all(sent.map(refusal));
        await completed;
        for (const answer of answers) expect([null, 'AUDIT_CLOSED']).toContain(answer && answer[1]);
        const inTheEnd = await prisma.auditInventoryCountEntry.count({ where: { countId: view.id } });
        expect(inTheEnd).toBe(answers.filter((answer) => answer === null).length);
        expect(await refusal(count(ann(), view.id, view.lines[0]!.id, '1', { knownParts: 9 }))).toEqual([409, 'AUDIT_CLOSED']);
        expect(await getInventoryCountSheet(ann(), view.id)).toMatchObject({ closed: true, can: { count: false } });
    });
});

describe('it is blind', () => {
    it('the sheet does not say how chance chose its lines either', async () => {
        // None is certain: three steps. From this seed the hits of the first two both fall on the second line.
        const seed = '1efedcba9876543210fedcba98765432';
        const asItIs = AuditInventoryReadRepository.drawByValue.bind(AuditInventoryReadRepository);
        jest.spyOn(AuditInventoryReadRepository, 'drawByValue').mockImplementation((db, ctx, from, size) => asItIs(db, ctx, from, size, { seed }));
        const view = await drawn(LIST, { tolerable: '600000' });
        expect(view.draw).toMatchObject({ seed: expect.stringMatching(/^[0-9a-f]{32}$/), startAt: '189326.74', interval: '200000.00' });
        expect(view.lines.map(({ hitAt, secondHitAt, runningTo }) => [hitAt, secondHitAt, runningTo])).toEqual([['189326.74', '200558.9', '287179.62'], ['416380.17', null, '430769.43']]);
        expectBlind(await getInventoryCountSheet(boris(), view.id), view.draw!.seed!, seed, '189326.74', '200558.9', '200558.90', '287179.62', '416380.17', '430769.43', '200000');
    });

    it('the sheet has these keys and no others, and says nothing of the book or of another’s number', async () => {
        const view = await drawn();
        const his = await count(boris(), view.id, lineOf(view, 'K-3'), '8641', { note: 'Seen by Boris' });
        await count(boris(), view.id, lineOf(view, 'K-3'), '8642', { knownParts: 1, replacesEntryId: his.entryId, remarkCode: 'TYPING_MISTAKE' });
        const hers = await count(ann(), view.id, lineOf(view, 'K-3'), '39', { knownParts: 1 });
        await count(ann(), view.id, lineOf(view, 'K-3'), '40', { knownParts: 2, replacesEntryId: hers.entryId, remarkCode: 'TYPING_MISTAKE' });
        await add(boris(), view.id, { code: 'K-99', place: 'Main', counted: { typed: '8642', countedOn: DAY } });
        await place(boris(), view.id, { place: 'Main', correctDay: { countedOn: '2026-01-02', countMoment: 'START_OF_DAY' } });
        const sheet = await getInventoryCountSheet(ann(), view.id);
        expect(keys({ ...sheet, count: { ...sheet.count, setAside: undefined } })).toEqual(
            [
                ...['audit', 'audit.id', 'audit.title', 'can', 'can.count', 'can.print', 'closed', 'count', 'lines', 'placeRecords', 'places'],
                ...['byPlace', 'countMoment', 'countedOn', 'drawsFromList', 'id', 'label', 'method', 'number', 'setAside'].map((key) => `count.${key}`),
                ...['attendedByNames', 'countedByNames', 'dayCorrected', 'dayCorrected.at', 'dayCorrected.countMoment', 'dayCorrected.countedOn', 'lastIssueNo', 'lastReceiptNo', 'memo', 'memo[].answer', 'memo[].note', 'memo[].question', 'notBookedYet', 'number', 'place', 'recordedAt', 'recordedBy', 'recordedBy.id', 'recordedBy.name'].map((key) => `placeRecords[].${key}`),
            ].map((key) => `.${key}`).concat(lineKeys('.lines[]')).sort(),
        );
        expectBlind(sheet, '8641', '8642', 'Seen by');
        expect(sheet).toMatchObject({ count: { id: view.id, number: 1, method: 'VALUE', byPlace: true, countedOn: DAY, countMoment: 'END_OF_DAY', setAside: null }, places: ['Main', 'Shop'] });
        // By place, then by code, in byte order.
        expect(sheet.lines.map((line) => [line.place, line.code])).toEqual([['Main', 'K-20'], ['Main', 'K-3'], ['Main', 'K-99'], ['Shop', 'K-3']]);
        expect(sheet.lines[1]!.earlier).toHaveLength(1);
        expect(sheet.lines[1]).toMatchObject({ parts: 2, mine: [{ quantity: '40' }], earlier: [{ quantity: '39' }], others: [{ by: { name: 'Борис Преброител' } }] });

        // The desk reads the book, and whether what was found is in the list.
        const desk = await getInventoryCount(ann(), view.id);
        expect(desk.lines.find(({ code }) => code === 'K-3')).toMatchObject({ bookQuantity: BOOK.quantity, bookValue: BOOK.value });
        expect(desk.lines.find(({ code }) => code === 'K-99')).toMatchObject({ basis: 'FLOOR', inList: 'NO', bookQuantity: null, bookValue: null, addedBy: { name: 'Борис Преброител' }, state: 'COUNTED' });
    });

    it('so is each answer, and each refusal has an exact list of keys', async () => {
        const view = await drawn();
        const line = lineOf(view, 'K-3');
        const first = await count(boris(), view.id, line, '8642');
        // Each is asked only when the one before it was answered.
        const refused: Array<[string, () => Promise<unknown>, string[]]> = [
            ['COUNT_LINE_HAS_ANOTHER_PART', () => count(ann(), view.id, line, '1'), ['.parts', '.parts[].at', '.parts[].by', '.parts[].by.id', '.parts[].by.name', '.reason', '.round']],
            ['COUNT_ROUND_OVER', () => count(boris(), view.id, line, '8642', { knownParts: 1, again: true }).then(() => count(ann(), view.id, line, '1')), ['.reason', '.round']],
            ['COUNT_LINE_ALREADY_THERE', () => add(ann(), view.id, { code: 'K-3', place: 'Main' }), ['.lineId', '.reason', '.withdrawn']],
        ];
        for (const [reason, ask, itsKeys] of refused) {
            const details = await refusalDetails(ask());
            expect([details?.reason, keys(details)]).toEqual([reason, itsKeys]);
            expectBlind(details, '8642');
        }
        const second = (await getInventoryCountSheet(boris(), view.id)).lines.find(({ id }) => id === line)!.mine[0]!.id;
        const correcting = { round: 2, replacesEntryId: second, remarkCode: 'COUNTED_AGAIN' };
        await count(boris(), view.id, line, '8642', correcting);
        const { commandKey } = await prisma.auditInventoryCountEntry.findUniqueOrThrow({ where: { id: first.entryId } });
        const more: Array<[string, () => Promise<unknown>]> = [
            ['COUNT_PART_CHANGED', () => count(boris(), view.id, line, '5', correcting)],
            ['COMMAND_KEY_REUSED', () => count(ann(), view.id, line, '3', { round: 2, commandKey })],
            ['COUNT_NOTHING_TO_REPEAT', () => count(ann(), view.id, lineOf(view, 'K-20'), null, { kind: 'ASKED_AGAIN' })],
            ['ITEM_NOT_IN_LIST', () => add(ann(), view.id, { basis: 'PICKED', code: 'K-20', place: 'Shop' })],
            ['COUNT_CHANGED', () => place(ann(), view.id, { after: 3 })],
        ];
        for (const [reason, ask] of more) expect(await refusalDetails(ask())).toEqual({ reason });
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } });
        for (const ask of [() => count(ann(), view.id, line, '1'), () => add(ann(), view.id, { code: 'Z' }), () => place(ann(), view.id, {})]) expect(await refusalDetails(ask())).toEqual({ reason: 'AUDIT_CLOSED' });
    });
});

describe('a line added by hand', () => {
    it('found in the store, it is traced to the list and the answer does not say so', async () => {
        const view = await drawn([...LIST, { itemCode: 'S-1', quantity: '-5', unitCost: BOOK.cost, itemName: 'Lid', unit: 'pcs', warehouse: 'Shop' }]);
        const found = async (line: object) => {
            const answer = await add(ann(), view.id, line);
            expect(keys(answer.line).filter((key) => !/mine|others/.test(key))).toEqual(LINE_KEYS.map((key) => `.${key}`).filter((key) => !/mine|others/.test(key)));
            expectBlind(answer);
            return { answer, stored: await prisma.auditInventoryCountLine.findUniqueOrThrow({ where: { id: answer.line.id } }) };
        };
        // In the list, there: the book is copied, and the words are those of whoever found it.
        const there = await found({ code: 'S-1', place: 'Shop', unit: 'Pcs.' });
        expect(there.stored).toMatchObject({ inList: 'YES', itemName: null, unit: 'Pcs.', listLineNo: 5 });
        expect([Number(there.stored.bookQuantity), Number(there.stored.bookValue)]).toEqual([-5, -96.85]);
        // Counted in another unit, the book has no quantity to compare.
        expect((await found({ code: 'K-20', place: 'Shop' })).stored).toMatchObject({ inList: 'OTHER_PLACE', bookQuantity: null, bookValue: null, listLineNo: null });
        const boxes = await drawn([{ itemCode: 'M', quantity: BOOK.quantity, unitCost: '1', unit: 'pcs' }, { itemCode: 'N', quantity: '0', unitCost: '1', unit: 'pcs' }], { tolerable: '3' });
        const counted = await add(ann(), boxes.id, { code: 'N', unit: 'box' });
        expect(await prisma.auditInventoryCountLine.findUniqueOrThrow({ where: { id: counted.line.id } })).toMatchObject({ inList: 'YES', bookQuantity: null, listLineNo: 3 });
        const nothing = await found({ code: 'ZZ-0', name: 'Unknown box', place: 'Yard' });
        expect(nothing.stored).toMatchObject({ inList: 'NO', itemName: 'Unknown box' });
        const nameless = await found({ name: 'A pallet without a label', place: 'Yard' });
        expect([nameless.stored.itemCode, nameless.stored.inList, nameless.answer.line.code]).toEqual([null, 'NO', null]);
        // Apart from the words typed, one that is in the list and one that is not are answered alike.
        const shape = ({ line }: typeof there.answer) => ({ ...line, id: '', code: '', name: '', unit: '', place: '' });
        expect(shape(there.answer)).toEqual(shape(nothing.answer));
        expect(await refusal(add(ann(), view.id, { name: '  ' }))).toEqual([400, 'ITEM_NEEDED']);
        expect(await refusal(add(ann(), boxes.id, { code: 'Q', place: 'Yard' }))).toEqual([400, 'NO_PLACE_COLUMN']);
    });

    it('keeps the quantity of the book when the list says no unit for it, whatever unit is typed', async () => {
        const nothing = { quantity: '0', unitCost: '1' };
        const noColumn = await drawn([{ itemCode: 'M', quantity: '7', unitCost: '1' }, { itemCode: 'N', ...nothing }]);
        const oneRow = await drawn([{ itemCode: 'M', quantity: '7', unitCost: '1', unit: 'pcs' }, { itemCode: 'N', ...nothing, unit: null }]);
        for (const view of [noColumn, oneRow]) {
            const { line } = await add(ann(), view.id, { code: 'N', unit: 'бр.' });
            const { bookQuantity } = await prisma.auditInventoryCountLine.findUniqueOrThrow({ where: { id: line.id } });
            expect(bookQuantity && Number(bookQuantity)).toBe(0);
        }
    });

    it('with its number at once, sent again it is one line; there already, it is named', async () => {
        const view = await drawn();
        const sent = AddInventoryLineSchema.parse({ basis: 'FLOOR', code: 'NEW', name: 'New', place: 'Main', commandKey: randomUUID(), counted: { typed: '3*4', countedOn: DAY } });
        const [first, twin] = await Promise.all([addInventoryLine(ann(), view.id, sent), addInventoryLine(ann(), view.id, sent)]);
        expect(twin).toEqual(first);
        expect(first).toMatchObject({ entryId: expect.any(String), line: { state: 'COUNTED', canWithdraw: true, mine: [{ quantity: '12', typedAs: '3*4' }] } });
        for (const other of [{ code: 'OTHER' }, { place: 'Shop' }, { name: 'x' }, { counted: null }, { counted: { ...sent.counted!, typed: '13' } }]) expect(await refusal(addInventoryLine(ann(), view.id, { ...sent, ...other }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        expect(await refusalDetails(add(boris(), view.id, { code: 'NEW', place: 'Main' }))).toEqual({ reason: 'COUNT_LINE_ALREADY_THERE', lineId: first.line.id, withdrawn: false });
        // Typed wrongly, it is withdrawn and typed again. The same one can come back.
        const gone = await count(ann(), view.id, first.line.id, null, { kind: 'WITHDRAWN', knownParts: 1 });
        expect(gone.line).toMatchObject({ state: 'WITHDRAWN' });
        expect(await refusalDetails(add(ann(), view.id, { code: 'NEW', place: 'Main' }))).toMatchObject({ withdrawn: true });
        expect(await refusal(count(ann(), view.id, first.line.id, '5', { knownParts: 1 }))).toEqual([409, 'COUNT_LINE_WITHDRAWN']);
        expect((await count(ann(), view.id, first.line.id, '5', { knownParts: 1, again: true })).line).toMatchObject({ state: 'COUNTED', round: 2 });
        limits.lines = view.lines.length + 1;
        expect(await refusal(add(ann(), view.id, { code: 'TOO-MANY', place: 'Main' }))).toEqual([409, 'COUNT_LINES_MAX']);

        const trail = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'INVENTORY_LINES_ADDED', entityId: view.id } });
        expect(trail.map(({ detailsJson }) => detailsJson)).toEqual([{ category: 'custom', event: 'inventory_lines_added', auditId: at[A]!.audit, lineId: first.line.id, basis: 'FLOOR', lines: 1, counted: true }]);
    });

    it('picked, it has the words and figures of the list', async () => {
        const view = await drawn([...LIST, { itemCode: 'S-1', quantity: '6', unitCost: null, itemName: 'Lid', productGroup: 'Kitchen', unit: 'pcs', warehouse: 'Shop' }]);
        const { line } = await add(ann(), view.id, { basis: 'PICKED', code: 'S-1', place: 'Shop' });
        expect(line).toMatchObject({ name: 'Lid', unit: 'pcs', canWithdraw: true });
        expect((await getInventoryCount(ann(), view.id)).lines.find(({ id }) => id === line.id)).toMatchObject({ basis: 'PICKED', inList: 'YES', bookQuantity: '6', bookValue: null, group: 'Kitchen' });
        expect(await refusal(add(ann(), view.id, { basis: 'PICKED', code: 'NOT-THERE', place: 'Shop' }))).toEqual([409, 'ITEM_NOT_IN_LIST']);
        expect(await refusal(add(ann(), (await bare()).id, { basis: 'PICKED', code: 'S-1' }))).toEqual([409, 'ITEM_NOT_IN_LIST']);
    });

    it('is looked for in the same file imported again when the rows were removed', async () => {
        const view = await drawn();
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } });
        await removeAuditDatasetLines(ann(), view.list!.datasetId);
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'IN_PROGRESS' } });
        // Counting goes on.
        await count(ann(), view.id, lineOf(view, 'K-3'), '5');
        expect(await refusal(add(ann(), view.id, { code: 'K-20', place: 'Shop' }))).toEqual([409, 'DATASET_LINES_REMOVED']);
        await add(ann(), view.id, { name: 'No label', place: 'Shop' });
        await stockList(LIST);
        const { line } = await add(ann(), view.id, { code: 'K-20', place: 'Shop' });
        expect(await prisma.auditInventoryCountLine.findUniqueOrThrow({ where: { id: line.id } })).toMatchObject({ inList: 'OTHER_PLACE' });
    });
});

it('a count without a list has the lines and places that are typed', async () => {
    const view = await bare(['Yard']);
    const { line } = await add(ann(), view.id, { code: 'A1', name: 'Bricks', unit: 'бр.', place: 'Yard', counted: { typed: '500', countedOn: DAY } });
    await add(boris(), view.id, { name: 'Sand', unit: 'т', place: 'Behind the shed' });
    expect(await getInventoryCountSheet(ann(), view.id)).toMatchObject({ count: { method: 'NO_LIST', byPlace: true }, places: ['Behind the shed', 'Yard'], lines: [{ name: 'Sand', state: 'TO_COUNT' }, { id: line.id, state: 'COUNTED' }] });
    expect((await getInventoryCount(ann(), view.id)).lines.map(({ inList, basis, listLineNo }) => [inList, basis, listLineNo])).toEqual([['NO_LIST', 'FLOOR', null], ['NO_LIST', 'FLOOR', null]]);
    expect(await place(ann(), view.id, { place: 'Gate', lastReceiptNo: '1' })).toMatchObject({ place: 'Gate', number: 1 });
});

describe('a place', () => {
    it('keeps its last documents, who was there and the memo, each record whole and none changed', async () => {
        const view = await drawn();
        const first = await place(ann(), view.id, {
            place: 'Main', lastReceiptNo: 'PR-0441', lastIssueNo: 'IZ-0997', notBookedYet: 'Invoice of 30 December', countedByNames: 'Мария Кирова', attendedByNames: 'Петър Савов',
            memo: [{ question: 'EVERY_PLACE_OPEN', answer: 'NO', note: 'The cold room' }, { question: 'MOVEMENT_STOPPED', answer: 'YES', note: null }],
        });
        expect(first).toMatchObject({ place: 'Main', number: 1, lastReceiptNo: 'PR-0441', lastIssueNo: 'IZ-0997', countedByNames: 'Мария Кирова', dayCorrected: null, recordedBy: { name: 'Ann Auditor' } });
        expect(first.memo).toHaveLength(MEMO_QUESTIONS.length);
        expect(first.memo.filter(({ answer }) => answer)).toEqual([{ question: 'MOVEMENT_STOPPED', answer: 'YES', note: null }, { question: 'EVERY_PLACE_OPEN', answer: 'NO', note: 'The cold room' }]);
        const [raw] = await prisma.$queryRaw<Record<string, string>[]>`SELECT "notBookedYet", "countedByNames", "attendedByNames", "countMemo" FROM "AuditInventoryCountPlace" WHERE "countId" = ${view.id}`;
        expect(Object.values(raw!)).toEqual(Object.values(raw!).map(() => expect.stringMatching(/^v[12]:/)));

        expect(await refusal(place(boris(), view.id, { place: 'Main', lastReceiptNo: 'x' }))).toEqual([409, 'COUNT_CHANGED']);
        const sent = RecordInventoryPlaceSchema.parse({ place: 'Main', after: 1, lastReceiptNo: 'PR-0442', correctDay: { countedOn: '2026-01-02', countMoment: 'START_OF_DAY' }, commandKey: randomUUID() });
        const second = await recordInventoryPlace(boris(), view.id, sent);
        expect(second).toMatchObject({ number: 2, lastReceiptNo: 'PR-0442', lastIssueNo: null, dayCorrected: { countedOn: '2026-01-02', countMoment: 'START_OF_DAY' }, recordedBy: { name: 'Борис Преброител' } });
        expect(await recordInventoryPlace(boris(), view.id, sent)).toEqual(second);
        expect(await refusal(recordInventoryPlace(boris(), view.id, { ...sent, lastReceiptNo: 'PR-0443' }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        // The day stays corrected when the next record says nothing of it.
        expect(await place(ann(), view.id, { place: 'Main', after: 2 })).toMatchObject({ number: 3, lastReceiptNo: null, dayCorrected: { countedOn: '2026-01-02' } });
        // A place of the list without a line, the whole count, and one that nobody has.
        expect(await refusal(place(ann(), view.id, { place: 'Nowhere' }))).toEqual([400, 'PLACE_NOT_IN_LIST']);
        expect(await place(ann(), view.id, { place: '' })).toMatchObject({ place: '', number: 1 });
        expect(await refusal(place(ann(), view.id, { place: 'Shop', correctDay: { countedOn: '2099-01-01', countMoment: 'START_OF_DAY' } }))).toEqual([400, 'COUNT_DAY_IN_FUTURE']);
        limits.records = 4;
        expect(await refusal(place(ann(), view.id, { place: 'Shop' }))).toEqual([409, 'PLACE_RECORDS_MAX']);

        const trail = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'INVENTORY_COUNT_PLACE_RECORDED', detailsJson: { path: ['countId'], equals: view.id } }, orderBy: { createdAt: 'asc' } });
        expect(trail.map(({ detailsJson }) => detailsJson)).toEqual([[1, false], [2, true], [3, false], [1, false]].map(([number, dayCorrected]) => ({ category: 'custom', event: 'inventory_count_place_recorded', auditId: at[A]!.audit, countId: view.id, number, dayCorrected })));
    });
});

it('an item of the list says which counts have it, and where', async () => {
    const view = await drawn();
    const again = await startInventoryCount(ann(), starting({ method: 'RANDOM', datasetId: view.list!.datasetId, places: ['Shop'], asked: 1, sizeReason: 'One place', redrawReason: 'A second look' }));
    await add(ann(), again.id, { code: 'K-20', place: 'Yard' });
    await setInventoryCountAside(ann(), view.id, SetInventoryCountAsideSchema.parse({ setAside: { code: 'WRONG_LIST' }, expectedVersion: 1 }));
    const countsOf = async (code: string) => (await getInventoryItem(ann(), { datasetId: view.list!.datasetId, code })).counts.map(({ number, lines, setAside }) => [number, lines.map(({ place }) => place), setAside]);
    expect(await countsOf('K-3')).toEqual([[2, ['Shop'], false], [1, ['Main', 'Shop'], true]]);
    expect(await countsOf('K-20')).toEqual([[2, ['Yard'], false], [1, ['Main'], true]]);
});

it('the audit trail names no item, place, quantity, amount or person', async () => {
    const view = await drawn();
    await count(ann(), view.id, lineOf(view, 'K-3'), '864213', { note: 'Beside the Kettle' });
    await add(ann(), view.id, { code: 'ZEBRA', name: 'Zebra', place: 'Main' });
    await place(ann(), view.id, { place: 'Main', countedByNames: 'Мария Кирова', lastReceiptNo: 'PR-0441' });
    await printInventoryCount(ann(), view.id, {}, await reportWording('en'));
    const trail = await prisma.auditLog.findMany({ where: { tenantId: A, OR: [{ entity: { startsWith: 'AuditInventoryCount' } }, { action: { startsWith: 'INVENTORY_' } }] } });
    expect([...new Set(trail.map(({ action }) => action))].filter((action) => !action.startsWith('INVENTORY_'))).toEqual([]);
    expect(JSON.stringify(trail)).not.toMatch(/K-3|K-20|ZEBRA|Zebra|Kettle|Main|864213|(?<![0-9a-z-])7413(?![0-9a-z-])|143589|Мария|PR-0441|Year end/);
    const entry = trail.find(({ action, detailsJson }) => action === 'INVENTORY_COUNT_ENTRY_RECORDED' && (detailsJson as { countId: string }).countId === view.id)!;
    expect(entry.detailsJson).toEqual({ category: 'custom', event: 'inventory_count_entry_recorded', countId: view.id, lineId: lineOf(view, 'K-3'), round: 1, kind: 'COUNTED', corrects: null });
});

it('no entry or place record is changed, for every role, and the app’s own cannot try', async () => {
    const view = await drawn();
    const { entryId } = await count(ann(), view.id, lineOf(view, 'K-3'), '5', { note: 'x' });
    await place(ann(), view.id, { countedByNames: 'x' });
    const record = await prisma.auditInventoryCountPlace.findFirstOrThrow({ where: { countId: view.id } });
    for (const data of [{ quantity: '6' }, { stockCountNote: null }, { round: 2 }]) await expect(prisma.auditInventoryCountEntry.update({ where: { id: entryId }, data })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
    await expect(prisma.auditInventoryCountPlace.update({ where: { id: record.id }, data: { lastReceiptNo: 'y' } })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
    // A key rotation wraps the text again and is let through.
    await prisma.$executeRaw`UPDATE "AuditInventoryCountEntry" SET "stockCountNote" = 'v2:' || substr("stockCountNote", 4) WHERE "id" = ${entryId}`;
    await prisma.$executeRaw`UPDATE "AuditInventoryCountPlace" SET "countedByNames" = 'v2:' || substr("countedByNames", 4) WHERE "id" = ${record.id}`;
    for (const table of ['AuditInventoryCountEntry', 'AuditInventoryCountPlace']) {
        for (const verb of [`DELETE FROM "${table}"`, `UPDATE "${table}" SET "commandKey" = 'x'`]) await expect(runInTenantContext(ann(), (db) => db.$executeRawUnsafe(verb))).rejects.toThrow(/permission denied/);
    }
});

describe('the printed sheet', () => {
    it('has a sheet for each place, what is to be counted, and nothing of the book', async () => {
        const view = await drawn();
        await count(ann(), view.id, lineOf(view, 'K-3'), '8642');
        await place(ann(), view.id, { place: 'Shop', lastReceiptNo: 'PR-0441', countedByNames: 'Мария Кирова' });
        const { lines } = await getInventoryCountSheet(ann(), view.id);
        for (const locale of ['en', 'bg'] as const) {
            const wording = await reportWording(locale);
            const { pdf, fileName } = await printInventoryCount(ann(), view.id, {}, wording);
            expect([pdf.subarray(0, 5).toString(), fileName]).toEqual(['%PDF-', 'count-sheet-1.pdf']);
            const pages = countSheetPages(
                { client: 'Client Ltd', firm: 'Firm Ltd', memoTitle: 'Memo', audit: 'FY2025', number: 1, label: 'Year end', day: { countedOn: DAY, countMoment: 'END_OF_DAY' }, drawsFromList: 1, printedAt: new Date(), sheets: ['Main', ''].map((where) => ({ place: where, lines: lines.filter((line) => line.place === where), lastReceiptNo: where && 'PR-0441', lastIssueNo: null, countedByNames: null, attendedByNames: where ? 'Петър Савов' : null, memo: [], day: null })) },
                wording,
            );
            expect(pages.map(({ rows }) => rows.filter(({ code }) => code).map(({ code, quantity }) => [code, quantity]))).toEqual([[['K-20', ''], ['K-3', '']], []]);
            // Rows to write on, after the lines and on a sheet without any.
            expect(pages.map(({ rows }) => rows.length)).toEqual([5, 18]);
            expect(pages[0]!.head).toEqual(locale === 'en' ? ['Audit firm: Firm Ltd', 'FY2025', 'Test count 1: Year end', 'Place: Main', expect.stringMatching(/^Counted on: .*, at the end of the day$/)] : ['Одиторско предприятие: Firm Ltd', 'FY2025', 'Контролно преброяване 1: Year end', 'Място: Main', expect.stringMatching(/^Преброено на: .*, в края на деня$/)]);
            // A page that comes loose says whose it is and where it was counted.
            expect(pages[0]!.again).toEqual([expect.stringMatching(locale === 'en' ? /^Sheet 1 of 2 · Client Ltd · Test count 1/ : /^Лист 1 от 2 · Client Ltd · /), expect.stringMatching(/Main · /)]);
            expect(pages.map(({ people }) => people.length)).toEqual([2, 1]);
            expect(pages[0]!.people[1]).toContain('Петър Савов');
            expectBlind(pages, '8642');
        }
        expect(await refusal(printInventoryCount(ann(), view.id, { place: 'Nowhere' }, await reportWording('en')))).toEqual([400, 'PLACE_NOT_IN_LIST']);
        const trail = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'INVENTORY_EXPORTED', entityId: view.id } });
        expect(trail.map(({ detailsJson }) => detailsJson)).toEqual(Array(2).fill({ category: 'custom', event: 'inventory_exported', auditId: at[A]!.audit, what: 'COUNT_SHEET', number: 1, sheets: 2, empty: false }));
    });

    it('is printed without lines, of a completed audit, and over several pages', async () => {
        const view = await bare(['Yard', 'Cold room']);
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } });
        const wording = await reportWording('bg');
        for (const { can } of [await getInventoryCount(ann(), view.id), await getInventoryCountSheet(ann(), view.id)]) expect(can).toMatchObject({ count: false, print: true });
        for (const query of [{}, { empty: '1' as const }, { place: 'Yard' }]) expect((await printInventoryCount(ann(), view.id, query, wording)).pdf.length).toBeGreaterThan(5_000);
        const said = jest.spyOn(PDFDocument.prototype, 'text');
        // The audit firm is named whoever prints: Ann is no member of its organization.
        await printInventoryCount(ann(), view.id, { place: 'Yard' }, wording);
        expect(said.mock.calls.map(([text]) => String(text))).toContainEqual(expect.stringMatching(/^Одиторско предприятие: .*-firm$/));
        said.mockClear();
        const memo = MEMO_QUESTIONS.map((question) => ({ question, answers: ['Да', 'Не', 'Неприложимо'].map((text) => ({ text, chosen: false })), note: 'Дълга бележка, която минава на още един ред. '.repeat(10) }));
        const pdf = await renderCountSheets(
            { client: 'Клиент ООД', firm: null, memoTitle: 'Записка', audit: 'Одит', number: 1, label: 'Край на годината', day: null, drawsFromList: 5, printedAt: new Date(), sheets: [{ place: 'Склад', lines: Array.from({ length: 120 }, (_, i) => ({ code: `К-${i}`, name: `Артикул с дълго наименование, което минава на втори ред ${i}`, unit: 'бр.' })), lastReceiptNo: null, lastIssueNo: null, countedByNames: null, attendedByNames: null, memo, day: null }] },
            wording,
        );
        const pages = (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
        expect(pages).toBeGreaterThan(4);
        expect(pages).toBeLessThan(14);
        // Every page after the first begins with whose sheet it is, those of the table and of the memo too.
        expect(said.mock.calls.filter(([text]) => String(text).startsWith('Лист 1 от 1 · Клиент ООД')).length).toBe(pages - 1 + pages);
        for (const question of MEMO_QUESTIONS) expect(said.mock.calls.filter(([text]) => String(text).endsWith(question))).toHaveLength(1);
        said.mockRestore();
    });

    it('has the memo of each place in the words of its reader, with what was answered; the empty sheet has none of it', async () => {
        const view = await bare(['Yard']);
        await place(ann(), view.id, { place: 'Yard', attendedByNames: 'Петър Савов', memo: [{ question: 'MOVEMENT_STOPPED', answer: 'NO', note: 'A lorry came' }] });
        for (const [locale, asked] of [['en', '3. Was movement of goods stopped, or kept apart?'], ['bg', '3. Беше ли спряно движението на стоки или отделено?']] as const) {
            const said = jest.spyOn(PDFDocument.prototype, 'text');
            const texts = async (query: { empty?: '1' }) => {
                said.mockClear();
                await printInventoryCount(ann(), view.id, query, await reportWording(locale));
                return said.mock.calls.map(([text]) => String(text));
            };
            const filled = await texts({});
            expect(filled).toContain(asked);
            expect(filled.filter((text) => /A lorry came|Петър Савов/.test(text))).toHaveLength(2);
            const empty = await texts({ empty: '1' });
            expect(empty).toContain(asked);
            expect(empty.join()).not.toContain('A lorry came');
            said.mockRestore();
        }
    });
});

describe('who may', () => {
    /** Every act, on one count. */
    const acts = (ctx: RequestContext, view: CountView, wording: Awaited<ReturnType<typeof reportWording>>) => ({
        list: () => listInventoryCounts(ctx, { auditId: at[A]!.audit }),
        places: () => listInventoryPlaces(ctx, { datasetId: view.list!.datasetId }),
        read: () => getInventoryCount(ctx, view.id),
        sheet: () => getInventoryCountSheet(ctx, view.id),
        start: () => startInventoryCount(ctx, starting({ method: 'NO_LIST' })),
        aside: () => setInventoryCountAside(ctx, view.id, SetInventoryCountAsideSchema.parse({ setAside: { code: 'WRONG_LIST' }, expectedVersion: 1 })),
        entry: () => count(ctx, view.id, view.lines[0]!.id, '1', { knownParts: 9 }),
        line: () => add(ctx, view.id, { code: randomUUID(), place: 'Main' }),
        place: () => place(ctx, view.id, { after: 9 }),
        print: () => printInventoryCount(ctx, view.id, {}, wording),
    });
    const READS = ['list', 'places', 'read', 'sheet'];

    it('a Client, an External auditor, a key, an agent and a job do nothing; a reader reads', async () => {
        const view = await drawn();
        const wording = await reportWording('en');
        const asked = async (ctx: RequestContext) => {
            const answers: Record<string, unknown> = {};
            for (const [act, run] of Object.entries(acts(ctx, view, wording))) answers[act] = (await refusal(run()))?.[0] ?? null;
            return answers;
        };
        const everything = (status: number) => Object.fromEntries(Object.keys(acts(ann(), view, wording)).map((act) => [act, status]));
        for (const role of [Role.CLIENT, Role.EXTERNAL_AUDITOR]) expect([role, await asked(ctxOf(A, role))]).toEqual([role, everything(403)]);
        expect(await asked(ctxOf(A, Role.ADMIN, { apiKeyId: 'key' }))).toEqual(everything(403));
        expect(await asked(ctxOf(A, Role.ADMIN, { agentId: 'agent' }))).toEqual(everything(403));
        expect(await asked(ctxOf(A, Role.ADMIN, { actorType: 'JOB' } as Partial<RequestContext>))).toEqual(everything(403));
        for (const role of [Role.READER, Role.AI_ADMIN]) {
            const answers = await asked(ctxOf(A, role));
            expect([role, Object.keys(answers).filter((act) => answers[act] === null)]).toEqual([role, READS]);
            expect(new Set(Object.values(answers))).toEqual(new Set([null, 403]));
        }
        expect(await getInventoryCount(ctxOf(A, Role.READER), view.id)).toMatchObject({ can: { count: false, setAside: false } });
        // Staff do fieldwork, and so does the Auditor role. The count is set aside on the way, so the rest is a conflict.
        const staff = await asked(boris());
        expect(staff).toEqual({ list: null, places: null, read: null, sheet: null, start: null, aside: null, entry: 409, line: 409, place: 409, print: null });
        expect(await asked(ctxOf(A, Role.AUDITOR, { userId: world.people.boris }))).toEqual(staff);
    });

    it('another workspace of the same firm finds nothing, and one outside the edition is refused first', async () => {
        const view = await drawn();
        const wording = await reportWording('en');
        for (const [act, run] of Object.entries(acts(ctxOf(B), view, wording))) expect([act, (await refusal(run()))?.[0]]).toEqual([act, 404]);
        for (const [act, run] of Object.entries(acts(ctxOf(COMPLIANCE), view, wording))) expect([act, await refusal(run())]).toEqual([act, [403, 'NOT_IN_EDITION']]);
        // The refusal comes before what was typed is looked at.
        expect(await refusal(count(ctxOf(COMPLIANCE), view.id, 'x', 'not a number'))).toEqual([403, 'NOT_IN_EDITION']);
        expect(await refusal(startInventoryCount(ctxOf(COMPLIANCE), starting({ method: 'RANDOM', datasetId: 'x', asked: -1 })))).toEqual([403, 'NOT_IN_EDITION']);
        expect(await prisma.auditInventoryCountEntry.count({ where: { countId: view.id } })).toBe(0);
    });
});
