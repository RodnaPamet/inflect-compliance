/**
 * What a page and the Excel file read of a run (Infleqt Audit 7c): how it was made, what
 * it adds up to, its listed rows, what the auditor decided about them, and what a test
 * count of the same list found damaged. Read only; who may see it is asked by the callers.
 */
import { createHash } from 'crypto';
import type { PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import type { ReopenedUnder } from '@/lib/audit-datasets/request-reopened';
import { warningsToSay } from '@/lib/audit-datasets/warning-words';
import type { RunDecisionCode, RunProcedure, RunSetAsideCode } from '@/lib/audit-inventory/runs';
import {
    VALUATION_FORMULA_VERSION,
    VALUATION_FOUND,
    VALUATION_OUTCOMES,
    eachOf,
    foundOf,
    notTestedOf,
    signsFor,
    testedOf,
    type FoundOutcome,
    type PurchaseWhyNot,
    type SellingWhyNot,
    type TestedOf,
    type ValuationFigures,
    type ValuationOutcome,
    type ValuationParameters,
    type ValuationSign,
    type ValuationWarning,
} from '@/lib/audit-inventory/valuation';
import { mayRecordInventory, mayReviewInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryCountRepository } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository, type StoredDecision, type StoredSignOff } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository, type RunSourceRole, type StoredResult, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import type { RequestContext } from '../types';
import { requestsReopenedUnder } from './audit-dataset-request-reopened';
import { judgeStoredLines } from './audit-inventory-count-results';
import { peopleNamed, type Person } from './audit-inventory-records';
import { signOffStanding } from './audit-inventory-sign-off';

export { foundOf, notTestedOf, type FoundOutcome };

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);
const text = (amount: { toFixed(): string } | null) => amount && amount.toFixed();
const ZERO = BigInt(0);

// ─── What a page reads ───


/** What the last decisions about the listed rows of one outcome come to. Amounts without a sign. */
export interface DecidedAbout {
    /** Rows with a decision. */
    items: number;
    /** The differences they speak of, and how much of those is no error. */
    amount: string;
    explained: string;
}

/** A file a run was made from. */
export interface FileOfRun {
    datasetId: string;
    label: string;
    contentHash: string;
    /** Of the amounts in it. */
    currency: string | null;
    /** The day it shows, or the last one it covers. A price without a first day is of the price list's. */
    day: string;
    /** What the import said of it, for `warningSaid`. */
    warnings: string[];
    kind: string;
    /** Its rows were removed after the run, so they cannot be opened. */
    rowsRemoved: boolean;
    deleted: boolean;
}

/** Amounts are decimal text in the currency of the list, days `YYYY-MM-DD`. */
export interface RunSummary {
    id: string;
    number: number;
    procedure: RunProcedure;
    formulaVersion: number;
    list: FileOfRun;
    sources: Array<FileOfRun & { role: RunSourceRole }>;
    parameters: ValuationParameters;
    figures: ValuationFigures;
    warnings: ValuationWarning[];
    decided: Record<FoundOutcome, DecidedAbout>;
    /** The last conclusion about it. Null: none was given. */
    conclusion: null | { at: string; by: Person; outOfDate: boolean; reviewed: null | { at: string; by: Person } };
    setAside: null | { at: string; by: Person; code: RunSetAsideCode; note: string | null };
    madeAt: string;
    madeBy: Person;
}

/** Goods of one item that a test count of the same list found damaged. It judges nothing by itself. */
export interface DamagedAtCount {
    code: string;
    name: string | null;
    group: string | null;
    unit: string | null;
    /** The day the count was drawn for. */
    count: { id: string; number: number; label: string; countedOn: string };
    damaged: string;
    counted: string;
}

/** What a run said when somebody concluded about it. Its own figures never change; what was decided does. */
export interface RunFiguresThen {
    /** How much each comparison could look at. */
    tested: TestedOf;
    /** Of each outcome what was found, over every item, and what was decided. */
    found: Record<FoundOutcome, { items: number; amount: string; decided: DecidedAbout }>;
    notTested: { items: number; value: string; unknown: number };
    /** What test counts had found damaged: the item, the count, how much, of how much. */
    damaged: DamageMark[];
}
/** As it is kept with a conclusion and compared later. */
type DamageMark = [code: string, countId: string, damaged: string, counted: string];

