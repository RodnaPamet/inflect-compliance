/**
 * What a page and the Excel file read of a count compared on another day (Infleqt Audit
 * 7e): how it was made, what it adds up to, its lines and what the auditor decided about
 * them, and what the drawn lines say of the whole when the list is the count's own. What
 * every run has is `audit-inventory-runs.ts`'s; this is what only a comparison has. Read
 * only; who may see it is asked by the callers.
 */
import type { PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import type { ReopenedUnder } from '@/lib/audit-datasets/request-reopened';
import type { RunDecisionCode } from '@/lib/audit-inventory/runs';
import { projectionOf, type BookLine, type LineResult, type Projection } from '@/lib/audit-inventory/results';
import { COMPARISON_FORMULA_VERSION, COMPARISON_FOUND, COMPARISON_OUTCOMES, type ComparedBy, type ComparisonFigures, type ComparisonFound, type ComparisonOutcome, type ComparisonParameters, type ComparisonWarning, type ComparisonWhyNot } from '@/lib/audit-inventory/count-comparison';
import { COUNT_LINES_MAX } from '@/lib/audit-inventory/draw';
import { mayRecordInventory, mayReviewInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryCountRepository, type StoredCount, type StoredLine } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository, type StoredDecision, type StoredSignOff } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryRunRepository, type StoredResult, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import type { RequestContext } from '../types';
import { toBookLine, toDraw } from './audit-inventory-count-results';
import { peopleNamed, type Person } from './audit-inventory-records';
import { decidedAbout, differenceOf, reopenedUnderRun, runsStandOn, toConclusion, toRunBasics, type DecidedAbout, type RunBasics, type RunDecisionView } from './audit-inventory-runs';
import { signOffStanding } from './audit-inventory-sign-off';

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);
const text = (amount: { toFixed(): string } | null) => amount && amount.toFixed();
const ZERO = BigInt(0);

export const comparisonFiguresOf = (run: StoredRun) => run.figures as unknown as ComparisonFigures;
export const comparisonParametersOf = (run: StoredRun) => run.parameters as unknown as ComparisonParameters;

export interface CountOfRun {
    id: string;
    number: number;
    label: string;
    /** Its own list's day, when it has one. */
    listDay: string | null;
}

export interface ComparisonRunSummary extends RunBasics {
    procedure: 'COUNT_COMPARISON';
    parameters: ComparisonParameters;
    figures: ComparisonFigures;
    warnings: ComparisonWarning[];
    decided: Record<ComparisonFound, DecidedAbout>;
    count: CountOfRun;
    /** Something was recorded in the count since: compare again. */
    madeBeforeLastChange: boolean;
}

/** A line the whole cannot be said without, and why it says nothing. */
export interface LineNotCompared {
    outcome: ComparisonOutcome;
    rank: number;
    code: string | null;
    place: string;
    why: ComparisonWhyNot;
}

/** What a comparison said when somebody concluded about it. */
export interface ComparisonFiguresThen {
    outcomes: ComparisonFigures['outcomes'];
    decided: Record<ComparisonFound, DecidedAbout>;
    projection: Pick<Projection, 'why'> & { total: string | null; limit: string | null; verdict: string | null };
}

export interface ComparisonConclusionView {
    ordinal: number;
    text: string;
    by: Person;
    at: string;
    review: null | { by: Person; at: string };
    figures: ComparisonFiguresThen;
}

export interface ComparisonRunView extends ComparisonRunSummary {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    /** The data it stands on whose request was reopened after the import. Empty once it is set aside. */
    requestsReopened: ReopenedUnder[];
    formulasChanged: boolean;
    /** Null: the list is not the count's own, so nothing is said of the whole. */
    projection: Projection | null;
    /** How the count was drawn, for the sentence the projection is said in. Null with no projection. */
    draw: { method: string; certainty: number | null; tolerable: string | null } | null;
    /** The drawn lines that keep the whole from being said. */
    notCompared: LineNotCompared[];
    conclusions: ComparisonConclusionView[];
    conclusionOutOfDate: boolean;
    lastSignOff: number;
    standsOn: string;
    can: { record: boolean; review: boolean; export: boolean };
}

