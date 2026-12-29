/**
 * THE DAY OF THE COUNT (Infleqt Audit 7b): the lines to count, what each person
 * types, lines added in the store, and the record of a place.
 *
 *   - It is BLIND. Nothing here gives a quantity or a value of the book, whether
 *     something found is in the list, or a number another person typed. Refusals
 *     neither: they say who and when.
 *   - Nothing is changed. A correction, another round and a withdrawal are each a
 *     new entry beside the old one.
 *   - People count side by side: the audit is held shared, and only those who write
 *     to the same line or the same place wait for each other.
 *   - A phone sends a number again until it is saved. The same key records it once.
 *
 * Fieldwork, while the audit is planned or in progress. Audit edition only.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { canonicalText, toMillionths } from '@/lib/audit-datasets/kinds';
import {
    COUNT_NOTE_MAX,
    ENTRIES_PER_LINE,
    PLACE_NAMES_MAX,
    PLACE_NOTE_MAX,
    PLACE_RECORDS_PER_COUNT,
    PLACE_TEXT_MAX,
    SPOT_MAX,
    hasQuantity,
    isSameUnit,
    readMemo,
    readQuantity,
    remarksOf,
    standingOf,
    writeMemo,
    type CountMoment,
    type EntryKind,
    type LineStanding,
    type LineState,
    type MemoLine,
    type RemarkCode,
    type SetAsideCode,
} from '@/lib/audit-inventory/count';
import { COUNT_LINES_MAX, type CountMethod } from '@/lib/audit-inventory/draw';
import { assertCanReadInventory, assertCanRecordInventory, mayRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryCountRepository, type BlindLine, type StoredCount, type StoredEntry, type StoredPlace } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import { AuditRepository } from '../repositories/AuditRepository';
import { logEvent } from '../events/audit';
import { cleanOrNull, cleanText, drawsLike, peopleNamed, type Person } from '../services/audit-inventory-records';
import type { AddInventoryLineInput, RecordInventoryEntryInput, RecordInventoryPlaceInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

const isoDay = (day: Date) => day.toISOString().slice(0, 10);
const ITEM_NAME_MAX = 300;

// ─── What the person counting reads ───

/** One of the caller's own entries. Quantities are decimal text. */
export interface OwnEntry {
    id: string;
    round: number;
    kind: EntryKind;
    quantity: string | null;
    /** What was typed, when it was a sum. */
    typedAs: string | null;
    notClients: string;
    damaged: string;
    spot: string | null;
    countedOn: string;
    countedAt: string | null;
    cameIn: string;
    wentOut: string;
    fromPaper: boolean;
    remarkCode: RemarkCode | null;
    note: string | null;
    recordedAt: string;
}

/** Who counted and when, and never how many. */
export interface OthersPart {
    by: Person;
    at: string;
}

export interface SheetLine {
    id: string;
    code: string | null;
    name: string | null;
    unit: string | null;
    place: string;
    state: LineState;
    /** The round open now. */
    round: number;
    /** How many parts it has, everybody's. */
    parts: number;
    /** Another count of it was asked for and there is none yet. */
    askedAgain: boolean;
    /** It was added by hand. */
    canWithdraw: boolean;
    /** The caller's own entries of this round that no correction replaced. */
    mine: OwnEntry[];
    /** The caller's own numbers that no longer count: corrected, or of an earlier round. */
    earlier: OwnEntry[];
    others: OthersPart[];
}

export interface PlaceView {
    /** `''`: the whole count, or what has no place. */
    place: string;
    /** 1, 2, 3 of this place; what is sent as `after`. */
    number: number;
    lastReceiptNo: string | null;
    lastIssueNo: string | null;
    notBookedYet: string | null;
    countedByNames: string | null;
    attendedByNames: string | null;
    memo: MemoLine[];
    /** The last correction of the day, for everything recorded before it. */
    dayCorrected: { countedOn: string; countMoment: CountMoment; at: string } | null;
    recordedBy: Person;
    recordedAt: string;
}