/** What was recorded after the last conclusion. */
export interface ChangedSince {
    /** The last one first. */
    decisions: Array<{ outcome: FoundOutcome; rank: number; code: string; name: string | null; decision: RunDecisionCode; by: Person; at: string }>;
    /** There are more than these. */
    more: boolean;
    /** Items of which a test count now says something else about damage. */
    damaged: string[];
}

export interface RunConclusionView {
    /** What a review names. */
    ordinal: number;
    text: string;
    by: Person;
    at: string;
    review: null | { by: Person; at: string };
    figures: RunFiguresThen;
}

export interface RunView extends RunSummary {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    /** The data it stands on whose request was reopened after the import. Empty once it is set aside. */
    requestsReopened: ReopenedUnder[];
    /** The newest one over the same rows and some of the same groups, those set aside left out. Null: this one is. */
    newer: { id: string; number: number } | null;
    /** Its formulas are not those of today. */
    formulasChanged: boolean;
    /** By code. */
    damaged: Array<DamagedAtCount & { listed: Array<{ outcome: ValuationOutcome; rank: number }> }>;
    /** Every one, the last one first. Only the first one counts. */
    conclusions: RunConclusionView[];
    conclusionOutOfDate: boolean;
    /** Null: the last conclusion stands, or there is none. */
    changedSince: ChangedSince | null;
    /** The number of the last conclusion or review, 0 when there is none; sent with a conclusion. */
    lastSignOff: number;
    /** What a conclusion given now is given on; sent with it. */
    standsOn: string;
    can: {
        /** Decide, conclude and set aside. */
        record: boolean;
        review: boolean;
        /** Of a completed audit and of a run set aside too. */
        export: boolean;
    };
}

export interface RunDecisionView {
    ordinal: number;
    /** The difference, and how much of it is no error; both with their sign. */
    about: string;
    explained: string;
    code: RunDecisionCode;
    note: string;
    by: Person;
    at: string;
}

/** One listed item. Prices are for one piece, without VAT, in the currency of the list, and rounded to be shown. */
export interface ResultRow {
    outcome: ValuationOutcome;
    rank: number;
    code: string;
    name: string | null;
    group: string | null;
    unit: string | null;
    quantity: string | null;
    /** What it is carried at, and for one piece. */
    value: string | null;
    valueEach: string | null;
    signs: ValuationSign[];
    sellingWhyNot: SellingWhyNot | null;
    purchaseWhyNot: PurchaseWhyNot | null;
    /** The price on the list's day after the usual discount, or what it was sold for on average. Null day: from sales. */
    netPrice: string | null;
    priceOn: string | null;
    /** The lowest price after the list's day, when it is lower. */
    laterPrice: string | null;
    laterPriceOn: string | null;
    /** What the whole quantity can be sold for, less the costs of selling and completing, and for one piece. */
    realisable: string | null;
    realisableEach: string | null;
    excess: string | null;
    /** Without the sales that came back in full, which are the third. */
    quantitySold: string | null;
    quantityReturned: string | null;
    quantityCancelled: string | null;
    /** Credit and debit notes on the price alone, as the file has them. They are in the price. */
    priceCorrections: string | null;
    /** The lowest and the highest price of a line sold, as the file has them: with its VAT and in its currency. */
    priceLow: string | null;
    priceHigh: string | null;
    purchaseCost: string | null;
    purchaseOn: string | null;
    purchaseExcess: string | null;
    /** The list's amount less its quantity by its unit cost. Minus: the amount is less. */
    multiplied: string | null;
    /** What was worked with, as the files have it: `valuation-steps.ts` shows how. From sales, for the whole quantity sold; a cost, for `costPieces`. */
    priceInFile: string | null;
    laterPriceInFile: string | null;
    costInFile: string | null;
    costPieces: string | null;
    /** What `multiplied` was worked out from: the rows of the list with a quantity, a unit cost and an amount, added together. */
    rowsCompared: number | null;
    rowsQuantity: string | null;
    /** Of the only row. Null: there are several. */
    rowsUnitCost: string | null;
    rowsMultiplied: string | null;
    rowsAmount: string | null;
    /** The differences of the single rows, each without its sign. */
    rowsApart: string | null;
    damaged: DamagedAtCount[];
    /** The difference this outcome is about, with its sign; sent with a decision. Null: not tested, so there is nothing to decide. */
    about: string | null;
    /** The first one first. The last one counts. */
    decisions: RunDecisionView[];
    /** What is left of the difference as an error after the last decision; all of it while there is none. */
    left: string | null;
    canDecide: boolean;
}

