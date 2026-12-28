/**
 * THE AUDITOR'S TEST COUNTS OF AN AUDIT (Infleqt Audit 7b): drawing one, reading
 * how it was drawn, and setting it aside. What is typed on the day is
 * `usecases/audit-inventory-counting.ts`'s.
 *
 *   - Drawn from one stock list, by value or at random, or begun without a list.
 *   - Everything another person needs to draw the same lines from the client's file
 *     is kept and shown: the list's hash, the places, the size and its reason, the
 *     start or the seed, and what was left out.
 *   - Drawing again is always seen: each count says how many draws exist in the audit
 *     from its list, whatever became of them, and from the second on a reason is asked
 *     for. A list is the same by its rows or by the client's file, however it was read.
 *   - The audit is not held while a draw works. It is asked again at the end, so an
 *     audit completed or a list deleted meanwhile refuses the draw.
 *   - The figures of the book are here, and not in what a person counting reads.
 *
 * Fieldwork, while the audit is planned or in progress. Audit edition only.
 */
import { randomBytes } from 'crypto';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { failureCode } from '@/lib/errors/failure-code';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { canonicalText, fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { inventoryReadiness } from '@/lib/audit-datasets/column-uses';
import { REASON_MAX, standingOf, type CountMoment, type EntryKind, type LineState, type SetAsideCode } from '@/lib/audit-inventory/count';
import {
    COUNTS_PER_AUDIT,
    COUNT_LINES_MAX,
    DRAWS_AN_HOUR,
    DRAW_METHOD_VERSION,
    DRAW_TIMEOUT_MS,
    FACTOR_FOR_NO_ERRORS,
    LEFT_OUT_REASONS,
    SAMPLE_ASKED_MAX,
    fileKeyOf,
    intervalFromMisstatement,
    ofOneList,
    type Certainty,
    type CountMethod,
    type DrawRound,
    type LeftOut,
} from '@/lib/audit-inventory/draw';
import { assertCanReadInventory, assertCanRecordInventory, mayRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryCountRepository, type CountProgress, type StoredCount, type StoredDraw } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryReadRepository, type DatasetForInventory, type Drawable, type Drawn, type DrawnByValue, type ListToDraw, type PlaceOfList } from '../repositories/AuditInventoryReadRepository';
import { AuditRepository } from '../repositories/AuditRepository';
import { logEvent } from '../events/audit';
import { factsOf } from '../services/audit-inventory-facts';
import { cleanOrNull, cleanText, drawsLike, markOfDraw, peopleNamed, type Person } from '../services/audit-inventory-records';
import { StoredMappingSchema, StoredReadingSchema } from '../schemas/audit-dataset.schemas';
import type { SetInventoryCountAsideInput, StartInventoryCountInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

const isoDay = (day: Date) => day.toISOString().slice(0, 10);
const text = (amount: { toFixed(): string } | null) => amount && amount.toFixed();
const LABEL_MAX = 120;
const PLACES_SHOWN = 500;

// ─── What a page reads ───

/** Amounts are decimal text, days `YYYY-MM-DD`. */
export interface CountSummary {
    id: string;
    number: number;
    label: string;
    method: CountMethod;
    /** The list it was drawn from; null for a count without one. */
    list: null | { datasetId: string; label: string; day: string; currency: string | null; contentHash: string; deleted: boolean; fileKey: string };
    /** The places chosen; empty is all of them. */
    places: string[];
    countedOn: string;
    countMoment: CountMoment;
    progress: CountProgress;
    /** Every draw of this audit from the same rows or the same file of the client, this one included; 0 without a list. */
    drawsFromList: number;
    setAside: null | { at: string; by: Person; code: SetAsideCode; note: string | null };
    drawnAt: string;
    drawnBy: Person;
    version: number;
}

export interface CountsView {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    /** The newest first. */
    counts: CountSummary[];
    can: { start: boolean };
}

const NONE: CountProgress = { all: 0, toCount: 0, counted: 0, notCounted: 0, withdrawn: 0 };

/** `draws`: every one of the audit. */
async function toSummaries(db: PrismaTx, ctx: RequestContext, counts: readonly StoredCount[], draws: readonly StoredDraw[]): Promise<CountSummary[]> {
    const progress = await AuditInventoryCountRepository.progressOf(db, ctx, counts.map(({ id }) => id));
    const called = await AuditInventoryReadRepository.namesOf(db, ctx, [...new Set(counts.flatMap(({ datasetId }) => datasetId ?? []))]);
    const named = await peopleNamed(db, counts.flatMap(({ drawnByUserId, setAsideByUserId }) => [drawnByUserId, setAsideByUserId]));
    return counts.map((count) => ({
        id: count.id,
        number: count.number,
        label: count.label,
        method: count.method as CountMethod,
        list: count.datasetId === null ? null : {
            datasetId: count.datasetId,
            label: called.get(count.datasetId)?.label ?? '',
            day: isoDay(count.listDay!),
            currency: count.currency,
            contentHash: count.datasetHash!,
            deleted: called.get(count.datasetId)?.deleted ?? true,
            fileKey: markOfDraw(draws.find(({ id }) => id === count.id)!).fileKey,
        },
        places: count.places,
        countedOn: isoDay(count.countedOn),
        countMoment: count.countMoment as CountMoment,
        progress: progress.get(count.id) ?? NONE,
        drawsFromList: drawsLike(count.id, draws).length,
        setAside: count.setAsideAt && { at: count.setAsideAt.toISOString(), by: named(count.setAsideByUserId!), code: count.setAsideCode as SetAsideCode, note: count.setAsideNote },
        drawnAt: count.createdAt.toISOString(),
        drawnBy: named(count.drawnByUserId),
        version: count.version,
    }));
}

async function readAudit(db: PrismaTx, ctx: RequestContext, auditId: string) {
    const audit = await db.audit.findFirst({ where: { id: auditId, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true, title: true, status: true } });
    if (!audit) throw notFound('Audit not found');
    return audit;
}

export async function listInventoryCounts(ctx: RequestContext, query: { auditId: string }): Promise<CountsView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const audit = await readAudit(db, ctx, query.auditId);
        const counts = await AuditInventoryCountRepository.listForAudit(db, ctx, audit.id);
        const closed = isAuditReadOnly(audit.status);
        return { audit, closed, counts: await toSummaries(db, ctx, counts, await AuditInventoryCountRepository.drawsOf(db, ctx, audit.id)), can: { start: !closed && mayRecordInventory(ctx) } };
    });
}