export interface CountSheetView {
    count: {
        id: string;
        number: number;
        label: string;
        method: CountMethod;
        /** Its lines are items in places. */
        byPlace: boolean;
        /** Proposed for each number. */
        countedOn: string;
        countMoment: CountMoment;
        setAside: { code: SetAsideCode; at: string } | null;
        /** Every draw of the audit from the same list, this one included; 0 without a list. */
        drawsFromList: number;
    };
    audit: { id: string; title: string };
    closed: boolean;
    /** `print`: of a completed audit and of a count set aside too. */
    can: { count: boolean; print: boolean };
    /** Every place to go to, by name. */
    places: string[];
    /** The newest record of each place that has one. */
    placeRecords: PlaceView[];
    /** By place, then by code; what has no code comes last. */
    lines: SheetLine[];
}

const inByteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

type Named = (id: string) => Person;
type Entry = StoredEntry & { kind: EntryKind };
const known = (entries: readonly StoredEntry[]) => entries as readonly Entry[];

function toOwnEntry(entry: Entry): OwnEntry {
    return {
        id: entry.id,
        round: entry.round,
        kind: entry.kind,
        quantity: entry.quantity && entry.quantity.toFixed(),
        typedAs: entry.typedAs,
        notClients: entry.notClients.toFixed(),
        damaged: entry.damaged.toFixed(),
        spot: entry.spot,
        countedOn: isoDay(entry.countedOn),
        countedAt: entry.countedAt && entry.countedAt.toISOString(),
        cameIn: entry.cameIn.toFixed(),
        wentOut: entry.wentOut.toFixed(),
        fromPaper: entry.fromPaper,
        remarkCode: entry.remarkCode as RemarkCode | null,
        note: entry.stockCountNote,
        recordedAt: entry.recordedAt.toISOString(),
    };
}

const toOthersPart = (named: Named) => (entry: Pick<StoredEntry, 'recordedByUserId' | 'recordedAt'>): OthersPart => ({ by: named(entry.recordedByUserId), at: entry.recordedAt.toISOString() });

function toSheetLine(ctx: RequestContext, line: BlindLine, entries: readonly Entry[], named: Named): SheetLine {
    const standing = standingOf(entries);
    const isMine = ({ recordedByUserId }: StoredEntry) => recordedByUserId === ctx.userId;
    return {
        id: line.id,
        code: line.itemCode,
        name: line.itemName,
        unit: line.unit,
        place: line.place,
        state: standing.state,
        round: standing.round,
        parts: standing.parts.length,
        askedAgain: standing.askedAgain,
        canWithdraw: isAdded(line),
        mine: standing.live.filter(isMine).map(toOwnEntry),
        earlier: entries.filter((entry) => isMine(entry) && !standing.live.includes(entry) && (hasQuantity(entry.kind) || entry.kind === 'NOT_COUNTED')).map(toOwnEntry),
        others: standing.live.filter((entry) => !isMine(entry)).map(toOthersPart(named)),
    };
}

const isAdded = ({ basis }: Pick<BlindLine, 'basis'>) => basis === 'PICKED' || basis === 'FLOOR';

/** The newest record of each place. `records` of one place come the newest first. */
function toPlaceViews(records: readonly StoredPlace[], named: Named): PlaceView[] {
    return [...Map.groupBy(records, ({ place }) => place).values()]
        .map((ofPlace) => {
            const newest = ofPlace[0]!;
            const corrected = ofPlace.find(({ countedOn }) => countedOn !== null);
            return {
                place: newest.place,
                number: newest.ordinal,
                lastReceiptNo: newest.lastReceiptNo,
                lastIssueNo: newest.lastIssueNo,
                notBookedYet: newest.notBookedYet,
                countedByNames: newest.countedByNames,
                attendedByNames: newest.attendedByNames,
                memo: readMemo(newest.countMemo),
                dayCorrected: corrected ? { countedOn: isoDay(corrected.countedOn!), countMoment: corrected.countMoment as CountMoment, at: corrected.recordedAt.toISOString() } : null,
                recordedBy: named(newest.recordedByUserId),
                recordedAt: newest.recordedAt.toISOString(),
            };
        })
        .sort((a, b) => inByteOrder(a.place, b.place));
}