// ─── Reading ───

const NOTHING_DECIDED: DecidedAbout = { items: 0, amount: '0', explained: '0' };

export const figuresOf = (run: StoredRun) => run.figures as unknown as ValuationFigures;
export const parametersOf = (run: StoredRun) => run.parameters as unknown as ValuationParameters;

/** The difference a row is about; the columns of the outcomes are its own. Null: there is nothing to decide. */
export function differenceOf(row: Pick<StoredResult, 'outcome' | 'excess' | 'purchaseExcess' | 'multiplied' | 'value' | 'atListDay' | 'listQuantity' | 'signs' | 'shortfall'>): string | null {
    switch (row.outcome) {
        // A count on another day: in quantity. Goods nobody saw are a whole error, which no decision explains.
        case 'SHORTAGE':
        case 'SURPLUS':
            if (row.atListDay === null || row.listQuantity === null || row.signs.includes('NOT_COUNTED')) return null;
            return fromMillionths(toMillionths(row.atListDay.toFixed()) - toMillionths(row.listQuantity.toFixed()));
        // An item that does not move has no difference: a decision speaks of what it is carried at (owner decision, 2026-12-30).
        case 'OBSOLETE':
        case 'SLOW':
        case 'MANY_YEARS_OF_STOCK': {
            // Goods carried at nothing need no writing down.
            const value = text(row.value);
            return value === null || toMillionths(value) === ZERO ? null : value;
        }
        case 'ABOVE_SELLING_PRICE':
            return text(row.excess);
        case 'ABOVE_LAST_PURCHASE':
            return text(row.purchaseExcess);
        case 'DOES_NOT_MULTIPLY':
            return text(row.multiplied);
        // A margin exception speaks of its shortfall (owner decision, 1 January 2027); a move's has a sign.
        case 'NEGATIVE':
        case 'BELOW_COST':
        case 'THIN':
        case 'SHARP_MOVE': {
            const shortfall = text(row.shortfall);
            return shortfall === null || toMillionths(shortfall) === ZERO ? null : shortfall;
        }
        default:
            return null;
    }
}

/** What the test counts of the audit that were drawn from the same rows found damaged, those set aside left out. By code, then by count. */
export async function readDamaged(db: PrismaTx, ctx: RequestContext, auditId: string, contentHash: string): Promise<DamagedAtCount[]> {
    const counts = (await AuditInventoryCountRepository.drawsOf(db, ctx, auditId)).filter(({ setAsideAt, datasetHash }) => setAsideAt === null && datasetHash === contentHash);
    const ids = counts.map(({ id }) => id);
    const codes = [...new Set((await AuditInventoryCountRepository.linesWithDamage(db, ctx, ids)).map(({ itemCode }) => itemCode!))];
    // The whole of an item, in all its places, is what the damaged part is said of.
    const judged = await judgeStoredLines(db, ctx, counts, await AuditInventoryCountRepository.linesOfItems(db, ctx, ids, codes));
    const countOf = new Map(counts.map((count) => [count.id, count]));
    const sum = (amounts: ReadonlyArray<string | null>) => amounts.reduce((all, amount) => all + toMillionths(amount ?? '0'), ZERO);
    const found = [...Map.groupBy(judged, ({ line }) => JSON.stringify([line.countId, line.itemCode])).values()].flatMap((lines): DamagedAtCount[] => {
        const damaged = sum(lines.map(({ result }) => result.damaged));
        if (damaged === ZERO) return [];
        const { countId, itemCode, itemName, productGroup, unit } = lines[0]!.line;
        const { number, label, countedOn } = countOf.get(countId)!;
        return [{ code: itemCode!, name: itemName, group: productGroup, unit, count: { id: countId, number, label, countedOn: isoDay(countedOn)! }, damaged: fromMillionths(damaged), counted: fromMillionths(sum(lines.map(({ result }) => result.counted))) }];
    });
    return found.sort((a, b) => Buffer.compare(Buffer.from(a.code), Buffer.from(b.code)) || a.count.number - b.count.number);
}