/** One line. Days are `YYYY-MM-DD`, quantities decimal text. */
export interface ComparisonResultRow {
    outcome: ComparisonOutcome;
    rank: number;
    lineId: string;
    code: string | null;
    name: string | null;
    group: string | null;
    unit: string | null;
    place: string;
    basis: BookLine['basis'] | null;
    counted: string | null;
    adjusted: string | null;
    edgeOn: string | null;
    moved: string | null;
    atListDay: string | null;
    listQuantity: string | null;
    listValue: string | null;
    difference: string | null;
    differenceValue: string | null;
    comparedBy: ComparedBy | null;
    whyNot: ComparisonWhyNot | null;
    signs: string[];
    /** The difference in quantity a decision is about. Null: nothing to decide. */
    about: string | null;
    decisions: RunDecisionView[];
    /** What is left of the difference after the last decision; all of it while there is none. */
    left: string | null;
    canDecide: boolean;
}

async function countsOf(db: PrismaTx, ctx: RequestContext, runs: readonly StoredRun[]): Promise<Map<string, StoredCount>> {
    const found = new Map<string, StoredCount>();
    for (const countId of new Set(runs.flatMap(({ countId }) => (countId === null ? [] : [countId])))) {
        const count = await AuditInventoryCountRepository.get(db, ctx, countId);
        if (count) found.set(count.id, count);
    }
    return found;
}

export async function toComparisonSummaries(db: PrismaTx, ctx: RequestContext, runs: readonly StoredRun[]): Promise<ComparisonRunSummary[]> {
    const basics = await toRunBasics(db, ctx, runs);
    const decided = await decidedAbout(db, ctx, runs.map(({ id }) => id), COMPARISON_FOUND);
    const counts = await countsOf(db, ctx, runs);
    const marks = await AuditInventoryCountRepository.markOfRecords(db, ctx, [...counts.keys()]);
    return runs.map((run, i) => {
        const count = counts.get(run.countId!)!;
        return {
            ...basics[i]!,
            procedure: 'COUNT_COMPARISON',
            parameters: comparisonParametersOf(run),
            figures: comparisonFiguresOf(run),
            warnings: run.warnings as ComparisonWarning[],
            decided: decided(run.id),
            count: { id: count.id, number: count.number, label: count.label, listDay: isoDay(count.listDay) },
            madeBeforeLastChange: (marks.get(count.id) ?? '') !== run.standsOn,
        };
    });
}

/** What the lines say of the whole, and the drawn lines that keep it from being said. Of the count's own list only. */
async function readProjection(db: PrismaTx, ctx: RequestContext, run: StoredRun, count: StoredCount): Promise<{ projection: Projection | null; draw: ComparisonRunView['draw']; notCompared: LineNotCompared[] }> {
    const draw = toDraw(count);
    if (!comparisonParametersOf(run).listIsCountsOwn || draw === null) return { projection: null, draw: null, notCompared: [] };
    const rows = await AuditInventoryRunRepository.allOf(db, ctx, run.id, COUNT_LINES_MAX * COMPARISON_OUTCOMES.length);
    const lines = new Map((await AuditInventoryCountRepository.lines(db, ctx, count.id)).map((line) => [line.id, line]));
    const decisions = await lastDecisions(db, ctx, run, rows);
    const all = rows.flatMap((row) => {
        const line = lines.get(row.countLineId!);
        if (!line) return [];
        const book: BookLine = { ...toBookLine(line), bookQuantity: text(row.listQuantity), bookValue: text(row.listValue), inList: 'YES' };
        return [{ line: book, result: lineResultOf(row, decisions.get(`${row.outcome}:${row.rank}`) ?? null), row, stored: line }];
    });
    const notCompared = all
        .filter(({ line, row }) => (line.basis === 'CERTAIN' || line.basis === 'DRAWN') && row.outcome === 'NOT_COMPARED')
        .slice(0, 50)
        .map(({ row, stored }) => ({ outcome: row.outcome as ComparisonOutcome, rank: row.rank, code: row.itemCode, place: stored.place, why: row.whyNot as ComparisonWhyNot }));
    return { projection: projectionOf(draw, all), draw: { method: draw.method, certainty: draw.certainty, tolerable: draw.tolerable }, notCompared };
}