/** One line with what the book says of it. For the desk, never for the person counting. */
export interface CountLineView {
    id: string;
    basis: 'CERTAIN' | 'DRAWN' | 'PICKED' | 'FLOOR';
    code: string | null;
    name: string | null;
    group: string | null;
    unit: string | null;
    place: string;
    bookQuantity: string | null;
    bookValue: string | null;
    /** `NO` also for something found whose code nobody knew. */
    inList: 'YES' | 'OTHER_PLACE' | 'NO' | 'NO_LIST';
    /** Its first line in the client's file. */
    listLineNo: number | null;
    hitAt: string | null;
    runningTo: string | null;
    addedBy: Person | null;
    addedAt: string;
    state: LineState;
}

/** Which rows and columns of the client's file the list is: from the raw file to what was drawn from. */
export interface FileReading {
    /** Of a workbook. */
    sheet: string | null;
    headerLine: number;
    /** Null: right after the headers, and to the end. */
    firstLine: number | null;
    lastLine: number | null;
    /** How many rows stand above and below those and are no part of the list, as a row with the total. */
    leftOutAbove: number;
    leftOutBelow: number;
    /** What the draw is made of, 1 for the first column of the file. */
    columns: Array<{ field: 'itemCode' | 'quantity' | 'unitCost' | 'amount' | 'unit' | 'warehouse'; column: number; header: string }>;
}
const READ_FOR_A_DRAW = ['itemCode', 'quantity', 'amount', 'unitCost', 'unit', 'warehouse'] as const;