/** As what a conclusion stands on has it, and as it is kept with one. */
const toMark = ({ code, count, damaged, counted }: DamagedAtCount): DamageMark => [code, count.id, damaged, counted];

/** Of the groups the run judged. */
const damagedIn = (run: StoredRun, damaged: readonly DamagedAtCount[]): DamagedAtCount[] => {
    const { groups } = parametersOf(run);
    return groups === null ? [...damaged] : damaged.filter(({ group }) => groups.includes(group));
};

/**
 * What a conclusion about each of these runs would stand on: the run, which never
 * changes, the decisions about its rows, and what the counts of its list found damaged.
 */
export async function runsStandOn(db: PrismaTx, ctx: RequestContext, runs: readonly StoredRun[]): Promise<Map<string, string>> {
    const decisions = await AuditInventoryJudgementRepository.markOfRunDecisions(db, ctx, runs.map(({ id }) => id));
    // A comparison stands on what was recorded in its count too.
    const counted = await AuditInventoryCountRepository.markOfRecords(db, ctx, [...new Set(runs.flatMap(({ countId }) => (countId === null ? [] : [countId])))]);
    const damaged = new Map<string, DamagedAtCount[]>();
    for (const { auditId, stockDatasetHash, procedure } of runs) {
        if (procedure !== 'VALUATION') continue;
        const key = JSON.stringify([auditId, stockDatasetHash]);
        if (!damaged.has(key)) damaged.set(key, await readDamaged(db, ctx, auditId, stockDatasetHash));
    }
    return new Map(
        runs.map((run) => {
            // What a count found damaged is said beside a valuation, and of no other procedure.
            const found = run.procedure === 'VALUATION' ? damagedIn(run, damaged.get(JSON.stringify([run.auditId, run.stockDatasetHash]))!).map(toMark) : [];
            const count = run.countId === null ? [] : [counted.get(run.countId) ?? ''];
            return [run.id, createHash('sha256').update(JSON.stringify([run.id, decisions.get(run.id) ?? '', found, ...count])).digest('hex')];
        }),
    );
}

/** What the last decisions about the listed rows of each of these outcomes come to, by run. */
export async function decidedAbout<Outcome extends string = FoundOutcome>(db: PrismaTx, ctx: RequestContext, runIds: readonly string[], outcomes: readonly Outcome[] = VALUATION_FOUND as readonly string[] as readonly Outcome[]): Promise<(runId: string) => Record<Outcome, DecidedAbout>> {
    const decided = await AuditInventoryJudgementRepository.decidedOf(db, ctx, runIds);
    return (runId) =>
        Object.fromEntries(
            outcomes.map((outcome) => {
                const its = decided.find((one) => one.runId === runId && one.outcome === outcome);
                return [outcome, its ? { items: its.items, amount: its.about, explained: its.explained } : NOTHING_DECIDED];
            }),
        ) as Record<Outcome, DecidedAbout>;
}

/** What every run has, whatever its procedure: how it was made and from what, and what was concluded and set aside. */
export interface RunBasics {
    id: string;
    number: number;
    procedure: RunProcedure;
    formulaVersion: number;
    list: FileOfRun;
    sources: Array<FileOfRun & { role: RunSourceRole }>;
    conclusion: RunSummary['conclusion'];
    setAside: RunSummary['setAside'];
    madeAt: string;
    madeBy: Person;
}

