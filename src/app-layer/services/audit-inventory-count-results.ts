/**
 * The results of a test count as a page and the Excel file read them (Infleqt Audit
 * 7b-2). Read only; who may see them is asked by the callers.
 */
import type { PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { dayOf, readMemo, standingOf, type CountMoment, type EntryKind, type MemoLine, type RemarkCode, type SetAsideCode } from '@/lib/audit-inventory/count';
import type { Certainty, CountMethod, DrawRound, LeftOut } from '@/lib/audit-inventory/draw';
import {
    errorsByHand, judgeLine, projectedOf, projectionOf, rulesVersionOf,
    type BookLine, type CountedEntry, type DecisionCode, type DrawToProject, type ErrorsByHand, type FiguresThen, type LineResult, type OpenLines, type ProjectedFigures, type Projection, type Records,
} from '@/lib/audit-inventory/results';
import { mayRecordInventory, mayReviewInventory } from '../policies/audit-inventory.policies';
import { canReadEvidence } from '../policies/evidence.policies';
import { AuditInventoryCountRepository, type StoredCount, type StoredDraw, type StoredEntry, type StoredLine, type StoredPlace } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository, type StoredDecision, type StoredSignOff } from '../repositories/AuditInventoryJudgementRepository';
import type { RequestContext } from '../types';
import { toSummaries, type CountSummary } from './audit-inventory-count-summary';
import { drawsLike, peopleNamed, type Person } from './audit-inventory-records';
import { signOffStanding, standingOn } from './audit-inventory-sign-off';

const isoDay = (day: Date) => day.toISOString().slice(0, 10);
const text = (amount: { toFixed(): string } | null) => amount && amount.toFixed();

// ─── What a page reads ───

/** One thing recorded of a line, whoever recorded it. */
export interface ResultEntry {
    id: string;
    /** 1, 2, 3 of this line. */
    ordinal: number;
    round: number;
    kind: EntryKind;
    /** It makes the line's quantity. Not so: corrected, or of a round before the last. */
    counts: boolean;
    quantity: string | null;
    /** What was typed, when it was a sum. */
    typedAs: string | null;
    notClients: string;
    damaged: string;
    spot: string | null;
    /** The entry it corrects. */
    replacesEntryId: string | null;
    /** The day and the moment it stands for, after what the record of its place corrected. */
    countedOn: string;
    countMoment: CountMoment;
    dayCorrected: boolean;
    /** The clock of the phone. `at` is the server's. */
    countedAt: string | null;
    cameIn: string;
    wentOut: string;
    fromPaper: boolean;
    remarkCode: RemarkCode | null;
    note: string | null;
    by: Person;
    at: string;
}

export interface DecisionView {
    ordinal: number;
    /** The difference it speaks of, and how much of it is no error; both with their sign. */
    about: string;
    explained: string;
    code: DecisionCode;
    note: string;
    by: Person;
    at: string;
}

export interface ResultLine extends LineResult {
    id: string;
    basis: BookLine['basis'];
    /** Drawn by the hits of two steps in a row, it stands for both. */
    hits: BookLine['hits'];
    code: string | null;
    name: string | null;
    group: string | null;
    unit: string | null;
    place: string;
    bookQuantity: string | null;
    bookValue: string | null;
    inList: BookLine['inList'];
    listLineNo: number | null;
    /** What it says of the whole list after what was explained. By value, for a line taken for certain or drawn; else null. */
    projected: string | null;
    /** The round open now; what `POST …/entries` with `ASKED_AGAIN` is sent with, beside `parts`. */
    round: number;
    parts: number;
    askedAgain: boolean;
    /** Everything recorded of it, the first one first. */
    entries: ResultEntry[];
    /** The first one first. The last one counts, while `decision` is `STANDS`. */
    decisions: DecisionView[];
    canDecide: boolean;
}

export interface ConclusionView {
    /** What a review names. */
    ordinal: number;
    text: string;
    by: Person;
    at: string;
    review: null | { by: Person; at: string };
    /** What the results said when it was given. */
    figures: FiguresThen;
    /** It was given under other rules of working the figures out than those of this page. */
    rulesChanged: boolean;
}