/** A row as the rules of a count's results read it: what is left of its difference after what was explained. */
function lineResultOf(row: StoredResult, decision: StoredDecision | null): LineResult {
    const why = row.whyNot as ComparisonWhyNot | null;
    const state = why === 'TO_COUNT' ? 'TO_COUNT' : why === 'WITHDRAWN' ? 'WITHDRAWN' : row.signs.includes('NOT_COUNTED') ? 'NOT_COUNTED' : 'COUNTED';
    const difference = row.outcome === 'NOT_COMPARED' || row.atListDay === null || row.listQuantity === null ? null : toMillionths(row.atListDay.toFixed()) - toMillionths(row.listQuantity.toFixed());
    const stands = difference !== null && decision !== null && state === 'COUNTED' && toMillionths(decision.about.toFixed()) === difference;
    const error = difference === null ? null : stands ? difference - toMillionths(decision!.explained.toFixed()) : difference;
    const worth = (quantity: bigint | null) => {
        if (quantity === null || row.listQuantity === null || row.listValue === null) return null;
        const pieces = toMillionths(row.listQuantity.toFixed());
        if (pieces <= ZERO) return null;
        const amount = toMillionths(row.listValue.toFixed()) * quantity;
        return fromMillionths((amount * BigInt(2) + (amount < ZERO ? -pieces : pieces)) / (BigInt(2) * pieces));
    };
    return {
        state,
        counted: text(row.quantity),
        notClients: '0',
        damaged: '0',
        why: difference === null ? 'COUNT_NEEDS_COMPARISON' : null,
        difference: difference === null ? null : fromMillionths(difference),
        differenceValue: worth(difference),
        decision: decision && (stands ? 'STANDS' : 'OUT_OF_DATE'),
        error: error === null ? null : fromMillionths(error),
        errorValue: worth(error),
        checkedOtherwise: row.signs.includes('CHECKED_OTHERWISE'),
        saidOtherwise: false,
    };
}

async function lastDecisions(db: PrismaTx, ctx: RequestContext, run: StoredRun, rows: readonly StoredResult[]): Promise<Map<string, StoredDecision>> {
    const last = new Map<string, StoredDecision>();
    for (const outcome of COMPARISON_FOUND) {
        const ranks = rows.filter((row) => row.outcome === outcome).map(({ rank }) => rank);
        if (ranks.length === 0) continue;
        const read = await AuditInventoryJudgementRepository.decisionsOfResults(db, ctx, run.id, outcome, { from: Math.min(...ranks), to: Math.max(...ranks) });
        for (const one of read) last.set(`${outcome}:${one.resultRank}`, one);
    }
    return last;
}

export const comparisonFiguresThen = (view: Pick<ComparisonRunView, 'figures' | 'decided' | 'projection'>): ComparisonFiguresThen => ({
    outcomes: view.figures.outcomes,
    decided: view.decided,
    projection: {
        why: view.projection?.why ?? null,
        total: view.projection?.after?.total ?? null,
        limit: view.projection?.after?.limit?.amount ?? null,
        verdict: view.projection?.after?.verdict ?? null,
    },
});

