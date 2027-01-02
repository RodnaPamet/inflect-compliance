/**
 * What a page reads of a margin (Infleqt Audit 8a, 8b): how it was made, what it adds up to
 * by period and by product group, its listed products with their periods, and its exceptions
 * with what the auditor decided about them. What every run has is `audit-inventory-runs.ts`'s.
 * Read only; who may see it is asked by the callers.
 */
import type { PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import type { ReopenedUnder } from '@/lib/audit-datasets/request-reopened';
import type { RunDecisionCode } from '@/lib/audit-inventory/runs';
import {
    MARGIN_FORMULA_VERSION,
    MARGIN_FOUND,
    type MarginCell,
    type MarginFigures,
    type MarginFound,
    type MarginOutcome,
    type MarginParameters,
    type MarginWarning,
} from '@/lib/audit-inventory/margin';
import { reconcileMargin, type MarginReconciliation } from '@/lib/audit-inventory/margin-reconcile';
import { mayRecordInventory, mayReviewInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryJudgementRepository, type StoredDecision, type StoredSignOff } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryRunRepository, type StoredResult, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import type { RequestContext } from '../types';
import { peopleNamed, type Person } from './audit-inventory-records';
import { decidedAbout, differenceOf, reopenedUnderRun, runsStandOn, toConclusion, toRunBasics, type DecidedAbout, type RunBasics, type RunDecisionView } from './audit-inventory-runs';
import { signOffStanding } from './audit-inventory-sign-off';

const text = (amount: { toFixed(): string } | null) => amount && amount.toFixed();
const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);

/** What a margin run stored has, asked of it rather than assumed: another procedure's run has other members. */
const has = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) && keys.every((key) => key in value);
const isFigures = (value: unknown): value is MarginFigures => has(value, ['all', 'periods', 'groups', 'otherGroups', 'listed']);
const isParameters = (value: unknown): value is MarginParameters => has(value, ['period', 'groups', 'vatRate', 'purchases']);
const isCells = (value: unknown): value is MarginCell[] => Array.isArray(value) && value.every((cell) => has(cell, ['startOn', 'lines', 'revenue', 'cost', 'margin']));

export function marginFiguresOf(run: StoredRun): MarginFigures {
    if (!isFigures(run.figures)) throw new Error('These are not the figures of a margin');
    return run.figures;
}
export function marginParametersOf(run: StoredRun): MarginParameters {
    if (!isParameters(run.parameters)) throw new Error('These are not the settings of a margin');
    return run.parameters;
}
function periodsOf(row: StoredResult): MarginCell[] {
    if (!isCells(row.periods)) throw new Error('These are not the periods of a margin');
    return row.periods;
}

export interface MarginRunSummary extends RunBasics {
    procedure: 'MARGIN';
    parameters: MarginParameters;
    figures: MarginFigures;
    warnings: MarginWarning[];
    /** Of each exception, what was decided. */
    decided: Record<MarginFound, DecidedAbout>;
    /** Whether its figures add up to what the import summed of the sales file, and within themselves (8H). */
    reconciled: MarginReconciliation;
}

/** What a margin said when somebody concluded about it. */
export interface MarginFiguresThen {
    all: { items: number; revenue: string; cost: string; margin: string | null };
    found: Record<MarginFound, { items: number; shortfall: string; decided: DecidedAbout }>;
}

export interface MarginConclusionView {
    ordinal: number;
    text: string;
    by: Person;
    at: string;
    review: null | { by: Person; at: string };
    figures: MarginFiguresThen;
}

export interface MarginChangedSince {
    /** The last one first. */
    decisions: Array<{
        outcome: MarginFound;
        rank: number;
        code: string;
        name: string | null;
        decision: RunDecisionCode;
        by: Person;
        at: string;
    }>;
    more: boolean;
}

export interface MarginRunView extends MarginRunSummary {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    /** The data it stands on whose request was reopened after the import. Empty once it is set aside. */
    requestsReopened: ReopenedUnder[];
    /** The newest one over the same sales, those set aside left out. Null: this one is. */
    newer: { id: string; number: number } | null;
    formulasChanged: boolean;
    conclusions: MarginConclusionView[];
    conclusionOutOfDate: boolean;
    changedSince: MarginChangedSince | null;
    lastSignOff: number;
    standsOn: string;
    can: { record: boolean; review: boolean; export: boolean };
}