/** The sheet of a count: what is to be counted and what of it is done. Blind. */
export async function getInventoryCountSheet(ctx: RequestContext, countId: string): Promise<CountSheetView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const count = await AuditInventoryCountRepository.get(db, ctx, countId);
        if (!count) throw notFound('Test count not found');
        const audit = await db.audit.findFirst({ where: { id: count.auditId, tenantId: ctx.tenantId }, select: { id: true, title: true, status: true } });
        const lines = await AuditInventoryCountRepository.blindLines(db, ctx, count.id);
        const entries = known(await AuditInventoryCountRepository.entries(db, ctx, count.id));
        const records = await AuditInventoryCountRepository.placeRecords(db, ctx, count.id);
        const named = await peopleNamed(db, [...entries, ...records].map(({ recordedByUserId }) => recordedByUserId));
        const ofLine = Map.groupBy(entries, ({ lineId }) => lineId);
        const closed = isAuditReadOnly(audit!.status);
        const may = mayRecordInventory(ctx);
        const draws = count.datasetId === null ? [] : drawsLike(count.id, await AuditInventoryCountRepository.drawsOf(db, ctx, count.auditId));
        return {
            count: {
                id: count.id,
                number: count.number,
                label: count.label,
                method: count.method as CountMethod,
                byPlace: count.byPlace,
                countedOn: isoDay(count.countedOn),
                countMoment: count.countMoment as CountMoment,
                setAside: count.setAsideAt && { code: count.setAsideCode as SetAsideCode, at: count.setAsideAt.toISOString() },
                drawsFromList: draws.length,
            },
            audit: { id: audit!.id, title: audit!.title },
            closed,
            can: { count: may && !closed && count.setAsideAt === null, print: may },
            places: [...new Set([...count.places, ...lines.map(({ place }) => place), ...records.map(({ place }) => place)])].sort(inByteOrder),
            placeRecords: toPlaceViews(records, named),
            lines: lines
                .map((line) => toSheetLine(ctx, line, ofLine.get(line.id) ?? [], named))
                .sort((a, b) => inByteOrder(a.place, b.place) || Number(a.code === null) - Number(b.code === null) || inByteOrder(a.code ?? '', b.code ?? '') || inByteOrder(a.name ?? '', b.name ?? '')),
        };
    });
}

// ─── What is typed ───

const FIELD_OF = { typed: 'quantity', notClients: 'notClients', damaged: 'damaged', cameIn: 'cameIn', wentOut: 'wentOut' } as const;

/** A number that was typed, or a refusal that says which one and why. */
function quantityOf(field: keyof typeof FIELD_OF, typed: string): { value: string; typedAs: string | null } {
    const read = readQuantity(typed);
    if (read.ok) return { value: read.value, typedAs: read.isSum ? canonicalText(typed) : null };
    if (read.reason === 'EMPTY' && field !== 'typed') return { value: '0', typedAs: null };
    throw badRequest('This is not a quantity. Use digits, one decimal mark, * and +.', { reason: 'QUANTITY_INVALID', field: FIELD_OF[field], why: read.reason });
}

const DAY = 86_400_000;

interface Part {
    quantity: string | null;
    typedAs: string | null;
    notClients: string;
    damaged: string;
    spot: string | null;
    countedOn: string;
    countedAt: Date | null;
    cameIn: string;
    wentOut: string;
    fromPaper: boolean;
    remarkCode: RemarkCode | null;
    stockCountNote: string | null;
}

