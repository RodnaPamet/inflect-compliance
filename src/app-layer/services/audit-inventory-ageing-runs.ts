/**
 * What a page and the Excel file read of an ageing (Infleqt Audit 7d): how it was made,
 * what it adds up to, its listed items and what the auditor decided about them. What
 * every run has is `audit-inventory-runs.ts`'s; this is what only an ageing has. Read
 * only; who may see it is asked by the callers.
 */
import type { PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import type { ReopenedUnder } from '@/lib/audit-datasets/request-reopened';
import type { RunDecisionCode } from '@/lib/audit-inventory/runs';
import { AGEING_FORMULA_VERSION, AGEING_FOUND, AGEING_OUTCOMES, type AgeingFigures, type AgeingFound, type AgeingOutcome, type AgeingParameters, type AgeingWarning, type AgeingWhyNot } from '@/lib/audit-inventory/ageing';
import { mayRecordInventory, mayReviewInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryJudgementRepository, type StoredDecision, type StoredSignOff } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryRunRepository, type StoredResult, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import type { RequestContext } from '../types';
import { peopleNamed, type Person } from './audit-inventory-records';
import { decidedAbout, differenceOf, reopenedUnderRun, runsStandOn, toConclusion, toRunBasics, type DecidedAbout, type RunBasics, type RunDecisionView } from './audit-inventory-runs';
import { signOffStanding } from './audit-inventory-sign-off';

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);
const text = (amount: { toFixed(): string } | null) => amount && amount.toFixed();

export const ageingFiguresOf = (run: StoredRun) => run.figures as unknown as AgeingFigures;
export const ageingParametersOf = (run: StoredRun) => run.parameters as unknown as AgeingParameters;

export interface AgeingRunSummary extends RunBasics {
    procedure: 'AGEING';
    parameters: AgeingParameters;
    figures: AgeingFigures;
    warnings: AgeingWarning[];
    decided: Record<AgeingFound, DecidedAbout>;
}

/** What an ageing said when somebody concluded about it. */
export interface AgeingFiguresThen {
    all: { items: number; value: string };
    moving: { items: number; value: string };
    found: Record<AgeingFound, { items: number; value: string; decided: DecidedAbout }>;
    notTested: { items: number; value: string };
}

export interface AgeingConclusionView {
    ordinal: number;
    text: string;
    by: Person;
    at: string;
    review: null | { by: Person; at: string };
    figures: AgeingFiguresThen;
}

export interface AgeingChangedSince {
    /** The last one first. */
    decisions: Array<{ outcome: AgeingFound; rank: number; code: string; name: string | null; decision: RunDecisionCode; by: Person; at: string }>;
    more: boolean;
}

export interface AgeingRunView extends AgeingRunSummary {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    /** The data it stands on whose request was reopened after the import. Empty once it is set aside. */
    requestsReopened: ReopenedUnder[];
    /** The newest one over the same rows and some of the same groups, those set aside left out. Null: this one is. */
    newer: { id: string; number: number } | null;
    formulasChanged: boolean;
    conclusions: AgeingConclusionView[];
    conclusionOutOfDate: boolean;
    changedSince: AgeingChangedSince | null;
    lastSignOff: number;
    standsOn: string;
    can: { record: boolean; review: boolean; export: boolean };
}

/** One listed item. Days are `YYYY-MM-DD`, quantities decimal text. */
export interface AgeingResultRow {
    outcome: AgeingOutcome;
    rank: number;
    code: string;
    name: string | null;
    group: string | null;
    unit: string | null;
    quantity: string | null;
    value: string | null;
    signs: string[];
    whyNot: AgeingWhyNot | null;
    /** Both, always side by side. */
    lastOutOn: string | null;
    lastMovementOn: string | null;
    agedFromOn: string | null;
    ageDays: number | null;
    ageAtLeast: boolean;
    receivedSince: string | null;
    issuedInYear: string | null;
    yearsOfStock: string | null;
    /** What it is carried at, with its sign; sent with a decision. Null: not tested, so there is nothing to decide. */
    about: string | null;
    decisions: RunDecisionView[];
    /** What is left of the value as needing a write-down after the last decision; all of it while there is none. */
    left: string | null;
    canDecide: boolean;
}

export async function toAgeingSummaries(db: PrismaTx, ctx: RequestContext, runs: readonly StoredRun[]): Promise<AgeingRunSummary[]> {
    const basics = await toRunBasics(db, ctx, runs);
    const decided = await decidedAbout(db, ctx, runs.map(({ id }) => id), AGEING_FOUND);
    return runs.map((run, i) => ({ ...basics[i]!, procedure: 'AGEING', parameters: ageingParametersOf(run), figures: ageingFiguresOf(run), warnings: run.warnings as AgeingWarning[], decided: decided(run.id) }));
}

export const ageingFiguresThen = (view: Pick<AgeingRunView, 'figures' | 'decided'>): AgeingFiguresThen => {
    const { all, moving, found, notTested } = view.figures;
    const together = notTested.reduce((sum, { items, value }) => ({ items: sum.items + items, value: fromMillionths(toMillionths(sum.value) + toMillionths(value)) }), { items: 0, value: '0' });
    return { all, moving, found: Object.fromEntries(AGEING_FOUND.map((outcome) => [outcome, { ...found[outcome], decided: view.decided[outcome] }])) as AgeingFiguresThen['found'], notTested: together };
};

const DECISIONS_SHOWN = 50;