/** Of these runs, in their order. */
export async function toRunBasics(db: PrismaTx, ctx: RequestContext, runs: readonly StoredRun[]): Promise<RunBasics[]> {
    const ids = runs.map(({ id }) => id);
    const called = await AuditInventoryReadRepository.namesOf(db, ctx, [...new Set(runs.flatMap(({ stockDatasetId, sources }) => [stockDatasetId, ...sources.map(({ datasetId }) => datasetId)]))]);
    const fileOf = (datasetId: string, contentHash: string): FileOfRun => {
        const { label = '', currency = null, periodEnd = null, warnings = [], roundedCells = null, datasetKind: kind = '', linesRemovedAt = null, deleted = true } = called.get(datasetId) ?? {};
        return { datasetId, label, contentHash, currency, day: isoDay(periodEnd) ?? '', warnings: warningsToSay({ warnings, roundedCells }), kind, rowsRemoved: linesRemovedAt !== null, deleted };
    };
    const standsOn = await runsStandOn(db, ctx, runs);
    const signOffs = Map.groupBy(await AuditInventoryJudgementRepository.signOffMarksOfRuns(db, ctx, ids), ({ runId }) => runId!);
    const signed = new Map(ids.map((id) => [id, signOffStanding(signOffs.get(id) ?? [], standsOn.get(id)!)]));
    const named = await peopleNamed(db, [
        ...runs.flatMap(({ createdByUserId, setAsideByUserId }) => [createdByUserId, setAsideByUserId]),
        ...[...signed.values()].flatMap(({ conclusion, review }) => [conclusion && conclusion.concludedByUserId, review && review.reviewedByUserId]),
    ]);
    return runs.map((run) => {
        const { conclusion, outOfDate, review } = signed.get(run.id)!;
        return {
            id: run.id,
            number: run.number,
            procedure: run.procedure as RunProcedure,
            formulaVersion: run.formulaVersion,
            list: { ...fileOf(run.stockDatasetId, run.stockDatasetHash), day: isoDay(run.asAtOn)!, currency: run.currency },
            sources: run.sources.map(({ role, datasetId, contentHash }) => ({ role: role as RunSourceRole, ...fileOf(datasetId, contentHash) })),
            conclusion: conclusion && { at: conclusion.signedAt.toISOString(), by: named(conclusion.concludedByUserId), outOfDate, reviewed: review && { at: review.signedAt.toISOString(), by: named(review.reviewedByUserId!) } },
            setAside: run.setAsideAt && { at: run.setAsideAt.toISOString(), by: named(run.setAsideByUserId!), code: run.setAsideCode as RunSetAsideCode, note: run.setAsideNote },
            madeAt: run.createdAt.toISOString(),
            madeBy: named(run.createdByUserId),
        };
    });
}

/** A comparison names its count's list too: that is what its lines were drawn from. */
export const reopenedUnderRun = (db: PrismaTx, ctx: RequestContext, run: StoredRun, countDatasetId: string | null = null): Promise<ReopenedUnder[]> =>
    requestsReopenedUnder(db, ctx, run, [run.stockDatasetId, ...run.sources.map(({ datasetId }) => datasetId), countDatasetId]);

export async function toRunSummaries(db: PrismaTx, ctx: RequestContext, runs: readonly StoredRun[]): Promise<RunSummary[]> {
    const basics = await toRunBasics(db, ctx, runs);
    const decided = await decidedAbout(db, ctx, runs.map(({ id }) => id));
    return runs.map((run, i) => ({ ...basics[i]!, parameters: parametersOf(run), figures: figuresOf(run), warnings: run.warnings as ValuationWarning[], decided: decided(run.id) }));
}

export const runFiguresThen = (view: Pick<RunView, 'figures' | 'decided' | 'damaged'>): RunFiguresThen => ({
    found: Object.fromEntries(VALUATION_FOUND.map((outcome) => [outcome, { ...foundOf(view.figures, outcome), decided: view.decided[outcome] }])) as RunFiguresThen['found'],
    tested: testedOf(view.figures),
    notTested: notTestedOf(view.figures),
    damaged: view.damaged.map(toMark),
});

/** Of each run, more than this many decisions after a conclusion are only said to be there. */
const DECISIONS_SHOWN = 50;