/** How the lines were chosen: what another person needs to draw them again. */
export interface DrawRecord {
    /** The client's file. */
    file: { name: string; sha256: string } | null;
    /** Null: it is not told, for a list of an older release. */
    reading: FileReading | null;
    /** The unit of the sample: an item in a place, or an item. */
    byPlace: boolean;
    methodVersion: number;
    /** By value only. */
    tolerable: string | null;
    certainty: Certainty | null;
    factor: string | null;
    /** How many were typed, and why; null when the misstatement gave the size. */
    asked: number | null;
    sizeReason: string | null;
    populationUnits: number;
    /** Null: a value is missing in it. */
    populationValue: string | null;
    leftOut: LeftOut[];
    /** By value only. */
    rounds: DrawRound[];
    interval: string | null;
    /** Null: everything was certain. */
    startAt: string | null;
    /** At random only. */
    seed: string | null;
    redrawReason: string | null;
}

export interface CountView extends CountSummary {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    draw: DrawRecord | null;
    /** Every draw of this audit from the same rows or the same file of the client, this one included, the first one first. */
    draws: Array<{ id: string; number: number; label: string; method: CountMethod; drawnAt: string; drawnBy: Person; setAside: boolean }>;
    /** A stock list with other contents was imported into the audit after this one. */
    newerList: { datasetId: string; label: string; importedAt: string } | null;
    lines: CountLineView[];
    /** `print`: of a completed audit and of a count set aside too. */
    can: { count: boolean; setAside: boolean; print: boolean };
}

type StoredFile = NonNullable<Awaited<ReturnType<typeof AuditInventoryReadRepository.fileOf>>>;

function readingOf(file: StoredFile): FileReading | null {
    const [reading, mapping] = [StoredReadingSchema.safeParse(file.readingJson), StoredMappingSchema.safeParse(file.mappingJson)];
    if (!reading.success || !mapping.success) return null;
    return {
        sheet: file.sheetName,
        headerLine: reading.data.headerLine,
        firstLine: reading.data.firstDataLine,
        lastLine: reading.data.lastDataLine,
        leftOutAbove: file.leftOutAbove,
        leftOutBelow: file.leftOutBelow,
        columns: READ_FOR_A_DRAW.flatMap((field) => {
            const from = mapping.data[field];
            return from ? [{ field, column: from.column, header: from.header }] : [];
        }),
    };
}