async function readChangedSince(db: PrismaTx, ctx: RequestContext, run: StoredRun, conclusion: StoredSignOff): Promise<AgeingChangedSince> {
    const later = await AuditInventoryJudgementRepository.decisionsAfter(db, ctx, run.id, conclusion.signedAt, DECISIONS_SHOWN + 1);
    const shown = later.slice(0, DECISIONS_SHOWN);
    const named = await peopleNamed(db, shown.map(({ decidedByUserId }) => decidedByUserId));
    return {
        decisions: shown.map(({ resultOutcome, resultRank, decisionCode, decidedByUserId, decidedAt, result }) => ({
            outcome: resultOutcome as AgeingFound,
            rank: resultRank!,
            code: result!.itemCode!,
            name: result!.itemName,
            decision: decisionCode as RunDecisionCode,
            by: named(decidedByUserId),
            at: decidedAt.toISOString(),
        })),
        more: later.length > DECISIONS_SHOWN,
    };
}

/** Whether two of them aged the same goods, at least in part. */
const overlaps = (one: AgeingParameters, other: AgeingParameters) => one.groups === null || other.groups === null || one.groups.some((group) => other.groups!.includes(group));

export async function toAgeingView(db: PrismaTx, ctx: RequestContext, run: StoredRun): Promise<AgeingRunView> {
    const audit = await db.audit.findFirstOrThrow({ where: { id: run.auditId, tenantId: ctx.tenantId }, select: { id: true, title: true, status: true } });
    const [summary] = await toAgeingSummaries(db, ctx, [run]);
    const standsOn = (await runsStandOn(db, ctx, [run])).get(run.id)!;
    const signOffs = await AuditInventoryJudgementRepository.signOffsOfRun(db, ctx, run.id);
    const named = await peopleNamed(db, signOffs.flatMap(({ concludedByUserId, reviewedByUserId }) => [concludedByUserId, reviewedByUserId]));
    const closed = isAuditReadOnly(audit.status);
    const open = !closed && run.setAsideAt === null;
    const { conclusion, outOfDate, review } = signOffStanding(signOffs, standsOn);
    const newer = (await AuditInventoryRunRepository.madeAfter(db, ctx, run)).find(({ parameters }) => overlaps(ageingParametersOf(run), parameters as unknown as AgeingParameters));
    return {
        ...summary!,
        audit,
        closed,
        requestsReopened: await reopenedUnderRun(db, ctx, run),
        newer: newer ? { id: newer.id, number: newer.number } : null,
        formulasChanged: run.formulaVersion !== AGEING_FORMULA_VERSION,
        conclusions: signOffs.flatMap((one, i) => (one.step === 'CONCLUDED' ? [{ ...toConclusion(one, signOffs.slice(i + 1), named), figures: one.figures as unknown as AgeingFiguresThen }] : [])).reverse(),
        conclusionOutOfDate: outOfDate,
        changedSince: conclusion !== null && outOfDate ? await readChangedSince(db, ctx, run, conclusion) : null,
        lastSignOff: signOffs.at(-1)?.ordinal ?? 0,
        standsOn,
        can: { record: open && mayRecordInventory(ctx), review: open && mayReviewInventory(ctx) && conclusion !== null && !outOfDate && review === null && conclusion.concludedByUserId !== ctx.userId, export: mayRecordInventory(ctx) },
    };
}

/** These rows of one outcome of an ageing, with what was decided about each. `decidedUntil`: as a view of that moment was. */
export async function toAgeingRows(db: PrismaTx, ctx: RequestContext, run: StoredRun, rows: readonly StoredResult[], canDecide: boolean, decidedUntil?: Date | null): Promise<AgeingResultRow[]> {
    if (rows.length === 0) return [];
    const [first, last] = [rows[0]!, rows.at(-1)!];
    const read = await AuditInventoryJudgementRepository.decisionsOfResults(db, ctx, run.id, first.outcome, { from: first.rank, to: last.rank });
    const decisions = Map.groupBy<number, StoredDecision>(decidedUntil === undefined ? read : read.filter(({ decidedAt }) => decidedUntil !== null && decidedAt <= decidedUntil), ({ resultRank }) => resultRank!);
    const named = await peopleNamed(db, [...decisions.values()].flat().map(({ decidedByUserId }) => decidedByUserId));
    return rows.map((row) => {
        const about = differenceOf(row);
        const decided = decisions.get(row.rank) ?? [];
        const latest = decided.at(-1);
        return {
            outcome: row.outcome as AgeingOutcome,
            rank: row.rank,
            code: row.itemCode!,
            name: row.itemName,
            group: row.productGroup,
            unit: row.unit,
            quantity: text(row.quantity),
            value: text(row.value),
            signs: row.signs,
            whyNot: row.whyNot as AgeingWhyNot | null,
            lastOutOn: isoDay(row.lastOutOn),
            lastMovementOn: isoDay(row.lastMovementOn),
            agedFromOn: isoDay(row.agedFromOn),
            ageDays: row.ageDays,
            ageAtLeast: row.ageAtLeast ?? false,
            receivedSince: text(row.receivedSince),
            issuedInYear: text(row.issuedInYear),
            yearsOfStock: text(row.yearsOfStock),
            about,
            decisions: decided.map((one) => ({ ordinal: one.ordinal, about: one.about.toFixed(), explained: one.explained.toFixed(), code: one.decisionCode as RunDecisionCode, note: one.inventoryDecisionNote, by: named(one.decidedByUserId), at: one.decidedAt.toISOString() })),
            left: about && fromMillionths(toMillionths(about) - toMillionths(latest ? latest.explained.toFixed() : '0')),
            canDecide: canDecide && about !== null,
        };
    });
}

export { AGEING_OUTCOMES };