async function readChangedSince(db: PrismaTx, ctx: RequestContext, run: StoredRun, conclusion: StoredSignOff, damaged: readonly DamagedAtCount[]): Promise<ChangedSince> {
    const later = await AuditInventoryJudgementRepository.decisionsAfter(db, ctx, run.id, conclusion.signedAt, DECISIONS_SHOWN + 1);
    const shown = later.slice(0, DECISIONS_SHOWN);
    const named = await peopleNamed(db, shown.map(({ decidedByUserId }) => decidedByUserId));
    const asText = (marks: readonly DamageMark[]) => new Map(marks.map((mark) => [JSON.stringify(mark), mark[0]]));
    const [then, now] = [asText((conclusion.figures as unknown as RunFiguresThen).damaged), asText(damaged.map(toMark))];
    return {
        decisions: shown.map(({ resultOutcome, resultRank, decisionCode, decidedByUserId, decidedAt, result }) => ({
            outcome: resultOutcome as FoundOutcome,
            rank: resultRank!,
            code: result!.itemCode!,
            name: result!.itemName,
            decision: decisionCode as RunDecisionCode,
            by: named(decidedByUserId),
            at: decidedAt.toISOString(),
        })),
        more: later.length > DECISIONS_SHOWN,
        damaged: [...new Set([...[...now].filter(([mark]) => !then.has(mark)), ...[...then].filter(([mark]) => !now.has(mark))].map(([, code]) => code))],
    };
}

/** Whether two of them judged the same goods, at least in part. */
const overlaps = (one: ValuationParameters, other: ValuationParameters) => one.groups === null || other.groups === null || one.groups.some((group) => other.groups!.includes(group));

export const toConclusion = (one: StoredSignOff, after: readonly StoredSignOff[], named: (id: string) => Person): RunConclusionView => {
    // Of this one, never of one before or after it.
    const next = after[0];
    return {
        ordinal: one.ordinal,
        text: one.inventoryConclusion!,
        by: named(one.concludedByUserId),
        at: one.signedAt.toISOString(),
        review: next?.step === 'REVIEWED' ? { by: named(next.reviewedByUserId!), at: next.signedAt.toISOString() } : null,
        figures: one.figures as unknown as RunFiguresThen,
    };
};

export async function toRunView(db: PrismaTx, ctx: RequestContext, run: StoredRun): Promise<RunView> {
    const audit = await db.audit.findFirstOrThrow({ where: { id: run.auditId, tenantId: ctx.tenantId }, select: { id: true, title: true, status: true } });
    const [summary] = await toRunSummaries(db, ctx, [run]);
    const standsOn = (await runsStandOn(db, ctx, [run])).get(run.id)!;
    const signOffs = await AuditInventoryJudgementRepository.signOffsOfRun(db, ctx, run.id);
    const damaged = damagedIn(run, await readDamaged(db, ctx, run.auditId, run.stockDatasetHash));
    const listed = Map.groupBy(await AuditInventoryRunRepository.outcomesOf(db, ctx, run.id, [...new Set(damaged.map(({ code }) => code))], VALUATION_OUTCOMES.length), ({ itemCode }) => itemCode!);
    const named = await peopleNamed(db, signOffs.flatMap(({ concludedByUserId, reviewedByUserId }) => [concludedByUserId, reviewedByUserId]));
    const closed = isAuditReadOnly(audit.status);
    const open = !closed && run.setAsideAt === null;
    const { conclusion, outOfDate, review } = signOffStanding(signOffs, standsOn);
    const newer = (await AuditInventoryRunRepository.madeAfter(db, ctx, run)).find(({ parameters }) => overlaps(parametersOf(run), parameters as unknown as ValuationParameters));
    return {
        ...summary!,
        audit,
        closed,
        requestsReopened: await reopenedUnderRun(db, ctx, run),
        newer: newer ? { id: newer.id, number: newer.number } : null,
        formulasChanged: run.formulaVersion !== VALUATION_FORMULA_VERSION,
        damaged: damaged.map((one) => ({ ...one, listed: (listed.get(one.code) ?? []).map(({ outcome, rank }) => ({ outcome: outcome as ValuationOutcome, rank })) })),
        conclusions: signOffs.flatMap((one, i) => (one.step === 'CONCLUDED' ? [toConclusion(one, signOffs.slice(i + 1), named)] : [])).reverse(),
        conclusionOutOfDate: outOfDate,
        changedSince: conclusion !== null && outOfDate ? await readChangedSince(db, ctx, run, conclusion, damaged) : null,
        lastSignOff: signOffs.at(-1)?.ordinal ?? 0,
        standsOn,
        can: { record: open && mayRecordInventory(ctx), review: open && mayReviewInventory(ctx) && conclusion !== null && !outOfDate && review === null && conclusion.concludedByUserId !== ctx.userId, export: mayRecordInventory(ctx) },
    };
}