async function toView(db: PrismaTx, ctx: RequestContext, count: StoredCount): Promise<CountView> {
    const audit = await readAudit(db, ctx, count.auditId);
    const allDraws = count.datasetId === null ? [] : await AuditInventoryCountRepository.drawsOf(db, ctx, count.auditId);
    const draws = drawsLike(count.id, allDraws);
    const [summary] = await toSummaries(db, ctx, [count], allDraws);
    const file = count.datasetId === null ? null : await AuditInventoryReadRepository.fileOf(db, ctx, count.datasetId);
    const lines = await AuditInventoryCountRepository.lines(db, ctx, count.id);
    const entries = Map.groupBy(await AuditInventoryCountRepository.entries(db, ctx, count.id), ({ lineId }) => lineId);
    const named = await peopleNamed(db, [...draws.map(({ drawnByUserId }) => drawnByUserId), ...lines.map(({ addedByUserId }) => addedByUserId)]);
    const datasets = count.datasetId === null ? [] : await AuditInventoryReadRepository.listForAudit(db, ctx, count.auditId);
    // The list it was drawn from may be deleted by now; then what was imported after the draw is newer.
    const since = datasets.find(({ id }) => id === count.datasetId)?.createdAt ?? count.createdAt;
    const newer = datasets.find(({ datasetKind, status, contentHash, createdAt }) => datasetKind === 'STOCK_LIST' && status === 'COMPLETE' && contentHash !== count.datasetHash && createdAt > since);
    const closed = isAuditReadOnly(audit.status);
    const may = !closed && count.setAsideAt === null && mayRecordInventory(ctx);
    return {
        ...summary!,
        audit,
        closed,
        draw: count.datasetId === null ? null : {
            file: file && { name: file.sourceFileName, sha256: file.sourceFileSha256 },
            reading: file && readingOf(file),
            byPlace: count.byPlace,
            methodVersion: count.methodVersion,
            tolerable: text(count.tolerable),
            certainty: count.certainty as Certainty | null,
            factor: count.factor && count.factor.toFixed(2),
            asked: count.sampleAsked,
            sizeReason: count.sizeReason,
            populationUnits: count.populationUnits!,
            populationValue: text(count.populationValue),
            leftOut: count.leftOut as unknown as LeftOut[],
            rounds: (count.steps ?? []) as unknown as DrawRound[],
            interval: count.interval && count.interval.toFixed(2),
            startAt: count.startAt && count.startAt.toFixed(2),
            seed: count.seed,
            redrawReason: count.redrawReason,
        },
        draws: draws.map(({ id, number, label, method, createdAt, drawnByUserId, setAsideAt }) => ({ id, number, label, method: method as CountMethod, drawnAt: createdAt.toISOString(), drawnBy: named(drawnByUserId), setAside: setAsideAt !== null })),
        newerList: newer ? { datasetId: newer.id, label: newer.label, importedAt: newer.createdAt.toISOString() } : null,
        lines: lines.map((line) => ({
            id: line.id,
            basis: line.basis as CountLineView['basis'],
            code: line.itemCode,
            name: line.itemName,
            group: line.productGroup,
            unit: line.unit,
            place: line.place,
            bookQuantity: text(line.bookQuantity),
            bookValue: text(line.bookValue),
            inList: line.inList as CountLineView['inList'],
            listLineNo: line.listLineNo,
            hitAt: text(line.hitAt),
            runningTo: text(line.runningTo),
            addedBy: line.addedByUserId === null ? null : named(line.addedByUserId),
            addedAt: line.createdAt.toISOString(),
            state: standingOf((entries.get(line.id) ?? []).map((entry) => ({ ...entry, kind: entry.kind as EntryKind }))).state,
        })),
        can: { count: may, setAside: may, print: mayRecordInventory(ctx) },
    };
}

export async function getInventoryCount(ctx: RequestContext, countId: string): Promise<CountView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const count = await AuditInventoryCountRepository.get(db, ctx, countId);
        if (!count) throw notFound('Test count not found');
        return toView(db, ctx, count);
    });
}

// ─── The places of a list ───

export interface ListPlacesView {
    /** The list has places, so what is drawn is an item in a place. */
    byPlace: boolean;
    /** By name; `''` is what has none. */
    places: PlaceOfList[];
    /** There are more than these. */
    cut: boolean;
    /** Of the whole list, by value. Its total is no measure: what is below zero lowers it and is not drawn. */
    drawable: Drawable;
}

/** Where the goods of a list are and what of them can be drawn, for the form of a draw. */
export async function listInventoryPlaces(ctx: RequestContext, query: { datasetId: string }): Promise<ListPlacesView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return withinTime(ctx, async (db) => {
        const { list, byPlace } = await listToCount(db, ctx, query.datasetId);
        const { whole, places, cut } = await AuditInventoryReadRepository.drawableOf(db, ctx, { datasetId: list.id, byPlace, places: [] }, PLACES_SHOWN);
        return { byPlace, places: byPlace ? places : [], cut, drawable: whole };
    });
}

// ─── Drawing ───

const STOPPED = '57014';

/** Read a whole list, within the time that is allowed for it. */
async function withinTime<T>(ctx: RequestContext, work: (db: PrismaTx) => Promise<T>): Promise<T> {
    try {
        return await runInTenantContext(
            ctx,
            async (db) => {
                await AuditInventoryReadRepository.prepare(db, DRAW_TIMEOUT_MS);
                return work(db);
            },
            { timeout: DRAW_TIMEOUT_MS * 2 },
        );
    } catch (err) {
        if (failureCode(err) !== STOPPED) throw err;
        throw new ConflictError('This list took too long to read. Try again in a few minutes, or choose fewer places.', { reason: 'DRAW_TOO_LONG' });
    }
}

