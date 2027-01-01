/**
 * WHAT THE AUDITOR MAKES OF A CALCULATION (Infleqt Audit 7c, 7d, 7e): a decision about a listed
 * item, a conclusion about the run, and another person's review of it. The same records
 * as a test count's (`usecases/audit-inventory-count-results.ts`), under the same rules:
 *
 *   - Records are only added. The last decision about a row and the last conclusion count.
 *   - A decision speaks of the difference of one listed row, which never changes. What
 *     was not tested has none, so there is nothing about it to decide.
 *   - A conclusion stands on the run, the decisions and what a test count of the same
 *     list found damaged. Anything added later leaves it readable and out of date.
 *   - The program concludes nothing. Another person than the one who concluded reviews.
 *
 * Fieldwork, while the audit is planned or in progress; a review asks for
 * `audits.manage`. Audit edition only.
 */
import type { Prisma } from '@prisma/client';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { readQuantity } from '@/lib/audit-inventory/count';
import { CONCLUSION_MAX, DECISIONS_PER_LINE, DECISION_NOTE_MAX, SIGN_OFFS_PER_COUNT } from '@/lib/audit-inventory/results';
import { assertCanRecordInventory, assertCanReviewInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryCountRepository } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryJudgementRepository, type StoredSignOff } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryRunRepository, type StoredResult, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import { logEvent } from '../events/audit';
import { holdRun, keyReused } from '../services/audit-inventory-hold';
import { cleanOrNull } from '../services/audit-inventory-records';
import { differenceOf, runFiguresThen, runsStandOn, toResultRows, toRunView, type ResultRow, type RunView } from '../services/audit-inventory-runs';
import { signOffStanding } from '../services/audit-inventory-sign-off';
import type { ConcludeInventoryCountInput, DecideAgeingResultInput, DecideComparisonResultInput, DecideInventoryResultInput, DecideMarginResultInput, ReviewInventoryCountInput } from '../schemas/audit-inventory.schemas';
import { marginFiguresThen, toMarginRows, toMarginView, type MarginResultRow, type MarginRunView } from '../services/audit-inventory-margin-runs';
import { ageingFiguresThen, toAgeingRows, toAgeingView, type AgeingResultRow, type AgeingRunView } from '../services/audit-inventory-ageing-runs';
import { comparisonFiguresThen, toComparisonRows, toComparisonView, type ComparisonResultRow, type ComparisonRunView } from '../services/audit-inventory-comparison-runs';
import type { RunProcedure } from '@/lib/audit-inventory/runs';
import type { RequestContext } from '../types';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

const ZERO = BigInt(0);

/** How much is explained, without a sign, or a refusal. */
function readExplained(typed: string | null): bigint {
    if (typed === null) return ZERO;
    const read = readQuantity(typed);
    if (!read.ok) throw badRequest('This is not an amount. Use digits, one decimal mark, * and +.', { reason: 'AMOUNT_INVALID', field: 'explained', why: read.reason });
    if (read.value === '0') throw badRequest('Say how much of the difference this explains, or decide that it is an error.', { reason: 'EXPLAINED_NEEDED' });
    return toMillionths(read.value);
}

export interface DecidedResultView {
    /** The row with everything decided about it. */
    row: ResultRow;
    /** The run with what the decisions come to now. */
    run: RunView;
}

export interface DecidedAgeingView {
    row: AgeingResultRow;
    run: AgeingRunView;
}

export interface DecidedComparisonView {
    row: ComparisonResultRow;
    run: ComparisonRunView;
}

export interface DecidedMarginView {
    row: MarginResultRow;
    run: MarginRunView;
}

/** What differs between the procedures: how a run and a row are shown, and what was said when somebody concluded. */
interface Kit<View extends { can: { record: boolean }; standsOn: string; lastSignOff: number }, Row> {
    procedure: RunProcedure;
    toView: (db: PrismaTx, ctx: RequestContext, run: StoredRun) => Promise<View>;
    toRow: (db: PrismaTx, ctx: RequestContext, run: StoredRun, row: StoredResult, canDecide: boolean) => Promise<Row>;
    figuresThen: (view: View) => unknown;
}