/** What was typed, as it is stored. */
function readPart(kind: EntryKind, input: Omit<NonNullable<AddInventoryLineInput['counted']>, 'typed'> & { typed: string | null }, remark: { code: RemarkCode | null; isCorrection: boolean }): Part {
    const counted = hasQuantity(kind) ? quantityOf('typed', input.typed!) : { value: null, typedAs: null };
    const notClients = quantityOf('notClients', input.notClients).value;
    const damaged = quantityOf('damaged', input.damaged).value;
    const cameIn = quantityOf('cameIn', input.cameIn).value;
    const wentOut = quantityOf('wentOut', input.wentOut).value;
    if (counted.value === null && [notClients, damaged, cameIn, wentOut].some((value) => value !== '0')) {
        throw badRequest('Only a number that was counted can be split.', { reason: 'QUANTITY_NOT_COUNTED' });
    }
    if (counted.value !== null && toMillionths(notClients) + toMillionths(damaged) > toMillionths(counted.value)) {
        throw badRequest('What is not the client’s and what is damaged are together more than was counted.', { reason: 'PARTS_OVER_QUANTITY' });
    }
    // It can already be tomorrow where the person is.
    if (new Date(input.countedOn).getTime() > Date.now() + DAY) throw badRequest('This day has not come yet.', { reason: 'COUNT_DAY_IN_FUTURE' });
    const note = cleanOrNull(input.note, COUNT_NOTE_MAX);
    const allowed = remarksOf(kind, remark.isCorrection);
    if (remark.code === null ? allowed.needed : !allowed.codes.includes(remark.code)) throw badRequest('Choose a reason from the list.', { reason: 'REMARK_NEEDED', codes: allowed.codes });
    if (remark.code === 'OTHER' && note === null) throw badRequest('Say what the reason is.', { reason: 'NOTE_NEEDED' });
    return {
        quantity: counted.value,
        typedAs: counted.typedAs,
        notClients,
        damaged,
        spot: cleanOrNull(input.spot, SPOT_MAX),
        countedOn: input.countedOn,
        countedAt: input.countedAt === null ? null : new Date(input.countedAt),
        cameIn,
        wentOut,
        fromPaper: input.fromPaper,
        remarkCode: remark.code,
        stockCountNote: note,
    };
}

/** Whether an entry is what is asked for now. */
function isSameEntry(stored: StoredEntry, ctx: RequestContext, lineId: string, kind: EntryKind, replacesEntryId: string | null, part: Part): boolean {
    return (
        stored.recordedByUserId === ctx.userId &&
        stored.lineId === lineId &&
        stored.kind === kind &&
        stored.replacesEntryId === replacesEntryId &&
        (stored.quantity && stored.quantity.toFixed()) === part.quantity &&
        stored.typedAs === part.typedAs &&
        stored.notClients.toFixed() === part.notClients &&
        stored.damaged.toFixed() === part.damaged &&
        stored.spot === part.spot &&
        isoDay(stored.countedOn) === part.countedOn &&
        stored.cameIn.toFixed() === part.cameIn &&
        stored.wentOut.toFixed() === part.wentOut &&
        stored.fromPaper === part.fromPaper &&
        stored.remarkCode === part.remarkCode &&
        stored.stockCountNote === part.stockCountNote
    );
}

const keyReused = () => new ConflictError('This was already used to record something else.', { reason: 'COMMAND_KEY_REUSED' });

/** The count, with its audit held against being completed and the count against being set aside until the end. */
async function holdCount(db: PrismaTx, ctx: RequestContext, countId: string): Promise<{ count: StoredCount; assertOpen: () => void }> {
    const found = await AuditInventoryCountRepository.get(db, ctx, countId);
    const audit = found && (await AuditRepository.lockStatusShared(db, ctx, found.auditId));
    const count = audit && (await AuditInventoryCountRepository.get(db, ctx, countId));
    if (!count) throw notFound('Test count not found');
    return {
        count,
        /** After what was sent before was looked for: a number that is saved stays saved. */
        assertOpen: () => {
            if (count.setAsideAt !== null) throw new ConflictError('This count was set aside.', { reason: 'COUNT_SET_ASIDE' });
            if (isAuditReadOnly(audit!.status)) throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
        },
    };
}