/** A stock list that a count can be drawn from, or a refusal that names why not. */
async function listToCount(db: PrismaTx, ctx: RequestContext, datasetId: string): Promise<{ list: DatasetForInventory; byPlace: boolean; byValue: boolean }> {
    const list = await AuditInventoryReadRepository.get(db, ctx, datasetId);
    const facts = list && factsOf(list);
    if (!list || !facts || list.status === 'DELETED') throw notFound('Stock list not found');
    const hasValue = (await AuditInventoryReadRepository.listsWithValue(db, ctx, [list.id])).has(list.id);
    const { why, without } = inventoryReadiness({ ...facts, hasValue }, [facts]).find(({ procedure }) => procedure === 'COUNT')!;
    switch (why) {
        case null:
            return { list, byPlace: !without.includes('NO_PLACE_COLUMN'), byValue: !without.includes('STOCK_VALUE_MISSING') };
        case 'NOT_A_STOCK_LIST':
            throw new ConflictError('This is not a stock list, so nothing can be counted from it.', { reason: why });
        case 'DATASET_NOT_COMPLETE':
            throw new ConflictError('This stock list was not imported completely, so nothing can be counted from it.', { reason: why });
        case 'DATASET_LINES_REMOVED':
            throw new ConflictError('The rows of this stock list were removed. Import the client’s file again to draw from it.', { reason: why });
        case 'DATASET_SUMMARY_FAILED':
            throw new ConflictError('This stock list could not be added up. A partner or a manager can have it added up again.', { reason: why });
        default:
            throw new ConflictError('This stock list is still being added up. Draw from it when that is done.', { reason: why });
    }
}

type Draw = Exclude<StartInventoryCountInput['draw'], { method: 'NO_LIST' }>;
type Cleaned = { label: string; places: string[]; sizeReason: string | null; redrawReason: string | null };

/** What the texts of a request become. Places keep every character: they are matched with the list's. */
function cleaned(input: StartInventoryCountInput): Cleaned {
    const { draw } = input;
    const label = cleanText(input.label, LABEL_MAX);
    if (label === '') throw badRequest('Give this count a name.', { reason: 'LABEL_NEEDED' });
    const places = [...new Set(draw.places.map(canonicalText))].sort();
    if (draw.method === 'NO_LIST') return { label, places, sizeReason: null, redrawReason: null };
    const { asked } = draw;
    if (asked !== null && (asked < 1 || asked > SAMPLE_ASKED_MAX)) {
        throw badRequest(`Ask for 1 to ${SAMPLE_ASKED_MAX} lines.`, { reason: 'SAMPLE_SIZE_INVALID', max: SAMPLE_ASKED_MAX });
    }
    const sizeReason = asked === null ? null : cleanOrNull(draw.sizeReason, REASON_MAX);
    if (asked !== null && sizeReason === null) throw badRequest('Say why this many lines are enough.', { reason: 'SAMPLE_REASON_NEEDED' });
    return { label, places, sizeReason, redrawReason: cleanOrNull(draw.redrawReason, REASON_MAX) };
}

/** Whether a count is what is asked for now. What the draw gave is not asked for. */
function isSame(stored: StoredCount, ctx: RequestContext, input: StartInventoryCountInput, asked: Cleaned): boolean {
    const { draw } = input;
    const byValue = draw.method === 'VALUE' ? draw : null;
    return (
        stored.drawnByUserId === ctx.userId &&
        stored.auditId === input.auditId &&
        stored.label === asked.label &&
        isoDay(stored.countedOn) === input.countedOn &&
        stored.countMoment === input.countMoment &&
        stored.method === draw.method &&
        stored.datasetId === (draw.method === 'NO_LIST' ? null : draw.datasetId) &&
        stored.sampleAsked === (draw.method === 'NO_LIST' ? null : draw.asked) &&
        text(stored.tolerable) === (byValue && fromMillionths(toMillionths(byValue.tolerable))) &&
        stored.certainty === (byValue && byValue.certainty) &&
        stored.sizeReason === asked.sizeReason &&
        stored.redrawReason === asked.redrawReason &&
        JSON.stringify(stored.places) === JSON.stringify(asked.places)
    );
}