const VALUATION: Kit<RunView, ResultRow> = {
    procedure: 'VALUATION',
    toView: toRunView,
    toRow: async (db, ctx, run, row, canDecide) => (await toResultRows(db, ctx, run, [row], canDecide))[0]!,
    figuresThen: runFiguresThen,
};
const AGEING: Kit<AgeingRunView, AgeingResultRow> = {
    procedure: 'AGEING',
    toView: toAgeingView,
    toRow: async (db, ctx, run, row, canDecide) => (await toAgeingRows(db, ctx, run, [row], canDecide))[0]!,
    figuresThen: ageingFiguresThen,
};
const COMPARISON: Kit<ComparisonRunView, ComparisonResultRow> = {
    procedure: 'COUNT_COMPARISON',
    toView: toComparisonView,
    toRow: async (db, ctx, run, row, canDecide) => (await toComparisonRows(db, ctx, run, [row], canDecide))[0]!,
    figuresThen: comparisonFiguresThen,
};

const MARGIN: Kit<MarginRunView, MarginResultRow> = {
    procedure: 'MARGIN',
    toView: toMarginView,
    toRow: async (db, ctx, run, row, canDecide) => (await toMarginRows(db, ctx, run, [row], canDecide))[0]!,
    figuresThen: marginFiguresThen,
};

async function toDecided<View extends { can: { record: boolean }; standsOn: string; lastSignOff: number }, Row>(db: PrismaTx, ctx: RequestContext, kit: Kit<View, Row>, run: StoredRun, row: StoredResult): Promise<{ row: Row; run: View }> {
    const view = await kit.toView(db, ctx, run);
    return { row: await kit.toRow(db, ctx, run, row, view.can.record), run: view };
}

/** A run of this procedure, held; one of another is not found. */
async function holdRunOf(db: PrismaTx, ctx: RequestContext, runId: string, procedure: RunProcedure, how?: 'SHARED' | 'ALONE') {
    const held = await holdRun(db, ctx, runId, how);
    if (held.run.procedure !== procedure) throw notFound('Calculation not found');
    return held;
}

/** Decide about one listed item: that the difference is an error, or how much of it is none and why. */
export async function decideInventoryResult(ctx: RequestContext, runId: string, input: DecideInventoryResultInput): Promise<DecidedResultView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return decide(ctx, runId, input, VALUATION);
}

/** Decide about one aged item: that it needs writing down, or how much of its value does not and why. */
export async function decideAgeingResult(ctx: RequestContext, runId: string, input: DecideAgeingResultInput): Promise<DecidedAgeingView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return decide(ctx, runId, input, AGEING);
}

/** Decide about a difference of a count on another day: that it is an error, or how much of it is none and why. */
export async function decideComparisonResult(ctx: RequestContext, runId: string, input: DecideComparisonResultInput): Promise<DecidedComparisonView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return decide(ctx, runId, input, COMPARISON);
}

/** Decide about a margin exception: that its shortfall is a misstatement, or how much of it is none and why (8b). */
export async function decideMarginResult(ctx: RequestContext, runId: string, input: DecideMarginResultInput): Promise<DecidedMarginView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return decide(ctx, runId, input, MARGIN);
}

