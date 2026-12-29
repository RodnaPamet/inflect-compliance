/**
 * The results of a test count as a page and the Excel file read them (Infleqt Audit
 * 7b-2). Read only; who may see them is asked by the callers.
 */
import type { PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { dayOf, standingOf, type CountMoment, type EntryKind, type RemarkCode } from '@/lib/audit-inventory/count';
import type { Certainty, CountMethod, DrawRound } from '@/lib/audit-inventory/draw';
import { judgeLine, projectedOf, projectionOf, type BookLine, type CountedEntry, type DecisionCode, type DrawToProject, type LineResult, type Projection } from '@/lib/audit-inventory/results';
import { mayRecordInventory, mayReviewInventory } from '../policies/audit-inventory.policies';
import { canReadEvidence } from '../policies/evidence.policies';
import { AuditInventoryCountRepository, type StoredCount, type StoredEntry, type StoredLine, type StoredPlace } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository, type StoredDecision, type StoredSignOff } from '../repositories/AuditInventoryJudgementRepository';
import type { RequestContext } from '../types';
import { toSummaries, type CountSummary } from './audit-inventory-count-summary';
import { peopleNamed, type Person } from './audit-inventory-records';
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
}

/** Amounts are decimal text, days `YYYY-MM-DD`. Minus: a shortage, or books that are too high. */
export interface CountResultsView {
    count: CountSummary;
    audit: { id: string; title: string; status: string };
    closed: boolean;
    /** What the sample was drawn with. Null for a count without a list. */
    draw: null | { method: CountMethod; tolerable: string | null; certainty: Certainty | null; interval: string | null; populationUnits: number; populationValue: string | null };
    projection: Projection;
    /** Lines that ask for something, whatever they were added for. */
    open: {
        toCount: number;
        /** With a difference and no decision that stands. */
        undecided: number;
        needsComparison: number;
        /** With goods that were found damaged or expired. */
        damaged: number;
    };
    /** By place, then by code; what has no code comes last. */
    lines: ResultLine[];
    /** Every one, the last one first. Only the first one counts. */
    conclusions: ConclusionView[];
    /** Something was recorded after the last conclusion. */
    conclusionOutOfDate: boolean;
    attachments: AttachmentView[];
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

export const toBookLine = (line: StoredLine): BookLine => ({ basis: line.basis as BookLine['basis'], bookQuantity: text(line.bookQuantity), bookValue: text(line.bookValue), inList: line.inList as BookLine['inList'] });
export const theDay = (count: StoredCount) => ({ countMoment: count.countMoment as CountMoment, listDay: count.listDay && isoDay(count.listDay) });
export const toPlaceDay = (record: StoredPlace) => ({ countedOn: record.countedOn && isoDay(record.countedOn), countMoment: record.countMoment as CountMoment | null, recordedAt: record.recordedAt.toISOString() });
const toDecision = ({ about, explained }: StoredDecision) => ({ about: about.toFixed(), explained: explained.toFixed() });

const toDraw = (count: StoredCount): DrawToProject | null =>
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

/** What some lines of several counts say, by the rules of the results of their count. */
export async function judgeStoredLines(db: PrismaTx, ctx: RequestContext, counts: readonly StoredCount[], lines: readonly StoredLine[]): Promise<Array<{ count: StoredCount; line: StoredLine; result: LineResult }>> {
    const byId = new Map(counts.map((count) => [count.id, count]));
    const ids = lines.map(({ id }) => id);
    const entries = Map.groupBy(await AuditInventoryCountRepository.entriesOfLines(db, ctx, ids), ({ lineId }) => lineId);
    const decisions = Map.groupBy(await AuditInventoryJudgementRepository.decisionsOfLines(db, ctx, ids), ({ countLineId }) => countLineId!);
    const corrections = await AuditInventoryCountRepository.dayCorrections(db, ctx, [...new Set(lines.map(({ countId }) => countId))]);
    return lines.map((line) => {
        const count = byId.get(line.countId)!;
        const days = corrections.filter(({ countId, place }) => countId === line.countId && place === line.place).map(toPlaceDay);
        const last = decisions.get(line.id)?.at(-1);
        return { count, line, result: judgeLine(toBookLine(line), (entries.get(line.id) ?? []).map(toCountedEntry), theDay(count), days, last ? toDecision(last) : null) };
    });
}

export async function readResults(db: PrismaTx, ctx: RequestContext, count: StoredCount): Promise<CountResultsView> {
    // Read first: whatever is added while the rest is read refuses a conclusion on it.
    const standsOn = (await standingOn(db, ctx, [count.id])).get(count.id)!;
    const audit = await db.audit.findFirstOrThrow({ where: { id: count.auditId, tenantId: ctx.tenantId }, select: { id: true, title: true, status: true } });
    const [summary] = await toSummaries(db, ctx, [count], count.datasetId === null ? [] : await AuditInventoryCountRepository.drawsOf(db, ctx, count.auditId));
    const lines = await AuditInventoryCountRepository.lines(db, ctx, count.id);
    const entries = await AuditInventoryCountRepository.entries(db, ctx, count.id);
    const records = await AuditInventoryCountRepository.placeRecords(db, ctx, count.id);
    const decisions = await AuditInventoryJudgementRepository.decisions(db, ctx, count.id);
    const signOffs = await AuditInventoryJudgementRepository.signOffs(db, ctx, count.id);
    const attachments = await AuditInventoryJudgementRepository.attachments(db, ctx, count.id);
    const named = await peopleNamed(db, [
        ...entries.map(({ recordedByUserId }) => recordedByUserId),
        ...decisions.map(({ decidedByUserId }) => decidedByUserId),
        ...signOffs.flatMap(({ concludedByUserId, reviewedByUserId }) => [concludedByUserId, reviewedByUserId]),
        ...attachments.map(({ attachedByUserId }) => attachedByUserId),
    ]);

    const closed = isAuditReadOnly(audit.status);
    const open = !closed && count.setAsideAt === null;
    const record = open && mayRecordInventory(ctx);
    const draw = toDraw(count);
    const [ofLine, ofPlace, decisionsOf] = [Map.groupBy(entries, ({ lineId }) => lineId), Map.groupBy(records, ({ place }) => place), Map.groupBy(decisions, ({ countLineId }) => countLineId!)];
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
    const howMany = (is: (result: LineResult) => boolean) => judged.filter(({ result }) => is(result)).length;
    const { conclusion, outOfDate, review } = signOffStanding(signOffs, standsOn);
    const maySeeEvidence = canReadEvidence(ctx);
    return {
        count: summary!,
        audit,
        closed,
        draw: draw && { method: draw.method, tolerable: draw.tolerable, certainty: draw.certainty, interval: draw.interval, populationUnits: draw.populationUnits, populationValue: draw.populationValue },
        projection: projectionOf(draw, judged),
        open: {
            toCount: howMany(({ state }) => state === 'TO_COUNT'),
            undecided: howMany((result) => isDecidable(result) && result.decision !== 'STANDS'),
            needsComparison: howMany(({ why }) => why === 'COUNT_NEEDS_COMPARISON'),
            damaged: howMany(({ damaged }) => damaged !== '0'),
        },
        lines: judged.map(({ view }) => view).sort((a, b) => inByteOrder(a.place, b.place) || Number(a.code === null) - Number(b.code === null) || inByteOrder(a.code ?? '', b.code ?? '') || inByteOrder(a.name ?? '', b.name ?? '')),
        conclusions: signOffs.flatMap((one, i) => (one.step === 'CONCLUDED' ? [toConclusion(one, signOffs.slice(i + 1), named)] : [])).reverse(),
        conclusionOutOfDate: outOfDate,
        attachments: attachments.map(({ id, entryId, evidenceId, evidence, attachedByUserId, attachedAt }) => ({
            id,
            entryId,
            evidence: maySeeEvidence ? { id: evidenceId, title: evidence.title, file: evidence.fileRecordId === null ? null : { fileId: evidence.fileRecordId, name: evidence.fileName }, deleted: evidence.deletedAt !== null } : null,
            by: named(attachedByUserId),
            at: attachedAt.toISOString(),
        })),
        standsOn,
        can: { record, review: open && mayReviewInventory(ctx) && conclusion !== null && !outOfDate && review === null && conclusion.concludedByUserId !== ctx.userId, export: mayRecordInventory(ctx) },
    };
}

/** A conclusion with the review given on it before the next one. `after`: what was signed after it. */
function toConclusion(one: StoredSignOff, after: readonly StoredSignOff[], named: (id: string) => Person): ConclusionView {
    const next = after[0];
    return {
        ordinal: one.ordinal,
        text: one.inventoryConclusion!,
        by: named(one.concludedByUserId),
        at: one.signedAt.toISOString(),
        review: next?.step === 'REVIEWED' ? { by: named(next.reviewedByUserId!), at: next.signedAt.toISOString() } : null,
    };
}