/** What was already started with this key, when it is the same count. */
async function startedBefore(db: PrismaTx, ctx: RequestContext, input: StartInventoryCountInput, asked: Cleaned): Promise<StoredCount | null> {
    const known = await AuditInventoryCountRepository.findByCommand(db, ctx, input.commandKey);
    if (known && !isSame(known, ctx, input, asked)) throw new ConflictError('This was already used to record something else.', { reason: 'COMMAND_KEY_REUSED' });
    return known;
}

/** The audit takes another count. Returns its number. */
async function nextNumber(db: PrismaTx, ctx: RequestContext, audit: { id: string; status: string }): Promise<number> {
    if (isAuditReadOnly(audit.status)) throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
    const counts = await AuditInventoryCountRepository.listForAudit(db, ctx, audit.id);
    if (counts.length >= COUNTS_PER_AUDIT) throw new ConflictError(`An audit holds up to ${COUNTS_PER_AUDIT} test counts.`, { reason: 'COUNTS_MAX', max: COUNTS_PER_AUDIT });
    return (counts[0]?.number ?? 0) + 1;
}

async function assertReasonToRedraw(db: PrismaTx, ctx: RequestContext, list: DatasetForInventory, reason: string | null): Promise<void> {
    if (reason !== null) return;
    const before = ofOneList({ contentHash: list.contentHash!, fileKey: fileKeyOf(list) }, await AuditInventoryCountRepository.drawsOf(db, ctx, list.auditId), markOfDraw);
    if (before.length > 0) throw badRequest('Lines were already drawn from this list. Say why you draw again.', { reason: 'REDRAW_REASON_NEEDED', draws: before.length });
}

const HOUR = 3_600_000;

/** A draw reads the whole list, so a workspace makes one at a time, and so many an hour. */
async function takeTurn(db: PrismaTx, ctx: RequestContext): Promise<void> {
    if (!(await AuditInventoryReadRepository.takeDrawTurn(db, ctx))) {
        throw new ConflictError('Another draw is being made in this workspace. Try again in a minute.', { reason: 'DRAW_BUSY' });
    }
    const drawn = await AuditInventoryCountRepository.drawnSince(db, ctx, new Date(Date.now() - HOUR), DRAWS_AN_HOUR);
    if (drawn.length >= DRAWS_AN_HOUR) {
        const after = new Date(drawn[0]!.getTime() + HOUR).toISOString();
        throw new ConflictError(`This workspace made ${DRAWS_AN_HOUR} draws in the last hour. Try again later.`, { reason: 'DRAW_BUSY', after });
    }
}

/** What was drawn can be counted. */
function assertCanBeCounted(drawn: Drawn, places: readonly string[], interval: string | null): void {
    if (drawn.placesFound < places.length) throw badRequest('The list does not have every place you chose.', { reason: 'PLACE_NOT_IN_LIST' });
    if (drawn.units === 0) throw new ConflictError('Nothing in this list can be drawn.', { reason: 'NOTHING_TO_DRAW', leftOut: inOrder(drawn.leftOut) });
    // The hits would mostly pass the whole list by.
    if (interval !== null && toMillionths(drawn.value!) < toMillionths(interval)) {
        throw new ConflictError('The whole list is worth less than one step of the draw. Type how many lines to draw, or choose them by hand.', { reason: 'LIST_SMALLER_THAN_INTERVAL', interval, value: drawn.value });
    }
    if (drawn.linesDrawn > COUNT_LINES_MAX) {
        throw new ConflictError(`This would draw ${drawn.linesDrawn} lines, and a count holds up to ${COUNT_LINES_MAX}.`, { reason: 'SAMPLE_TOO_LARGE', lines: drawn.linesDrawn, max: COUNT_LINES_MAX });
    }
}