/** One listed product, and what it sold in each period. Amounts decimal text. */
export interface MarginResultRow {
    outcome: MarginOutcome;
    rank: number;
    code: string;
    name: string | null;
    group: string | null;
    unit: string | null;
    quantity: string;
    revenue: string;
    cost: string;
    margin: string | null;
    lines: number;
    revenueLines: number;
    costedLines: number;
    purchaseCostedLines: number;
    periods: MarginCell[];
    /** Of an exception: what a decision speaks of, with its sign (a move's can be below nothing). Null for a listed product. */
    shortfall: string | null;
    /** BELOW_COST: its lines sold below their own cost. */
    belowCostLines: number | null;
    /** SHARP_MOVE: the first days of the two periods. */
    movedFromOn: string | null;
    movedToOn: string | null;
    decisions: RunDecisionView[];
    /** What is left of the shortfall as a misstatement after the last decision; all of it while there is none. */
    left: string | null;
    canDecide: boolean;
}

export async function toMarginSummaries(db: PrismaTx, ctx: RequestContext, runs: readonly StoredRun[]): Promise<MarginRunSummary[]> {
    const basics = await toRunBasics(db, ctx, runs);
    const decided = await decidedAbout(
        db,
        ctx,
        runs.map(({ id }) => id),
        MARGIN_FOUND,
    );
    const totals = await AuditInventoryReadRepository.totalsOf(db, ctx, [...new Set(runs.map(({ stockDatasetId }) => stockDatasetId))]);
    return runs.map((run, i) => {
        const [parameters, figures] = [marginParametersOf(run), marginFiguresOf(run)];
        const file = totals.get(run.stockDatasetId);
        return {
            ...basics[i]!,
            procedure: 'MARGIN',
            parameters,
            figures,
            warnings: run.warnings as MarginWarning[],
            decided: decided(run.id),
            reconciled: reconcileMargin(
                figures,
                parameters,
                file ? { rowsStored: file.rowsStored, valueTotal: text(file.valueTotal), valueMissingRows: file.valueMissingRows, costValueTotal: text(file.costValueTotal), costMissingRows: file.costMissingRows } : null,
            ),
        };
    });
}

const NONE_FOUND = { items: 0, kept: 0, shortfall: '0' };

export const marginFiguresThen = (view: Pick<MarginRunView, 'figures' | 'decided'>): MarginFiguresThen => {
    const { all, found } = view.figures;
    return {
        all: {
            items: all.items,
            revenue: all.revenue,
            cost: all.cost,
            margin: all.margin,
        },
        found: Object.fromEntries(
            MARGIN_FOUND.map((outcome) => [
                outcome,
                {
                    items: (found?.[outcome] ?? NONE_FOUND).items,
                    shortfall: (found?.[outcome] ?? NONE_FOUND).shortfall,
                    decided: view.decided[outcome],
                },
            ]),
        ) as MarginFiguresThen['found'],
    };
};

const isFiguresThen = (value: unknown): value is MarginFiguresThen => has(value, ['all', 'found']);
const figuresThenOf = (signOff: StoredSignOff): MarginFiguresThen => {
    if (!isFiguresThen(signOff.figures)) throw new Error('These are not the figures of a margin');
    return signOff.figures;
};

const DECISIONS_SHOWN = 50;
const isFound = (outcome: string): outcome is MarginFound => (MARGIN_FOUND as readonly string[]).includes(outcome);

async function readChangedSince(db: PrismaTx, ctx: RequestContext, run: StoredRun, conclusion: StoredSignOff): Promise<MarginChangedSince> {
    const later = await AuditInventoryJudgementRepository.decisionsAfter(db, ctx, run.id, conclusion.signedAt, DECISIONS_SHOWN + 1);
    const shown = later.slice(0, DECISIONS_SHOWN);
    const named = await peopleNamed(
        db,
        shown.map(({ decidedByUserId }) => decidedByUserId),
    );
    return {
        decisions: shown.flatMap(({ resultOutcome, resultRank, decisionCode, decidedByUserId, decidedAt, result }) =>
            resultOutcome !== null && isFound(resultOutcome)
                ? [
                      {
                          outcome: resultOutcome,
                          rank: resultRank!,
                          code: result!.itemCode!,
                          name: result!.itemName,
                          decision: decisionCode as RunDecisionCode,
                          by: named(decidedByUserId),
                          at: decidedAt.toISOString(),
                      },
                  ]
                : [],
        ),
        more: later.length > DECISIONS_SHOWN,
    };
}