/** A line, as something said about it names it. */
export interface LineNamed {
    lineId: string;
    name: string;
}

/** What was recorded after the last conclusion, the newest first. */
export interface SinceConclusion {
    lines: LineNamed[];
    numbers: LineNamed[];
    decisions: LineNamed[];
    /** `''`: the whole count, or what has no place. */
    places: string[];
}

/** Another draw from the same list, with what it found: errors that are known do not go with a new draw. */
export interface OtherDraw {
    id: string;
    number: number;
    label: string;
    setAside: null | { code: SetAsideCode; note: string | null };
    /** Of what was taken for certain or drawn. */
    lines: { all: number; answered: number; errors: number };
    currency: string | null;
    certainty: Certainty | null;
    tolerable: string | null;
    /** After decisions. Null while nothing can be said of the whole. */
    figures: ProjectedFigures | null;
}

export interface AttachmentView {
    id: string;
    /** The one number it belongs to; null for the count as a whole. */
    entryId: string | null;
    /** Null for a reader without the evidence. */
    evidence: null | {
        id: string;
        title: string;
        /** To open at `/evidence/files/{fileId}/download`. Null: it is no file. */
        file: { fileId: string; name: string | null } | null;
        deleted: boolean;
    };
    by: Person;
    at: string;
    /** It is attached no more; that it was stays to be seen. */
    takenOff: null | { by: Person; at: string };
}

/** Amounts are decimal text, days `YYYY-MM-DD`. Minus: a shortage, or books that are too high. */
export interface CountResultsView {
    count: CountSummary;
    audit: { id: string; title: string; status: string };
    closed: boolean;
    /** What the sample was drawn with. Null for a count without a list. */
    draw: null | { method: CountMethod; tolerable: string | null; certainty: Certainty | null; interval: string | null; populationUnits: number; populationValue: string | null; /** The sample says nothing about these. */ leftOut: LeftOut[] };
    projection: Projection;
    byHand: ErrorsByHand;
    /** The first one first. */
    otherDraws: OtherDraw[];
    open: OpenLines;
    /** By place, then by code; what has no code comes last. */
    lines: ResultLine[];
    /** Every one, the last one first. Only the first one counts. */
    conclusions: ConclusionView[];
    /** Something was recorded after the last conclusion. */
    conclusionOutOfDate: boolean;
    /** What it was. Null while the last conclusion is not out of date. */
    since: SinceConclusion | null;
    /** The number of the last conclusion or review, 0 when there is none; sent with a conclusion. */
    lastSignOff: number;
    /** Those that are attached, and those taken off again. */
    attachments: AttachmentView[];
    /** Evidence attached and taken off after the last conclusion. It makes no conclusion out of date. */
    evidenceSince: { attached: number; takenOff: number };
    /** How many of each record there are. */
    records: Records;
    /** What a conclusion given now is given on; sent with it. */
    standsOn: string;
    can: {
        /** Decide, conclude, attach, and ask for another count. */
        record: boolean;
        review: boolean;
        /** Of a completed audit and of a count set aside too. */
        export: boolean;
    };
}

const inByteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export const toCountedEntry = (entry: StoredEntry): CountedEntry => ({
    id: entry.id,
    round: entry.round,
    kind: entry.kind as EntryKind,
    replacesEntryId: entry.replacesEntryId,
    quantity: text(entry.quantity),
    notClients: entry.notClients.toFixed(),
    damaged: entry.damaged.toFixed(),
    countedOn: isoDay(entry.countedOn),
    cameIn: entry.cameIn.toFixed(),
    wentOut: entry.wentOut.toFixed(),
    recordedAt: entry.recordedAt.toISOString(),
});

export const toBookLine = (line: StoredLine): BookLine => ({ basis: line.basis as BookLine['basis'], hits: line.secondHitAt === null ? 1 : 2, bookQuantity: text(line.bookQuantity), bookValue: text(line.bookValue), inList: line.inList as BookLine['inList'] });
export const theDay = (count: StoredCount) => ({ countMoment: count.countMoment as CountMoment, listDay: count.listDay && isoDay(count.listDay) });
export const toPlaceDay = (record: StoredPlace) => ({ countedOn: record.countedOn && isoDay(record.countedOn), countMoment: record.countMoment as CountMoment | null, recordedAt: record.recordedAt.toISOString() });
const toDecision = ({ about, explained }: StoredDecision) => ({ about: about.toFixed(), explained: explained.toFixed() });