const inOrder = (leftOut: readonly LeftOut[]) => [...leftOut].sort((a, b) => LEFT_OUT_REASONS.indexOf(a.reason) - LEFT_OUT_REASONS.indexOf(b.reason));

/** Draw the lines. Reads the whole list, and holds nothing but the workspace's turn. */
async function drawLines(db: PrismaTx, ctx: RequestContext, from: ListToDraw, draw: Draw): Promise<{ drawn: Drawn | DrawnByValue; seed: string | null }> {
    if (draw.method === 'RANDOM') {
        const seed = randomBytes(16).toString('hex');
        const drawn = await AuditInventoryReadRepository.drawAtRandom(db, ctx, from, draw.asked, seed);
        assertCanBeCounted(drawn, from.places, null);
        return { drawn, seed };
    }
    const interval = draw.asked === null ? intervalFromMisstatement(draw.tolerable, draw.certainty) : null;
    const drawn = await AuditInventoryReadRepository.drawByValue(db, ctx, from, interval === null ? { asked: draw.asked! } : { interval }, BigInt(`0x${randomBytes(16).toString('hex')}`));
    assertCanBeCounted(drawn, from.places, interval);
    return { drawn, seed: null };
}

/** Draw a test count, or begin one without a list. The same request sent again answers with the first one. */
export async function startInventoryCount(ctx: RequestContext, input: StartInventoryCountInput): Promise<CountView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const asked = cleaned(input);
    const { draw } = input;
    const shared = { auditId: input.auditId, label: asked.label, places: asked.places, countedOn: new Date(input.countedOn), countMoment: input.countMoment, method: draw.method, methodVersion: DRAW_METHOD_VERSION, commandKey: input.commandKey };

    if (draw.method === 'NO_LIST') {
        return runInTenantContext(ctx, async (db) => {
            const audit = await AuditRepository.lockStatus(db, ctx, input.auditId);
            if (!audit) throw notFound('Audit not found');
            const known = await startedBefore(db, ctx, input, asked);
            if (known) return toView(db, ctx, known);
            const number = await nextNumber(db, ctx, { id: input.auditId, status: audit.status });
            return finish(db, ctx, await AuditInventoryCountRepository.add(db, ctx, { ...shared, number, byPlace: true }, []), 0);
        });
    }

    return withinTime(ctx, async (db) => {
        const audit = await readAudit(db, ctx, input.auditId);
        const known = await startedBefore(db, ctx, input, asked);
        if (known) return toView(db, ctx, known);
        await nextNumber(db, ctx, audit);
        const { list, byPlace, byValue } = await listToCount(db, ctx, draw.datasetId);
        if (list.auditId !== audit.id) throw notFound('Stock list not found');
        if (draw.method === 'VALUE' && !byValue) throw new ConflictError('This stock list has no costs, so nothing can be drawn from it by value.', { reason: 'STOCK_VALUE_MISSING' });
        if (!byPlace && asked.places.length > 0) throw badRequest('This stock list does not say where its goods are.', { reason: 'NO_PLACE_COLUMN' });
        await assertReasonToRedraw(db, ctx, list, asked.redrawReason);
        await takeTurn(db, ctx);
        const { drawn, seed } = await drawLines(db, ctx, { datasetId: list.id, byPlace, places: asked.places }, draw);

        // Only now is the audit held, for the moments it takes to write. Everything that could have changed is asked again.
        const held = await AuditRepository.lockStatus(db, ctx, audit.id);
        if (!held) throw notFound('Audit not found');
        const meanwhile = await startedBefore(db, ctx, input, asked);
        if (meanwhile) return toView(db, ctx, meanwhile);
        const number = await nextNumber(db, ctx, { id: audit.id, status: held.status });
        await listToCount(db, ctx, list.id);
        await assertReasonToRedraw(db, ctx, list, asked.redrawReason);
        const byValueDraw = 'rounds' in drawn ? drawn : null;
        const stored = await AuditInventoryCountRepository.add(
            db,
            ctx,
            {
                ...shared,
                number,
                byPlace,
                datasetId: list.id,
                datasetHash: list.contentHash,
                listDay: list.periodEnd,
                currency: list.currency,
                sizeBasis: draw.asked === null ? 'FROM_MISSTATEMENT' : 'TYPED',
                sampleAsked: draw.asked,
                sizeReason: asked.sizeReason,
                ...(draw.method === 'VALUE' ? { tolerable: draw.tolerable, certainty: draw.certainty, factor: FACTOR_FOR_NO_ERRORS[draw.certainty] } : {}),
                populationUnits: drawn.units,
                populationValue: drawn.value,
                leftOut: inOrder(drawn.leftOut) as unknown as object[],
                ...(byValueDraw ? { steps: byValueDraw.rounds as unknown as object[], interval: byValueDraw.interval, startAt: byValueDraw.startAt } : {}),
                seed,
                redrawReason: asked.redrawReason,
            },
            drawn.lines.map((line) => ({
                basis: line.basis,
                itemCode: line.code,
                place: line.place,
                itemName: line.name,
                productGroup: line.group,
                unit: line.unit,
                bookQuantity: line.quantity,
                bookValue: line.value,
                inList: 'YES',
                listLineNo: line.line,
                hitAt: line.hitAt,
                runningTo: line.runningTo,
            })),
        );
        return finish(db, ctx, stored, drawn.lines.length);
    });
}