async function namedIn(db: PrismaTx, entries: readonly StoredEntry[]): Promise<Named> {
    return peopleNamed(db, entries.map(({ recordedByUserId }) => recordedByUserId));
}

async function lineNow(db: PrismaTx, ctx: RequestContext, line: BlindLine): Promise<SheetLine> {
    const entries = known(await AuditInventoryCountRepository.entriesOfLine(db, ctx, line.id));
    return toSheetLine(ctx, line, entries, await namedIn(db, entries));
}

// ─── Entries ───

export interface EntryAnswer {
    entryId: string;
    /** The line as it is now. */
    line: SheetLine;
}

/** The round an entry goes into, or a refusal. None of them says a number. */
async function roundFor(db: PrismaTx, line: BlindLine, standing: LineStanding<Entry>, entries: readonly Entry[], input: RecordInventoryEntryInput): Promise<number> {
    const { kind, round, replacesEntryId, again, knownParts } = input;
    if (round > standing.round) throw badRequest('This line has no such round.', { reason: 'COUNT_ROUND_UNKNOWN' });
    const isOver = () => new ConflictError('Another count of this line was asked for meanwhile.', { reason: 'COUNT_ROUND_OVER', round: standing.round });
    if (round < standing.round) throw isOver();
    if (replacesEntryId !== null) {
        const replaced = entries.find(({ id }) => id === replacesEntryId);
        if (!replaced) throw notFound('The number to correct was not found');
        if (replaced.round < standing.round) throw isOver();
        if (!standing.live.includes(replaced)) throw new ConflictError('This number was already corrected.', { reason: 'COUNT_PART_CHANGED' });
        if (replaced.kind === 'ASKED_AGAIN' || replaced.kind === 'WITHDRAWN') throw badRequest('Only a number can be corrected.', { reason: 'NOT_CORRECTABLE' });
        return standing.round;
    }
    if (kind === 'ASKED_AGAIN') {
        if (standing.state === 'TO_COUNT') throw new ConflictError('This line is still to be counted.', { reason: 'COUNT_NOTHING_TO_REPEAT' });
        return standing.round + 1;
    }
    if (standing.parts.length > knownParts) {
        const named = await namedIn(db, standing.parts);
        throw new ConflictError('Somebody counted this line meanwhile.', { reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: standing.round, parts: standing.parts.map(toOthersPart(named)) });
    }
    if (again && standing.state !== 'TO_COUNT') return standing.round + 1;
    if (standing.state === 'WITHDRAWN') throw new ConflictError('This line was withdrawn.', { reason: 'COUNT_LINE_WITHDRAWN' });
    if (kind === 'WITHDRAWN' && !isAdded(line)) throw badRequest('Only a line added by hand can be withdrawn.', { reason: 'COUNT_LINE_WAS_DRAWN' });
    return standing.round;
}

async function addEntry(db: PrismaTx, ctx: RequestContext, line: BlindLine, countId: string, entry: { ordinal: number; round: number; kind: EntryKind; replacesEntryId: string | null; commandKey: string }, part: Part): Promise<StoredEntry> {
    const stored = await AuditInventoryCountRepository.addEntry(db, ctx, { ...entry, ...part, countedOn: new Date(part.countedOn), countId, lineId: line.id });
    await logEvent(db, ctx, {
        action: 'INVENTORY_COUNT_ENTRY_RECORDED',
        entityType: 'AuditInventoryCountEntry',
        entityId: stored.id,
        detailsJson: { category: 'custom', event: 'inventory_count_entry_recorded', countId, lineId: line.id, round: entry.round, kind: entry.kind, corrects: entry.replacesEntryId },
    });
    return stored;
}