export const toDraw = (count: StoredCount): DrawToProject | null =>
    count.datasetId === null ? null : {
        method: count.method as CountMethod,
        certainty: count.certainty as Certainty | null,
        tolerable: text(count.tolerable),
        interval: count.interval && count.interval.toFixed(2),
        startAt: count.startAt && count.startAt.toFixed(2),
        populationUnits: count.populationUnits!,
        populationValue: text(count.populationValue),
        rounds: (count.steps ?? []) as unknown as DrawRound[],
    };

/** What was not counted is a whole error. It is explained by checking it another way, not by a decision. */
const isDecidable = ({ state, difference }: LineResult) => state === 'COUNTED' && difference !== null && difference !== '0';

interface Recorded {
    entries: readonly StoredEntry[];
    decisions: readonly StoredDecision[];
    corrections: readonly StoredPlace[];
}

interface Judged {
    count: StoredCount;
    line: StoredLine;
    result: LineResult;
    /** The code of the last decision, whether or not it still stands. */
    decided: DecisionCode | null;
}

function judgeAll(counts: readonly StoredCount[], lines: readonly StoredLine[], recorded: Recorded): Judged[] {
    const byId = new Map(counts.map((count) => [count.id, count]));
    const entries = Map.groupBy(recorded.entries, ({ lineId }) => lineId);
    const decisions = Map.groupBy(recorded.decisions, ({ countLineId }) => countLineId!);
    // The day of one place says nothing of another.
    const placeOf = (of: { countId: string; place: string }) => JSON.stringify([of.countId, of.place]);
    const corrections = Map.groupBy(recorded.corrections, placeOf);
    return lines.map((line) => {
        const count = byId.get(line.countId)!;
        const last = decisions.get(line.id)?.at(-1);
        return { count, line, decided: last ? (last.decisionCode as DecisionCode) : null, result: judgeLine(toBookLine(line), (entries.get(line.id) ?? []).map(toCountedEntry), theDay(count), (corrections.get(placeOf(line)) ?? []).map(toPlaceDay), last ? toDecision(last) : null) };
    });
}

/** What some lines of several counts say, by the rules of the results of their count. */
export async function judgeStoredLines(db: PrismaTx, ctx: RequestContext, counts: readonly StoredCount[], lines: readonly StoredLine[]): Promise<Judged[]> {
    const ids = lines.map(({ id }) => id);
    return judgeAll(counts, lines, {
        entries: await AuditInventoryCountRepository.entriesOfLines(db, ctx, ids),
        decisions: await AuditInventoryJudgementRepository.decisionsOfLines(db, ctx, ids),
        corrections: await AuditInventoryCountRepository.dayCorrections(db, ctx, [...new Set(lines.map(({ countId }) => countId))]),
    });
}

async function readOtherDraws(db: PrismaTx, ctx: RequestContext, draws: readonly StoredDraw[]): Promise<OtherDraw[]> {
    const ids = draws.map(({ id }) => id);
    const judged = Map.groupBy(
        judgeAll(draws, await AuditInventoryCountRepository.sampleOf(db, ctx, ids), {
            entries: await AuditInventoryCountRepository.entriesOfCounts(db, ctx, ids),
            decisions: await AuditInventoryJudgementRepository.decisionsOfCounts(db, ctx, ids),
            corrections: await AuditInventoryCountRepository.dayCorrections(db, ctx, ids),
        }),
        ({ count }) => count.id,
    );
    return draws.map((count) => {
        const its = (judged.get(count.id) ?? []).map(({ line, result }) => ({ line: toBookLine(line), result }));
        const draw = toDraw(count)!;
        const { lines, after } = projectionOf(draw, its);
        return {
            id: count.id,
            number: count.number,
            label: count.label,
            setAside: count.setAsideAt && { code: count.setAsideCode as SetAsideCode, note: count.setAsideNote },
            lines: { all: lines.all, answered: lines.all - lines.toCount, errors: its.filter(({ result: { error } }) => error !== null && error !== '0').length },
            currency: count.currency,
            certainty: draw.certainty,
            tolerable: draw.tolerable,
            figures: after,
        };
    });
}