export async function toComparisonView(db: PrismaTx, ctx: RequestContext, run: StoredRun): Promise<ComparisonRunView> {
    const audit = await db.audit.findFirstOrThrow({ where: { id: run.auditId, tenantId: ctx.tenantId }, select: { id: true, title: true, status: true } });
    const [summary] = await toComparisonSummaries(db, ctx, [run]);
    const count = (await AuditInventoryCountRepository.get(db, ctx, run.countId!))!;
    const standsOn = (await runsStandOn(db, ctx, [run])).get(run.id)!;
    const signOffs = await AuditInventoryJudgementRepository.signOffsOfRun(db, ctx, run.id);
    const named = await peopleNamed(db, signOffs.flatMap(({ concludedByUserId, reviewedByUserId }) => [concludedByUserId, reviewedByUserId]));
    const closed = isAuditReadOnly(audit.status);
    const open = !closed && run.setAsideAt === null;
    const { conclusion, outOfDate, review } = signOffStanding(signOffs, standsOn);
    const { projection, draw, notCompared } = await readProjection(db, ctx, run, count);
    return {
        ...summary!,
        audit,
        closed,
        requestsReopened: await reopenedUnderRun(db, ctx, run, count.datasetId),
        formulasChanged: run.formulaVersion !== COMPARISON_FORMULA_VERSION,
        projection,
        draw,
        notCompared,
        conclusions: signOffs.flatMap((one: StoredSignOff, i) => (one.step === 'CONCLUDED' ? [{ ...toConclusion(one, signOffs.slice(i + 1), named), figures: one.figures as unknown as ComparisonFiguresThen }] : [])).reverse(),
        conclusionOutOfDate: outOfDate,
        lastSignOff: signOffs.at(-1)?.ordinal ?? 0,
        standsOn,
        can: { record: open && mayRecordInventory(ctx), review: open && mayReviewInventory(ctx) && conclusion !== null && !outOfDate && review === null && conclusion.concludedByUserId !== ctx.userId, export: mayRecordInventory(ctx) },
    };
}

/** These rows of one outcome, with what was decided about each. `decidedUntil`: as a view of that moment was. */
export async function toComparisonRows(db: PrismaTx, ctx: RequestContext, run: StoredRun, rows: readonly StoredResult[], canDecide: boolean, decidedUntil?: Date | null): Promise<ComparisonResultRow[]> {
    if (rows.length === 0) return [];
    const [first, last] = [rows[0]!, rows.at(-1)!];
    const read = await AuditInventoryJudgementRepository.decisionsOfResults(db, ctx, run.id, first.outcome, { from: first.rank, to: last.rank });
    const decisions = Map.groupBy<number, StoredDecision>(decidedUntil === undefined ? read : read.filter(({ decidedAt }) => decidedUntil !== null && decidedAt <= decidedUntil), ({ resultRank }) => resultRank!);
    const named = await peopleNamed(db, [...decisions.values()].flat().map(({ decidedByUserId }) => decidedByUserId));
    const lines = new Map<string, StoredLine>((await AuditInventoryCountRepository.lines(db, ctx, run.countId!)).map((line) => [line.id, line]));
    return rows.map((row) => {
        const about = differenceOf(row);
        const decided = decisions.get(row.rank) ?? [];
        const latest = decided.at(-1);
        const line = lines.get(row.countLineId!);
        const difference = row.atListDay === null || row.listQuantity === null || row.outcome === 'NOT_COMPARED' ? null : fromMillionths(toMillionths(row.atListDay.toFixed()) - toMillionths(row.listQuantity.toFixed()));
        return {
            outcome: row.outcome as ComparisonOutcome,
            rank: row.rank,
            lineId: row.countLineId!,
            code: row.itemCode,
            name: row.itemName,
            group: row.productGroup,
            unit: row.unit,
            place: line?.place ?? '',
            basis: (line?.basis as BookLine['basis'] | undefined) ?? null,
            counted: text(row.quantity),
            adjusted: text(row.adjustedQuantity),
            edgeOn: isoDay(row.edgeOn),
            moved: text(row.movedQuantity),
            atListDay: text(row.atListDay),
            listQuantity: text(row.listQuantity),
            listValue: text(row.listValue),
            difference,
            differenceValue: text(row.value),
            comparedBy: row.comparedBy as ComparedBy | null,
            whyNot: row.whyNot as ComparisonWhyNot | null,
            signs: row.signs,
            about,
            decisions: decided.map((one) => ({ ordinal: one.ordinal, about: one.about.toFixed(), explained: one.explained.toFixed(), code: one.decisionCode as RunDecisionCode, note: one.inventoryDecisionNote, by: named(one.decidedByUserId), at: one.decidedAt.toISOString() })),
            left: about && fromMillionths(toMillionths(about) - toMillionths(latest ? latest.explained.toFixed() : '0')),
            canDecide: canDecide && about !== null,
        };
    });
}

export { COMPARISON_OUTCOMES };