/** Record a part, a correction, that a line could not be counted, that it is to be counted again, or that it is withdrawn. */
export async function recordInventoryEntry(ctx: RequestContext, countId: string, input: RecordInventoryEntryInput): Promise<EntryAnswer> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const { kind, replacesEntryId, commandKey, typedByUserId } = input;
    if (typedByUserId !== null && typedByUserId !== ctx.userId) {
        throw new ConflictError('Another person is signed in on this device now, and this number is not theirs.', { reason: 'TYPED_BY_ANOTHER_PERSON' });
    }
    const part = readPart(kind, input, { code: input.remarkCode, isCorrection: replacesEntryId !== null });
    return runInTenantContext(ctx, async (db) => {
        const { count, assertOpen } = await holdCount(db, ctx, countId);
        const line = await AuditInventoryCountRepository.blindLine(db, ctx, count.id, input.lineId);
        if (!line) throw notFound('Line not found');
        await AuditInventoryCountRepository.waitTurn(db, ctx, `line:${line.id}`);
        const before = await AuditInventoryCountRepository.entryByCommand(db, ctx, commandKey);
        if (before) {
            if (!isSameEntry(before, ctx, line.id, kind, replacesEntryId, part)) throw keyReused();
            return { entryId: before.id, line: await lineNow(db, ctx, line) };
        }
        assertOpen();
        const entries = known(await AuditInventoryCountRepository.entriesOfLine(db, ctx, line.id));
        const round = await roundFor(db, line, standingOf(entries), entries, input);
        if (entries.length >= ENTRIES_PER_LINE) throw new ConflictError(`A line holds up to ${ENTRIES_PER_LINE} entries.`, { reason: 'COUNT_ENTRIES_MAX', max: ENTRIES_PER_LINE });
        const stored = await addEntry(db, ctx, line, count.id, { ordinal: entries.length + 1, round, kind, replacesEntryId, commandKey }, part);
        return { entryId: stored.id, line: await lineNow(db, ctx, line) };
    });
}

// ─── Lines added by hand ───

export interface LineAnswer {
    /** What was counted of it at once. */
    entryId: string | null;
    line: SheetLine;
}

type InTheList = Pick<Parameters<typeof AuditInventoryCountRepository.addLine>[2], 'inList' | 'itemName' | 'unit' | 'productGroup' | 'bookQuantity' | 'bookValue' | 'listLineNo'>;

/** What the list says of an item in a place. What was found keeps the words of whoever found it. */
async function lookUp(db: PrismaTx, ctx: RequestContext, count: StoredCount, line: { basis: 'PICKED' | 'FLOOR'; code: string | null; place: string; name: string | null; unit: string | null }): Promise<InTheList> {
    const typed = { itemName: line.name, unit: line.unit };
    const notInList = () => new ConflictError('The list does not have this item there.', { reason: 'ITEM_NOT_IN_LIST' });
    if (count.datasetId === null) {
        if (line.basis === 'PICKED') throw notInList();
        return { ...typed, inList: 'NO_LIST' };
    }
    // Without a code there is nothing to look for.
    if (line.code === null) return { ...typed, inList: 'NO' };
    // The rows can have been removed and the same file imported again.
    const list = (await AuditInventoryReadRepository.listForAudit(db, ctx, count.auditId)).find((dataset) => dataset.contentHash === count.datasetHash && dataset.status === 'COMPLETE' && dataset.linesRemovedAt === null);
    if (!list) throw new ConflictError('The rows of this stock list were removed. Import the client’s file again first.', { reason: 'DATASET_LINES_REMOVED' });
    const found = await AuditInventoryReadRepository.unitInList(db, ctx, { datasetId: list.id, byPlace: count.byPlace, places: [] }, line.code, line.place);
    if (!found.unit) {
        if (line.basis === 'PICKED') throw notInList();
        return { ...typed, inList: found.elsewhere ? 'OTHER_PLACE' : 'NO' };
    }
    const { unit } = found;
    const book = { inList: 'YES', productGroup: unit.group, bookValue: unit.value, listLineNo: unit.line };
    if (line.basis === 'PICKED') return { ...book, itemName: unit.name, unit: unit.unit, bookQuantity: unit.quantity };
    // Counted in another unit, the two quantities say nothing of each other. Where either says none, nothing says they differ.
    return { ...book, ...typed, bookQuantity: line.unit === null || unit.unit === null || isSameUnit(line.unit, unit.unit) ? unit.quantity : null };
}