/** Of these, the last `count` that were recorded, the newest first. */
const newest = <T extends { id: string }>(records: readonly T[], at: (record: T) => Date, count: number): T[] =>
    count <= 0 ? [] : [...records].sort((a, b) => at(b).getTime() - at(a).getTime() || inByteOrder(b.id, a.id)).slice(0, count);

export async function readResults(db: PrismaTx, ctx: RequestContext, count: StoredCount): Promise<CountResultsView> {
    // Read first: whatever is added while the rest is read refuses a conclusion on it.
    const standsOn = (await standingOn(db, ctx, [count.id])).get(count.id)!;
    const audit = await db.audit.findFirstOrThrow({ where: { id: count.auditId, tenantId: ctx.tenantId }, select: { id: true, title: true, status: true } });
    const draws = count.datasetId === null ? [] : await AuditInventoryCountRepository.drawsOf(db, ctx, count.auditId);
    const [summary] = await toSummaries(db, ctx, [count], draws);
    const lines = await AuditInventoryCountRepository.lines(db, ctx, count.id);
    const entries = await AuditInventoryCountRepository.entries(db, ctx, count.id);
    const places = await AuditInventoryCountRepository.placeRecords(db, ctx, count.id);
    const decisions = await AuditInventoryJudgementRepository.decisions(db, ctx, count.id);
    const signOffs = await AuditInventoryJudgementRepository.signOffs(db, ctx, count.id);
    const attachments = await AuditInventoryJudgementRepository.attachments(db, ctx, count.id);
    const named = await peopleNamed(db, [
        ...entries.map(({ recordedByUserId }) => recordedByUserId),
        ...decisions.map(({ decidedByUserId }) => decidedByUserId),
        ...signOffs.flatMap(({ concludedByUserId, reviewedByUserId }) => [concludedByUserId, reviewedByUserId]),
        ...attachments.flatMap(({ attachedByUserId, takenOffByUserId }) => [attachedByUserId, takenOffByUserId]),
    ]);

    const closed = isAuditReadOnly(audit.status);
    const open = !closed && count.setAsideAt === null;
    const record = open && mayRecordInventory(ctx);
    const draw = toDraw(count);
    const [ofLine, ofPlace, decisionsOf] = [Map.groupBy(entries, ({ lineId }) => lineId), Map.groupBy(places, ({ place }) => place), Map.groupBy(decisions, ({ countLineId }) => countLineId!)];
    const judged = lines.map((stored) => {
        const [line, its, days] = [toBookLine(stored), ofLine.get(stored.id) ?? [], (ofPlace.get(stored.place) ?? []).map(toPlaceDay)];
        const counted = its.map(toCountedEntry);
        const decided = decisionsOf.get(stored.id) ?? [];
        const last = decided.at(-1);
        const result = judgeLine(line, counted, theDay(count), days, last ? toDecision(last) : null);
        const { round, parts, askedAgain } = standingOf(counted);
        const view: ResultLine = {
            id: stored.id,
            basis: line.basis,
            hits: line.hits,
            code: stored.itemCode,
            name: stored.itemName,
            group: stored.productGroup,
            unit: stored.unit,
            place: stored.place,
            bookQuantity: line.bookQuantity,
            bookValue: line.bookValue,
            inList: line.inList,
            listLineNo: stored.listLineNo,
            ...result,
            projected: projectedOf(draw, line, result),
            round,
            parts: parts.length,
            askedAgain,
            entries: its.map((entry, i) => {
                const day = dayOf(counted[i]!, theDay(count), days);
                return {
                    id: entry.id,
                    ordinal: entry.ordinal,
                    round: entry.round,
                    kind: entry.kind as EntryKind,
                    counts: parts.includes(counted[i]!),
                    quantity: counted[i]!.quantity,
                    typedAs: entry.typedAs,
                    notClients: counted[i]!.notClients,
                    damaged: counted[i]!.damaged,
                    spot: entry.spot,
                    replacesEntryId: entry.replacesEntryId,
                    countedOn: day.countedOn,
                    countMoment: day.countMoment,
                    dayCorrected: day.corrected,
                    countedAt: entry.countedAt && entry.countedAt.toISOString(),
                    cameIn: counted[i]!.cameIn,
                    wentOut: counted[i]!.wentOut,
                    fromPaper: entry.fromPaper,
                    remarkCode: entry.remarkCode as RemarkCode | null,
                    note: entry.stockCountNote,
                    by: named(entry.recordedByUserId),
                    at: entry.recordedAt.toISOString(),
                };
            }),
            decisions: decided.map((decision) => ({ ordinal: decision.ordinal, ...toDecision(decision), code: decision.decisionCode as DecisionCode, note: decision.inventoryDecisionNote, by: named(decision.decidedByUserId), at: decision.decidedAt.toISOString() })),
            canDecide: record && isDecidable(result),
        };
        return { line, result, view };
    });
    const { conclusion, outOfDate, review } = signOffStanding(signOffs, standsOn);
    const concludedAt = conclusion && conclusion.signedAt;
    const maySeeEvidence = canReadEvidence(ctx);
    return {
        count: summary!,
        audit,
        closed,
        draw: draw && { method: draw.method, tolerable: draw.tolerable, certainty: draw.certainty, interval: draw.interval, populationUnits: draw.populationUnits, populationValue: draw.populationValue, leftOut: count.leftOut as unknown as LeftOut[] },
        projection: projectionOf(draw, judged),
        byHand: errorsByHand(judged),
        otherDraws: await readOtherDraws(db, ctx, drawsLike(count.id, draws).filter(({ id }) => id !== count.id)),
        open: openLinesOf(judged.map(({ result }) => result)),
        lines: judged.map(({ view }) => view).sort((a, b) => inByteOrder(a.place, b.place) || Number(a.code === null) - Number(b.code === null) || inByteOrder(a.code ?? '', b.code ?? '') || inByteOrder(a.name ?? '', b.name ?? '')),
        conclusions: signOffs.flatMap((one, i) => (one.step === 'CONCLUDED' ? [toConclusion(one, signOffs.slice(i + 1), rulesVersionOf(count), named)] : [])).reverse(),
        conclusionOutOfDate: outOfDate,
        since: conclusion && outOfDate ? sinceThen((conclusion.figures as unknown as FiguresThen).records, { lines, entries, places, decisions }) : null,
        lastSignOff: signOffs.at(-1)?.ordinal ?? 0,
        attachments: attachments.map(({ id, entryId, evidenceId, evidence, attachedByUserId, attachedAt, takenOffAt, takenOffByUserId }) => ({
            id,
            entryId,
            evidence: maySeeEvidence ? { id: evidenceId, title: evidence.title, file: evidence.fileRecordId === null ? null : { fileId: evidence.fileRecordId, name: evidence.fileName }, deleted: evidence.deletedAt !== null } : null,
            by: named(attachedByUserId),
            at: attachedAt.toISOString(),
            takenOff: takenOffAt && { by: named(takenOffByUserId!), at: takenOffAt.toISOString() },
        })),
        evidenceSince: {
            attached: attachments.filter(({ attachedAt, takenOffAt }) => concludedAt !== null && takenOffAt === null && attachedAt > concludedAt).length,
            // Attached and taken off after it, it was never there for whoever concluded.
            takenOff: attachments.filter(({ attachedAt, takenOffAt }) => concludedAt !== null && takenOffAt !== null && takenOffAt > concludedAt && attachedAt <= concludedAt).length,
        },
        records: { lines: lines.length, entries: entries.length, places: places.length, decisions: decisions.length },
        standsOn,
        can: { record, review: open && mayReviewInventory(ctx) && conclusion !== null && !outOfDate && review === null && conclusion.concludedByUserId !== ctx.userId, export: mayRecordInventory(ctx) },
    };
}