async function decide<View extends { can: { record: boolean }; standsOn: string; lastSignOff: number }, Row>(ctx: RequestContext, runId: string, input: DecideInventoryResultInput | DecideAgeingResultInput | DecideComparisonResultInput | DecideMarginResultInput, kit: Kit<View, Row>): Promise<{ row: Row; run: View }> {
    // Its callers ask the permission and the edition, each in its own body.
    const { code, commandKey, outcome, rank } = input;
    const note = cleanOrNull(input.note, DECISION_NOTE_MAX);
    if (note === null) throw badRequest('Say in words why you decide so.', { reason: 'NOTE_NEEDED' });
    const size = readExplained(input.explained);
    return runInTenantContext(ctx, async (db) => {
        const { run, assertOpen } = await holdRunOf(db, ctx, runId, kit.procedure);
        const row = await AuditInventoryRunRepository.result(db, ctx, run.id, outcome, rank);
        if (!row) throw notFound('Item not found');
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${commandKey}`);
        await AuditInventoryCountRepository.waitTurn(db, ctx, `result:${run.id}:${outcome}:${rank}`);
        const difference = differenceOf(row);
        if (difference === null) throw new ConflictError('There is nothing to decide about this item.', { reason: 'NOTHING_TO_DECIDE' });
        const about = toMillionths(difference);
        const explained = fromMillionths(about < ZERO ? -size : size);
        const before = await AuditInventoryJudgementRepository.decisionByCommand(db, ctx, commandKey);
        if (before) {
            const isSame = before.runId === run.id && before.resultOutcome === outcome && before.resultRank === rank && before.decidedByUserId === ctx.userId && before.decisionCode === code && before.inventoryDecisionNote === note && before.explained.toFixed() === explained;
            if (!isSame) throw keyReused();
            return toDecided(db, ctx, kit, run, row);
        }
        assertOpen();
        if (size > (about < ZERO ? -about : about)) throw badRequest('This explains more than the whole difference.', { reason: 'EXPLAINED_TOO_MUCH' });
        const last = (await AuditInventoryJudgementRepository.decisionsOfResults(db, ctx, run.id, outcome, { from: rank, to: rank })).at(-1)?.ordinal ?? 0;
        if (last !== input.after) throw new ConflictError('Somebody decided about this item since you opened the page. Reload it and read their decision.', { reason: 'DECISION_CHANGED' });
        if (last >= DECISIONS_PER_LINE) throw new ConflictError(`An item holds up to ${DECISIONS_PER_LINE} decisions.`, { reason: 'DECISIONS_MAX', max: DECISIONS_PER_LINE });
        const stored = await AuditInventoryJudgementRepository.addDecision(db, ctx, {
            auditId: run.auditId,
            source: 'RESULT',
            runId: run.id,
            resultOutcome: outcome,
            resultRank: rank,
            ordinal: last + 1,
            about: fromMillionths(about),
            explained,
            decisionCode: code,
            inventoryDecisionNote: note,
            commandKey,
        });
        await logEvent(db, ctx, {
            action: 'INVENTORY_DIFFERENCE_DECIDED',
            entityType: 'AuditInventoryDecision',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_difference_decided', auditId: run.auditId, runId: run.id, outcome, rank, number: stored.ordinal, code },
        });
        return toDecided(db, ctx, kit, run, row);
    });
}

const nextSignOff = (signOffs: readonly StoredSignOff[]): number => {
    if (signOffs.length >= SIGN_OFFS_PER_COUNT) throw new ConflictError(`A calculation holds up to ${SIGN_OFFS_PER_COUNT} conclusions and reviews.`, { reason: 'SIGN_OFFS_MAX', max: SIGN_OFFS_PER_COUNT });
    return (signOffs.at(-1)?.ordinal ?? 0) + 1;
};

/** Conclude about a run in words, on what it said when it was read. The last conclusion counts. */
export async function concludeInventoryRun(ctx: RequestContext, runId: string, input: ConcludeInventoryCountInput): Promise<RunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return conclude(ctx, runId, input, VALUATION);
}

export async function concludeAgeingRun(ctx: RequestContext, runId: string, input: ConcludeInventoryCountInput): Promise<AgeingRunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return conclude(ctx, runId, input, AGEING);
}

export async function concludeComparisonRun(ctx: RequestContext, runId: string, input: ConcludeInventoryCountInput): Promise<ComparisonRunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return conclude(ctx, runId, input, COMPARISON);
}

export async function concludeMarginRun(ctx: RequestContext, runId: string, input: ConcludeInventoryCountInput): Promise<MarginRunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return conclude(ctx, runId, input, MARGIN);
}

async function conclude<View extends { can: { record: boolean }; standsOn: string; lastSignOff: number }, Row>(ctx: RequestContext, runId: string, input: ConcludeInventoryCountInput, kit: Kit<View, Row>): Promise<View> {
    // Its callers ask the permission and the edition, each in its own body.
    const conclusion = cleanOrNull(input.conclusion, CONCLUSION_MAX);
    if (conclusion === null) throw badRequest('Write what you conclude.', { reason: 'CONCLUSION_NEEDED' });
    return runInTenantContext(ctx, async (db) => {
        const { run, assertOpen } = await holdRunOf(db, ctx, runId, kit.procedure, 'ALONE');
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${input.commandKey}`);
        const before = await AuditInventoryJudgementRepository.signOffByCommand(db, ctx, input.commandKey);
        if (before) {
            if (before.runId !== run.id || before.step !== 'CONCLUDED' || before.concludedByUserId !== ctx.userId || before.inventoryConclusion !== conclusion) throw keyReused();
            return kit.toView(db, ctx, run);
        }
        assertOpen();
        const read = await kit.toView(db, ctx, run);
        if (read.standsOn !== input.standsOn) throw new ConflictError('Something was recorded about this calculation since you opened the page. Reload it and read it again.', { reason: 'RESULTS_CHANGED' });
        if (read.lastSignOff !== input.after) throw new ConflictError('Somebody concluded or reviewed since you opened the page. Reload it and read that first.', { reason: 'CONCLUSION_CHANGED' });
        const ordinal = nextSignOff(await AuditInventoryJudgementRepository.signOffsOfRun(db, ctx, run.id));
        const figures = kit.figuresThen(read);
        const stored = await AuditInventoryJudgementRepository.addSignOff(db, ctx, { auditId: run.auditId, source: 'RUN', runId: run.id, ordinal, step: 'CONCLUDED', inventoryConclusion: conclusion, concludedByUserId: ctx.userId, standsOn: read.standsOn, rulesVersion: run.formulaVersion, figures: figures as unknown as Prisma.InputJsonValue, commandKey: input.commandKey });
        await logEvent(db, ctx, {
            action: 'INVENTORY_CONCLUDED',
            entityType: 'AuditInventorySignOff',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_concluded', auditId: run.auditId, runId: run.id, number: ordinal, standsOn: read.standsOn },
        });
        return kit.toView(db, ctx, run);
    });
}