/** Add a line: one picked from the list, or something found in the store. The answer does not say whether the list has it. */
export async function addInventoryLine(ctx: RequestContext, countId: string, input: AddInventoryLineInput): Promise<LineAnswer> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const { basis, commandKey } = input;
    // Codes and places keep every character: they are matched with the list's.
    const code = canonicalText(input.code ?? '') || null;
    const place = canonicalText(input.place);
    const picked = basis === 'PICKED';
    const name = picked ? null : cleanOrNull(input.name, ITEM_NAME_MAX);
    const unit = picked ? null : cleanOrNull(input.unit, PLACE_TEXT_MAX);
    if (code === null && name === null) throw badRequest('Type a code or a name.', { reason: 'ITEM_NEEDED' });
    const part = input.counted && readPart('COUNTED', input.counted, { code: null, isCorrection: false });
    return runInTenantContext(ctx, async (db) => {
        const { count, assertOpen } = await holdCount(db, ctx, countId);
        await AuditInventoryCountRepository.waitTurn(db, ctx, `lines:${count.id}`);
        const before = await AuditInventoryCountRepository.lineByCommand(db, ctx, commandKey);
        if (before) {
            const entry = await AuditInventoryCountRepository.entryByCommand(db, ctx, commandKey);
            const isSame =
                before.countId === count.id && before.addedByUserId === ctx.userId && before.basis === basis && before.itemCode === code && before.place === place &&
                (picked || (before.itemName === name && before.unit === unit)) &&
                (part === null ? entry === null : entry !== null && isSameEntry(entry, ctx, before.id, 'COUNTED', null, part));
            if (!isSame) throw keyReused();
            return { entryId: entry && entry.id, line: await lineNow(db, ctx, before) };
        }
        assertOpen();
        if (!count.byPlace && place !== '') throw badRequest('This stock list does not say where its goods are.', { reason: 'NO_PLACE_COLUMN' });
        const there = code === null ? null : await AuditInventoryCountRepository.lineOf(db, ctx, count.id, code, place);
        if (there) {
            const { state } = await lineNow(db, ctx, there);
            throw new ConflictError('This item is already a line of the count.', { reason: 'COUNT_LINE_ALREADY_THERE', lineId: there.id, withdrawn: state === 'WITHDRAWN' });
        }
        if ((await AuditInventoryCountRepository.howManyLines(db, ctx, count.id)) >= COUNT_LINES_MAX) {
            throw new ConflictError(`A count holds up to ${COUNT_LINES_MAX} lines.`, { reason: 'COUNT_LINES_MAX', max: COUNT_LINES_MAX });
        }
        const line = await AuditInventoryCountRepository.addLine(db, ctx, { countId: count.id, basis, itemCode: code, place, commandKey, ...(await lookUp(db, ctx, count, { basis, code, place, name, unit })) });
        await logEvent(db, ctx, {
            action: 'INVENTORY_LINES_ADDED',
            entityType: 'AuditInventoryCount',
            entityId: count.id,
            detailsJson: { category: 'custom', event: 'inventory_lines_added', auditId: count.auditId, lineId: line.id, basis, lines: 1, counted: part !== null },
        });
        const entry = part && (await addEntry(db, ctx, line, count.id, { ordinal: 1, round: 1, kind: 'COUNTED', replacesEntryId: null, commandKey }, part));
        return { entryId: entry && entry.id, line: await lineNow(db, ctx, line) };
    });
}

// ─── A place ───