function openLinesOf(results: readonly LineResult[]): OpenLines {
    const howMany = (is: (result: LineResult) => boolean) => results.filter(is).length;
    return {
        toCount: howMany(({ state }) => state === 'TO_COUNT'),
        undecided: howMany((result) => isDecidable(result) && result.decision !== 'STANDS'),
        notCounted: howMany(({ state }) => state === 'NOT_COUNTED'),
        needsComparison: howMany(({ why }) => why === 'COUNT_NEEDS_COMPARISON'),
        notInList: howMany(({ why, state, counted }) => why === 'NOT_IN_LIST' && state === 'COUNTED' && counted !== '0'),
        damaged: howMany(({ damaged }) => damaged !== '0'),
    };
}

/** What came after so many records of each kind. A record is never changed or deleted, so their number says which are new. */
function sinceThen(then: Records, now: { lines: readonly StoredLine[]; entries: readonly StoredEntry[]; places: readonly StoredPlace[]; decisions: readonly StoredDecision[] }): SinceConclusion {
    const names = new Map(now.lines.map(({ id, itemName, itemCode }) => [id, itemName ?? itemCode ?? '']));
    const line = (lineId: string): LineNamed => ({ lineId, name: names.get(lineId) ?? '' });
    return {
        lines: newest(now.lines, ({ createdAt }) => createdAt, now.lines.length - then.lines).map(({ id }) => line(id)),
        numbers: newest(now.entries, ({ recordedAt }) => recordedAt, now.entries.length - then.entries).map(({ lineId }) => line(lineId)),
        decisions: newest(now.decisions, ({ decidedAt }) => decidedAt, now.decisions.length - then.decisions).map(({ countLineId }) => line(countLineId!)),
        places: newest(now.places, ({ recordedAt }) => recordedAt, now.places.length - then.places).map(({ place }) => place),
    };
}