async function finish(db: PrismaTx, ctx: RequestContext, stored: StoredCount, lines: number): Promise<CountView> {
    const view = await toView(db, ctx, stored);
    await logEvent(db, ctx, {
        action: 'INVENTORY_COUNT_DRAWN',
        entityType: 'AuditInventoryCount',
        entityId: stored.id,
        detailsJson: {
            category: 'custom',
            event: 'inventory_count_drawn',
            auditId: stored.auditId,
            number: stored.number,
            method: stored.method,
            datasetId: stored.datasetId,
            contentHash: stored.datasetHash,
            placesChosen: stored.places.length,
            lines,
            drawsFromList: view.drawsFromList,
        },
    });
    return view;
}

// ─── Setting aside ───

/** Set a count aside: it no longer counts and everything in it stays. Asked again the same way it answers with it. */
export async function setInventoryCountAside(ctx: RequestContext, countId: string, input: SetInventoryCountAsideInput): Promise<CountView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const note = cleanOrNull(input.setAside.note, REASON_MAX);
    const { code } = input.setAside;
    if (code === 'OTHER_REASON' && note === null) throw badRequest('Say why this count is set aside.', { reason: 'NOTE_NEEDED' });
    return runInTenantContext(ctx, async (db) => {
        const found = await AuditInventoryCountRepository.get(db, ctx, countId);
        // Held for this alone: whoever is counting finishes, and the next one is told.
        const audit = found && (await AuditRepository.lockStatus(db, ctx, found.auditId));
        const count = audit && (await AuditInventoryCountRepository.get(db, ctx, countId));
        if (!count) throw notFound('Test count not found');
        if (count.setAsideAt !== null) {
            if (count.setAsideByUserId === ctx.userId && count.setAsideCode === code && count.setAsideNote === note) return toView(db, ctx, count);
            throw new ConflictError('This count was set aside.', { reason: 'COUNT_SET_ASIDE' });
        }
        if (isAuditReadOnly(audit!.status)) throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
        const stored = await AuditInventoryCountRepository.setAside(db, ctx, count.id, input.expectedVersion, { code, note });
        if (!stored) throw new ConflictError('This count has just changed. Reload the page.', { reason: 'COUNT_CHANGED' });
        const view = await toView(db, ctx, stored);
        await logEvent(db, ctx, {
            action: 'INVENTORY_COUNT_SET_ASIDE',
            entityType: 'AuditInventoryCount',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_count_set_aside', auditId: stored.auditId, number: stored.number, code, lines: view.progress.all, explained: note !== null },
        });
        return view;
    });
}