/** How everything of a run is read in parts: with one reading of the damaged goods, and as its view was. */
export interface AsOfView {
    /** Of its list, as `readDamaged` gives them: as much work for one row as for all. */
    damaged: readonly DamagedAtCount[];
    /** Decisions after this moment are not in the view. Null: there were none. */
    decidedUntil: Date | null;
}
/** These rows of one outcome of a run, with what was decided about each. */
export async function toResultRows(db: PrismaTx, ctx: RequestContext, run: StoredRun, rows: readonly StoredResult[], canDecide: boolean, asOf?: AsOfView): Promise<ResultRow[]> {
    if (rows.length === 0) return [];
    const [first, last] = [rows[0]!, rows.at(-1)!];
    const read = await AuditInventoryJudgementRepository.decisionsOfResults(db, ctx, run.id, first.outcome, { from: first.rank, to: last.rank });
    const decisions = Map.groupBy<number, StoredDecision>(asOf ? read.filter(({ decidedAt }) => asOf.decidedUntil !== null && decidedAt <= asOf.decidedUntil) : read, ({ resultRank }) => resultRank!);
    const named = await peopleNamed(db, [...decisions.values()].flat().map(({ decidedByUserId }) => decidedByUserId));
    const damaged = Map.groupBy(asOf?.damaged ?? (await readDamaged(db, ctx, run.auditId, run.stockDatasetHash)), ({ code }) => code);
    return rows.map((row) => {
        const about = differenceOf(row);
        const decided = decisions.get(row.rank) ?? [];
        const latest = decided.at(-1);
        const its = damaged.get(row.itemCode!) ?? [];
        const [quantity, value, realisable] = [text(row.quantity), text(row.value), text(row.realisable)];
        return {
            outcome: row.outcome as ValuationOutcome,
            rank: row.rank,
            code: row.itemCode!,
            name: row.itemName,
            group: row.productGroup,
            unit: row.unit,
            quantity,
            value,
            valueEach: eachOf(value, quantity),
            signs: signsFor(row.outcome as ValuationOutcome, [...(row.signs as ValuationSign[]), ...(its.length > 0 ? (['DAMAGED_AT_COUNT'] as const) : [])]),
            sellingWhyNot: row.sellingWhyNot as SellingWhyNot | null,
            purchaseWhyNot: row.purchaseWhyNot as PurchaseWhyNot | null,
            netPrice: text(row.netPrice),
            priceOn: isoDay(row.priceOn),
            laterPrice: text(row.laterPrice),
            laterPriceOn: isoDay(row.laterPriceOn),
            realisable,
            realisableEach: eachOf(realisable, quantity),
            excess: text(row.excess),
            quantitySold: text(row.quantitySold),
            quantityReturned: text(row.quantityReturned),
            quantityCancelled: text(row.quantityCancelled),
            priceCorrections: text(row.priceCorrections),
            priceLow: text(row.priceLow),
            priceHigh: text(row.priceHigh),
            purchaseCost: text(row.purchaseCost),
            purchaseOn: isoDay(row.purchaseOn),
            purchaseExcess: text(row.purchaseExcess),
            multiplied: text(row.multiplied),
            priceInFile: text(row.priceInFile),
            laterPriceInFile: text(row.laterPriceInFile),
            costInFile: text(row.costInFile),
            costPieces: text(row.costPieces),
            rowsCompared: row.rowsCompared,
            rowsQuantity: text(row.rowsQuantity),
            rowsUnitCost: text(row.rowsUnitCost),
            rowsMultiplied: text(row.rowsMultiplied),
            rowsAmount: text(row.rowsAmount),
            rowsApart: text(row.rowsApart),
            damaged: its,
            about,
            decisions: decided.map((one) => ({ ordinal: one.ordinal, about: one.about.toFixed(), explained: one.explained.toFixed(), code: one.decisionCode as RunDecisionCode, note: one.inventoryDecisionNote, by: named(one.decidedByUserId), at: one.decidedAt.toISOString() })),
            left: about && fromMillionths(toMillionths(about) - toMillionths(latest ? latest.explained.toFixed() : '0')),
            canDecide: canDecide && about !== null,
        };
    });
}