export async function toMarginView(db: PrismaTx, ctx: RequestContext, run: StoredRun): Promise<MarginRunView> {
    const audit = await db.audit.findFirstOrThrow({
        where: { id: run.auditId, tenantId: ctx.tenantId },
        select: { id: true, title: true, status: true },
    });
    const [summary] = await toMarginSummaries(db, ctx, [run]);
    const standsOn = (await runsStandOn(db, ctx, [run])).get(run.id)!;
    const signOffs = await AuditInventoryJudgementRepository.signOffsOfRun(db, ctx, run.id);
    const named = await peopleNamed(
        db,
        signOffs.flatMap(({ concludedByUserId, reviewedByUserId }) => [concludedByUserId, reviewedByUserId]),
    );
    const closed = isAuditReadOnly(audit.status);
    const open = !closed && run.setAsideAt === null;
    const { conclusion, outOfDate, review } = signOffStanding(signOffs, standsOn);
    const newer = (await AuditInventoryRunRepository.madeAfter(db, ctx, run))[0];
    return {
        ...summary!,
        audit,
        closed,
        requestsReopened: await reopenedUnderRun(db, ctx, run),
        newer: newer ? { id: newer.id, number: newer.number } : null,
        formulasChanged: run.formulaVersion !== MARGIN_FORMULA_VERSION,
        conclusions: signOffs
            .flatMap((one, i) =>
                one.step === 'CONCLUDED'
                    ? [
                          {
                              ...toConclusion(one, signOffs.slice(i + 1), named),
                              figures: figuresThenOf(one),
                          },
                      ]
                    : [],
            )
            .reverse(),
        conclusionOutOfDate: outOfDate,
        changedSince: conclusion !== null && outOfDate ? await readChangedSince(db, ctx, run, conclusion) : null,
        lastSignOff: signOffs.at(-1)?.ordinal ?? 0,
        standsOn,
        can: {
            record: open && mayRecordInventory(ctx),
            review: open && mayReviewInventory(ctx) && conclusion !== null && !outOfDate && review === null && conclusion.concludedByUserId !== ctx.userId,
            export: mayRecordInventory(ctx),
        },
    };
}

/** These rows of one outcome of a margin, with what was decided about each. `decidedUntil`: as a view of that moment was. */
export async function toMarginRows(db: PrismaTx, ctx: RequestContext, run: StoredRun, rows: readonly StoredResult[], canDecide: boolean, decidedUntil?: Date | null): Promise<MarginResultRow[]> {
    if (rows.length === 0) return [];
    const [first, last] = [rows[0]!, rows.at(-1)!];
    const read = isFound(first.outcome) ? await AuditInventoryJudgementRepository.decisionsOfResults(db, ctx, run.id, first.outcome, { from: first.rank, to: last.rank }) : [];
    const decisions = Map.groupBy<number, StoredDecision>(
        decidedUntil === undefined ? read : read.filter(({ decidedAt }) => decidedUntil !== null && decidedAt <= decidedUntil),
        ({ resultRank }) => resultRank!,
    );
    const named = await peopleNamed(
        db,
        [...decisions.values()].flat().map(({ decidedByUserId }) => decidedByUserId),
    );
    return rows.map((row) => {
        const about = differenceOf(row);
        const decided = decisions.get(row.rank) ?? [];
        const latest = decided.at(-1);
        return {
            outcome: row.outcome as MarginOutcome,
            rank: row.rank,
            code: row.itemCode!,
            name: row.itemName,
            group: row.productGroup,
            unit: row.unit,
            quantity: text(row.quantity)!,
            revenue: text(row.value)!,
            cost: text(row.cost)!,
            margin: text(row.margin),
            lines: row.lines!,
            revenueLines: row.revenueLines!,
            costedLines: row.costedLines!,
            purchaseCostedLines: row.purchaseCostedLines!,
            periods: periodsOf(row),
            shortfall: text(row.shortfall),
            belowCostLines: row.belowCostLines,
            movedFromOn: isoDay(row.movedFromOn),
            movedToOn: isoDay(row.movedToOn),
            decisions: decided.map((one) => ({
                ordinal: one.ordinal,
                about: one.about.toFixed(),
                explained: one.explained.toFixed(),
                code: one.decisionCode as RunDecisionCode,
                note: one.inventoryDecisionNote,
                by: named(one.decidedByUserId),
                at: one.decidedAt.toISOString(),
            })),
            left: about && fromMillionths(toMillionths(about) - toMillionths(latest ? latest.explained.toFixed() : '0')),
            canDecide: canDecide && about !== null,
        };
    });
}