/** A conclusion with the review given on it before the next one. `after`: what was signed after it. `rules`: the version its count is worked out by now. */
function toConclusion(one: StoredSignOff, after: readonly StoredSignOff[], rules: number, named: (id: string) => Person): ConclusionView {
    const next = after[0];
    return {
        ordinal: one.ordinal,
        text: one.inventoryConclusion!,
        by: named(one.concludedByUserId),
        at: one.signedAt.toISOString(),
        review: next?.step === 'REVIEWED' ? { by: named(next.reviewedByUserId!), at: next.signedAt.toISOString() } : null,
        figures: one.figures as unknown as FiguresThen,
        rulesChanged: one.rulesVersion !== rules,
    };
}

/** One record of a place, as it was saved. */
export interface PlaceRecordView {
    /** `''`: the whole count, or what has no place. */
    place: string;
    number: number;
    /** It corrects the day of everything recorded there before it. */
    correctedDay: { countedOn: string; countMoment: CountMoment } | null;
    lastReceiptNo: string | null;
    lastIssueNo: string | null;
    notBookedYet: string | null;
    countedByNames: string | null;
    attendedByNames: string | null;
    memo: MemoLine[];
    by: Person;
    at: string;
}

/** Every record of the places of a count, by place, of each the first one first: for its Excel file. */
export async function readPlaceRecords(db: PrismaTx, ctx: RequestContext, countId: string): Promise<PlaceRecordView[]> {
    const records = await AuditInventoryCountRepository.placeRecords(db, ctx, countId);
    const named = await peopleNamed(db, records.map(({ recordedByUserId }) => recordedByUserId));
    return records
        .map((record) => ({
            place: record.place,
            number: record.ordinal,
            correctedDay: record.countedOn && { countedOn: isoDay(record.countedOn), countMoment: record.countMoment as CountMoment },
            lastReceiptNo: record.lastReceiptNo,
            lastIssueNo: record.lastIssueNo,
            notBookedYet: record.notBookedYet,
            countedByNames: record.countedByNames,
            attendedByNames: record.attendedByNames,
            memo: readMemo(record.countMemo),
            by: named(record.recordedByUserId),
            at: record.recordedAt.toISOString(),
        }))
        .sort((a, b) => inByteOrder(a.place, b.place) || a.number - b.number);
}