/** Review the last conclusion, as another person who manages audits. It is refused for one given before the last change. */
export async function reviewInventoryRun(ctx: RequestContext, runId: string, input: ReviewInventoryCountInput): Promise<RunView> {
    assertCanReviewInventory(ctx);
    await assertInEdition(ctx);
    return review(ctx, runId, input, VALUATION);
}

export async function reviewAgeingRun(ctx: RequestContext, runId: string, input: ReviewInventoryCountInput): Promise<AgeingRunView> {
    assertCanReviewInventory(ctx);
    await assertInEdition(ctx);
    return review(ctx, runId, input, AGEING);
}

export async function reviewComparisonRun(ctx: RequestContext, runId: string, input: ReviewInventoryCountInput): Promise<ComparisonRunView> {
    assertCanReviewInventory(ctx);
    await assertInEdition(ctx);
    return review(ctx, runId, input, COMPARISON);
}

export async function reviewMarginRun(ctx: RequestContext, runId: string, input: ReviewInventoryCountInput): Promise<MarginRunView> {
    assertCanReviewInventory(ctx);
    await assertInEdition(ctx);
    return review(ctx, runId, input, MARGIN);
}

async function review<View extends { can: { record: boolean }; standsOn: string; lastSignOff: number }, Row>(ctx: RequestContext, runId: string, input: ReviewInventoryCountInput, kit: Kit<View, Row>): Promise<View> {
    // Its callers ask the permission and the edition, each in its own body.
    return runInTenantContext(ctx, async (db) => {
        const { run, assertOpen } = await holdRunOf(db, ctx, runId, kit.procedure, 'ALONE');
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${input.commandKey}`);
        const signOffs = await AuditInventoryJudgementRepository.signOffsOfRun(db, ctx, run.id);
        const before = await AuditInventoryJudgementRepository.signOffByCommand(db, ctx, input.commandKey);
        if (before) {
            const reviewed = signOffs.find(({ ordinal }) => ordinal === before.ordinal - 1);
            if (before.runId !== run.id || before.step !== 'REVIEWED' || before.reviewedByUserId !== ctx.userId || reviewed?.ordinal !== input.conclusion) throw keyReused();
            return kit.toView(db, ctx, run);
        }
        assertOpen();
        const now = (await runsStandOn(db, ctx, [run])).get(run.id)!;
        const { conclusion, outOfDate, review } = signOffStanding(signOffs, now);
        if (conclusion === null) throw new ConflictError('There is no conclusion to review yet.', { reason: 'NOT_CONCLUDED' });
        if (conclusion.ordinal !== input.conclusion) throw new ConflictError('There is a newer conclusion. Reload the page and read it.', { reason: 'CONCLUSION_CHANGED' });
        if (conclusion.concludedByUserId === ctx.userId) throw forbidden('Another person has to review your conclusion.', { reason: 'OWN_CONCLUSION' });
        if (outOfDate) throw new ConflictError('This conclusion was given before the last change. It has to be given again first.', { reason: 'CONCLUSION_OUT_OF_DATE' });
        if (review !== null) throw new ConflictError('This conclusion was already reviewed.', { reason: 'ALREADY_REVIEWED' });
        const ordinal = nextSignOff(signOffs);
        const stored = await AuditInventoryJudgementRepository.addSignOff(db, ctx, { auditId: run.auditId, source: 'RUN', runId: run.id, ordinal, step: 'REVIEWED', concludedByUserId: conclusion.concludedByUserId, reviewedByUserId: ctx.userId, standsOn: now, rulesVersion: conclusion.rulesVersion, commandKey: input.commandKey });
        await logEvent(db, ctx, {
            action: 'INVENTORY_REVIEWED',
            entityType: 'AuditInventorySignOff',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_reviewed', auditId: run.auditId, runId: run.id, number: ordinal, conclusion: conclusion.ordinal, standsOn: now },
        });
        return kit.toView(db, ctx, run);
    });
}