/** Record what is known of a place. It replaces the record before it whole, and that one stays. */
export async function recordInventoryPlace(ctx: RequestContext, countId: string, input: RecordInventoryPlaceInput): Promise<PlaceView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const place = canonicalText(input.place);
    const day = input.correctDay;
    if (day !== null && new Date(day.countedOn).getTime() > Date.now() + DAY) throw badRequest('This day has not come yet.', { reason: 'COUNT_DAY_IN_FUTURE' });
    const text = {
        lastReceiptNo: cleanOrNull(input.lastReceiptNo, PLACE_TEXT_MAX),
        lastIssueNo: cleanOrNull(input.lastIssueNo, PLACE_TEXT_MAX),
        notBookedYet: cleanOrNull(input.notBookedYet, PLACE_NOTE_MAX),
        countedByNames: cleanOrNull(input.countedByNames, PLACE_NAMES_MAX),
        attendedByNames: cleanOrNull(input.attendedByNames, PLACE_NAMES_MAX),
        // Written from the questions in their own order, so the same answers are the same text.
        countMemo: writeMemo(readMemo(JSON.stringify(Object.fromEntries(input.memo.map(({ question, answer, note }) => [question, { answer, note: note === null ? null : cleanText(note, COUNT_NOTE_MAX) }]))))),
    };
    return runInTenantContext(ctx, async (db) => {
        const { count, assertOpen } = await holdCount(db, ctx, countId);
        await AuditInventoryCountRepository.waitTurn(db, ctx, `place:${count.id}:${place}`);
        const view = async () => {
            const records = (await AuditInventoryCountRepository.placeRecords(db, ctx, count.id)).filter((record) => record.place === place);
            return toPlaceViews(records, await peopleNamed(db, records.map(({ recordedByUserId }) => recordedByUserId)))[0]!;
        };
        const before = await AuditInventoryCountRepository.placeByCommand(db, ctx, input.commandKey);
        if (before) {
            const isSame =
                before.countId === count.id && before.recordedByUserId === ctx.userId && before.place === place &&
                (before.countedOn && isoDay(before.countedOn)) === (day && day.countedOn) && before.countMoment === (day && day.countMoment) &&
                (Object.keys(text) as Array<keyof typeof text>).every((field) => before[field] === text[field]);
            if (!isSame) throw keyReused();
            return view();
        }
        assertOpen();
        const isKnown =
            place === '' || count.datasetId === null || count.places.includes(place) || (await AuditInventoryCountRepository.hasLineIn(db, ctx, count.id, place)) ||
            (count.byPlace && (await AuditInventoryReadRepository.hasPlace(db, ctx, count.datasetId, place)));
        if (!isKnown) throw badRequest('Neither the list nor this count has this place.', { reason: 'PLACE_NOT_IN_LIST' });
        const last = await AuditInventoryCountRepository.lastPlaceRecord(db, ctx, count.id, place);
        if ((last?.ordinal ?? 0) !== input.after) throw new ConflictError('Somebody recorded this place meanwhile. Reload the page.', { reason: 'COUNT_CHANGED' });
        if ((await AuditInventoryCountRepository.howManyPlaceRecords(db, ctx, count.id)) >= PLACE_RECORDS_PER_COUNT) {
            throw new ConflictError('This count already holds the most records of its places it can.', { reason: 'PLACE_RECORDS_MAX', max: PLACE_RECORDS_PER_COUNT });
        }
        const stored = await AuditInventoryCountRepository.addPlaceRecord(db, ctx, {
            countId: count.id,
            place,
            ordinal: input.after + 1,
            countedOn: day && new Date(day.countedOn),
            countMoment: day && day.countMoment,
            ...text,
            commandKey: input.commandKey,
        });
        await logEvent(db, ctx, {
            action: 'INVENTORY_COUNT_PLACE_RECORDED',
            entityType: 'AuditInventoryCountPlace',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_count_place_recorded', auditId: count.auditId, countId: count.id, number: stored.ordinal, dayCorrected: day !== null },
        });
        return view();
    });
}
