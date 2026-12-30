/**
 * A COUNT ON ANOTHER DAY (Infleqt Audit 7e): a test count brought to the day of a stock
 * list it was not counted on, through the movements in between. The rules are
 * `lib/audit-inventory/count-comparison.ts`'s; this makes a run, shows it and sets it
 * aside, as a valuation and an ageing are made, under the same rules:
 *
 *   - A run is made whole or not at all, and the audit is asked again at the end.
 *   - What it was made with is kept with it: the count, as a mark of everything recorded
 *     in it then, the list, the files of movements and the types left out.
 *   - Something recorded in the count later leaves the run readable, and says so.
 *   - The program concludes nothing; the auditor decides about each difference.
 *
 * Fieldwork, while the audit is planned or in progress. Audit edition only.
 */
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { failureCode } from '@/lib/errors/failure-code';
import { toMillionths } from '@/lib/audit-datasets/kinds';
import { whyNoItems, type NotEnough } from '@/lib/audit-datasets/column-uses';
import { isRunningDataset } from '@/lib/audit-datasets/statuses';
import { CALCULATION_TIMEOUT_MS, CALCULATION_TRANSACTION_MS, RESULTS_PAGE } from '@/lib/audit-inventory/runs';
import { daysBetween } from '@/lib/audit-inventory/ageing';
import {
    COMPARISON_DAYS_MAX,
    COMPARISON_FORMULA_VERSION,
    COMPARISON_OUTCOMES,
    compareCount,
    comparisonFiguresOf as figuresFrom,
    coverageBetween,
    daysNeeded,
    edgesOf,
    type ComparedLine,
    type ComparisonParameters,
    type ComparisonWarning,
    type LineToCompare,
    type MovementDay,
} from '@/lib/audit-inventory/count-comparison';
import type { CountMoment } from '@/lib/audit-inventory/count';
import { assertCanReadInventory, assertCanRecordInventory, mayRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryReadRepository, type DatasetForInventory, type MovementType } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryCountRepository, type StoredCount } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryRunRepository, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import { COMPARISON_COLUMNS, comparisonResultsSql, type ComparisonRowToKeep } from '../repositories/AuditInventoryComparisonSql';
import { AuditRepository } from '../repositories/AuditRepository';
import { logEvent } from '../events/audit';
import { takeCalculationTurn } from '../services/audit-inventory-calculation-turn';
import { factsOf } from '../services/audit-inventory-facts';
import { keyReused } from '../services/audit-inventory-hold';
import { toCountedEntry, toPlaceDay } from '../services/audit-inventory-count-results';
import { comparisonFiguresOf, comparisonParametersOf, toComparisonRows, toComparisonSummaries, toComparisonView, type ComparisonResultRow, type ComparisonRunSummary, type ComparisonRunView } from '../services/audit-inventory-comparison-runs';
import { StoredReadingSchema } from '../schemas/audit-dataset.schemas';
import type { InventoryResultsQuery, MakeComparisonRunInput, SetInventoryRunAsideInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';
import { STOPPED, nextNumber, readAudit, readRun, setRunAside, whyNoRows } from './audit-inventory-runs';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

export type { ComparisonResultRow, ComparisonRunSummary, ComparisonRunView };

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);
const TYPES_SHOWN = 100;

// ─── What can be chosen ───

export interface CountChoice {
    countId: string;
    number: number;
    label: string;
    /** The list it was drawn from, when it has one and it is still there to compare with. */
    ownListId: string | null;
    listDay: string | null;
    /** The day proposed for its numbers; each part may have its own. */
    countedOn: string;
    setAside: boolean;
}

export interface ComparisonListChoice {
    datasetId: string;
    label: string;
    rows: number;
    day: string;
    /** Null: it can be compared with. */
    why: NotEnough | null;
}

export interface ComparisonMovementChoice {
    datasetId: string;
    label: string;
    rows: number;
    why: NotEnough | null;
    periodStart: string | null;
    periodEnd: string;
    flowBy: 'SIGN' | 'COLUMNS' | 'TYPE' | null;
    types: MovementType[] | null;
    tooManyTypes: boolean;
}

export interface ComparisonChoices {
    counts: CountChoice[];
    stockLists: ComparisonListChoice[];
    movements: ComparisonMovementChoice[];
}

export interface ComparisonRunsView {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    runs: ComparisonRunSummary[];
    choices: ComparisonChoices;
    can: { make: boolean };
}

async function flowOf(db: PrismaTx, ctx: RequestContext, datasetId: string): Promise<ComparisonMovementChoice['flowBy']> {
    const file = await AuditInventoryReadRepository.fileOf(db, ctx, datasetId);
    const reading = StoredReadingSchema.safeParse(file?.readingJson);
    return reading.success ? (reading.data.flow?.by ?? null) : null;
}

/** Why a stock list cannot be compared with, or null. Its lines are read, so they must be there. */
const whyNotAList = (list: DatasetForInventory): NotEnough | null => whyNoItems(factsOf(list)!) ?? whyNoRows(list);

async function readChoices(db: PrismaTx, ctx: RequestContext, auditId: string): Promise<ComparisonChoices> {
    const datasets = (await AuditInventoryReadRepository.listForAudit(db, ctx, auditId)).filter((dataset) => factsOf(dataset) !== null && (dataset.status === 'COMPLETE' || isRunningDataset(dataset.status)));
    const lists = datasets.filter(({ datasetKind }) => datasetKind === 'STOCK_LIST');
    const movements: ComparisonMovementChoice[] = [];
    for (const dataset of datasets.filter(({ datasetKind }) => datasetKind === 'STOCK_MOVEMENTS')) {
        const why = whyNoRows(dataset);
        const typed = factsOf(dataset)!.filledColumns.includes('movementType');
        const types = why === null && typed ? await AuditInventoryReadRepository.movementTypes(db, ctx, [dataset.id]) : null;
        movements.push({
            datasetId: dataset.id,
            label: dataset.label,
            rows: dataset.rowsTotal,
            why,
            periodStart: isoDay(dataset.periodStart),
            periodEnd: isoDay(dataset.periodEnd)!,
            flowBy: await flowOf(db, ctx, dataset.id),
            types: types && types.length <= TYPES_SHOWN ? types : null,
            tooManyTypes: types !== null && types.length > TYPES_SHOWN,
        });
    }
    const counts = await AuditInventoryCountRepository.listForAudit(db, ctx, auditId);
    return {
        counts: counts.map((count) => ({ countId: count.id, number: count.number, label: count.label, ownListId: count.datasetId !== null && lists.some(({ id }) => id === count.datasetId) ? count.datasetId : null, listDay: isoDay(count.listDay), countedOn: isoDay(count.countedOn)!, setAside: count.setAsideAt !== null })),
        stockLists: lists.map((list) => ({ datasetId: list.id, label: list.label, rows: list.rowsTotal, day: isoDay(list.periodEnd)!, why: whyNotAList(list) })),
        movements,
    };
}

/** The comparisons of an audit, and what another can be made with. */
export async function listComparisonRuns(ctx: RequestContext, auditId: string): Promise<ComparisonRunsView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const audit = await readAudit(db, ctx, auditId);
        const closed = isAuditReadOnly(audit.status);
        const runs = await AuditInventoryRunRepository.listForAudit(db, ctx, audit.id, 'COUNT_COMPARISON');
        return { audit, closed, runs: await toComparisonSummaries(db, ctx, runs), choices: await readChoices(db, ctx, audit.id), can: { make: !closed && mayRecordInventory(ctx) } };
    });
}

export async function getComparisonRun(ctx: RequestContext, runId: string): Promise<ComparisonRunView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => toComparisonView(db, ctx, await readRun(db, ctx, runId, 'COUNT_COMPARISON')));
}

export interface ComparisonResultsPageView {
    rows: ComparisonResultRow[];
    nextAfter: string | null;
    listed: number;
}

/** A page of the lines of one outcome, the largest difference first. */
export async function listComparisonResults(ctx: RequestContext, runId: string, query: InventoryResultsQuery): Promise<ComparisonResultsPageView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const run = await readRun(db, ctx, runId, 'COUNT_COMPARISON');
        const outcome = COMPARISON_OUTCOMES.find((one) => one === query.outcome);
        if (!outcome) throw badRequest('A comparison has no such outcome.', { reason: 'OUTCOME_UNKNOWN' });
        const audit = await readAudit(db, ctx, run.auditId);
        const found = await AuditInventoryRunRepository.results(db, ctx, run.id, outcome, Number(query.after ?? 0), RESULTS_PAGE + 1, query.decided === undefined ? undefined : query.decided === 'yes');
        const page = found.slice(0, RESULTS_PAGE);
        const mayDecide = !isAuditReadOnly(audit.status) && run.setAsideAt === null && mayRecordInventory(ctx);
        return { rows: await toComparisonRows(db, ctx, run, page, mayDecide), nextAfter: found.length > RESULTS_PAGE ? String(page.at(-1)!.rank) : null, listed: comparisonFiguresOf(run).outcomes[outcome].lines };
    });
}

export async function setComparisonRunAside(ctx: RequestContext, runId: string, input: SetInventoryRunAsideInput): Promise<ComparisonRunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return setRunAside(ctx, runId, input, 'COUNT_COMPARISON', toComparisonView);
}

// ─── Making one ───

/** What is asked for, in the one form it is kept in. Whether the list is the count's own is the server's to say. */
function chosen(input: MakeComparisonRunInput): Omit<ComparisonParameters, 'listIsCountsOwn'> {
    const inOrder = <T extends string | null>(values: readonly T[]) => [...values].sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : 1));
    return { countId: input.countId, listDatasetId: input.datasetId, datasetIds: [...input.movements].sort(), leftOut: inOrder(input.leftOut) };
}

async function madeBefore(db: PrismaTx, ctx: RequestContext, input: MakeComparisonRunInput, parameters: Omit<ComparisonParameters, 'listIsCountsOwn'>): Promise<StoredRun | null> {
    const known = await AuditInventoryRunRepository.findByCommand(db, ctx, input.commandKey);
    if (known === null) return null;
    const { listIsCountsOwn: _own, ...kept } = comparisonParametersOf(known);
    const isSame = known.createdByUserId === ctx.userId && known.auditId === input.auditId && known.procedure === 'COUNT_COMPARISON' && canonicalJson(kept) === canonicalJson(parameters);
    if (!isSame) throw keyReused();
    return known;
}

interface ToCompare {
    count: StoredCount;
    list: DatasetForInventory;
    movements: DatasetForInventory[];
}

/** Everything a comparison reads, asked for before it and again after it. */
async function dataToCompare(db: PrismaTx, ctx: RequestContext, input: MakeComparisonRunInput): Promise<ToCompare> {
    const count = await AuditInventoryCountRepository.get(db, ctx, input.countId);
    if (!count || count.auditId !== input.auditId) throw notFound('Count not found');
    if (count.setAsideAt !== null) throw new ConflictError('This count was set aside, so it is compared with nothing.', { reason: 'COUNT_SET_ASIDE', side: 'COUNT' });
    const list = await AuditInventoryReadRepository.get(db, ctx, input.datasetId);
    if (!list || !factsOf(list) || list.auditId !== input.auditId || list.status === 'DELETED') throw notFound('Stock list not found');
    const why = whyNotAList(list);
    switch (why) {
        case null:
            break;
        case 'NOT_A_STOCK_LIST':
            throw new ConflictError('This is not a stock list, so there is nothing in it to compare the count with.', { reason: why, side: 'LIST' });
        case 'DATASET_LINES_REMOVED':
            throw new ConflictError('The lines of this stock list were removed. Import the client’s file again to compare with it.', { reason: why, side: 'LIST' });
        case 'DATASET_NOT_COMPLETE':
            throw new ConflictError('This stock list was not imported completely, so nothing can be compared with it.', { reason: why, side: 'LIST' });
        default:
            throw new ConflictError('This stock list is still being added up. Compare with it when that is done.', { reason: why, side: 'LIST' });
    }
    const movements: DatasetForInventory[] = [];
    for (const datasetId of input.movements) {
        const dataset = await AuditInventoryReadRepository.get(db, ctx, datasetId);
        if (!dataset || dataset.auditId !== input.auditId || dataset.status === 'DELETED') throw notFound('Client data not found');
        if (dataset.datasetKind !== 'STOCK_MOVEMENTS') throw badRequest('This client data is not stock movements.', { reason: 'WRONG_KIND_OF_DATA', side: 'MOVEMENTS' });
        const notThere = whyNoRows(dataset);
        if (notThere === 'DATASET_NOT_COMPLETE') throw new ConflictError('These movements were not imported completely, so nothing can be brought to the list’s day with them.', { reason: notThere, datasetId, side: 'MOVEMENTS' });
        if (notThere !== null) throw new ConflictError('The rows of these movements were removed. Import the client’s file again to use them.', { reason: notThere, datasetId, side: 'MOVEMENTS' });
        movements.push(dataset);
    }
    return { count, list, movements };
}

const keyOf = (code: string, place: string) => `${code}\u0000${place}`;

/**
 * Bring a test count to the day of a stock list through the movements in between, and
 * keep what was found. The same request sent again answers with the first run.
 */
export async function makeComparisonRun(ctx: RequestContext, input: MakeComparisonRunInput): Promise<ComparisonRunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const parameters = chosen(input);
    try {
        return await runInTenantContext(ctx, (db) => make(db, ctx, input, parameters), { timeout: CALCULATION_TRANSACTION_MS });
    } catch (err) {
        if (failureCode(err) !== STOPPED) throw err;
        throw new ConflictError('This comparison took too long and was stopped. Choose fewer files of movements, or try again later.', { reason: 'CALCULATION_TOO_LONG' });
    }
}

async function make(db: PrismaTx, ctx: RequestContext, input: MakeComparisonRunInput, chosenParameters: Omit<ComparisonParameters, 'listIsCountsOwn'>): Promise<ComparisonRunView> {
    const audit = await readAudit(db, ctx, input.auditId);
    const before = await madeBefore(db, ctx, input, chosenParameters);
    if (before) return toComparisonView(db, ctx, before);
    await nextNumber(db, ctx, audit, 'COUNT_COMPARISON');
    const { count, list, movements } = await dataToCompare(db, ctx, input);
    const listDay = isoDay(list.periodEnd)!;
    const listIsCountsOwn = count.datasetId === list.id;
    const parameters: ComparisonParameters = { ...chosenParameters, listIsCountsOwn };

    const [lines, entries, places] = await Promise.all([AuditInventoryCountRepository.lines(db, ctx, count.id), AuditInventoryCountRepository.entries(db, ctx, count.id), AuditInventoryCountRepository.placeRecords(db, ctx, count.id)]);
    if (lines.length === 0) throw new ConflictError('This count has no lines, so there is nothing to compare.', { reason: 'COUNT_HAS_NO_LINES', side: 'COUNT' });
    const entriesOf = Map.groupBy(entries, ({ lineId }) => lineId);
    const placesOf = Map.groupBy(places, ({ place }) => place);
    const moment = { countMoment: count.countMoment as CountMoment };
    const bare: LineToCompare[] = lines.map((line) => ({
        id: line.id,
        itemCode: line.itemCode,
        place: line.place,
        unit: line.unit,
        entries: (entriesOf.get(line.id) ?? []).map(toCountedEntry),
        placeRecords: (placesOf.get(line.place) ?? []).map(toPlaceDay),
        list: null,
        listPlaces: [],
    }));

    // The days the movements are needed for, and the files that cover them once.
    const days = daysNeeded(edgesOf(bare, moment), listDay);
    const warnings: ComparisonWarning[] = listIsCountsOwn ? [] : ['ANOTHER_LIST'];
    if (days !== null) {
        if (movements.length === 0) throw new ConflictError('Some lines were counted on another day than the list’s. Choose the movements of the days between.', { reason: 'MOVEMENTS_NEEDED', from: days.from, to: days.to, side: 'MOVEMENTS' });
        if (daysBetween(days.from, days.to) + 1 > COMPARISON_DAYS_MAX) throw new ConflictError(`A count is compared with a list at most ${COMPARISON_DAYS_MAX} days from it.`, { reason: 'DAYS_TOO_MANY', from: days.from, to: days.to, side: 'COUNT' });
        const covered = coverageBetween(movements.map(({ id, periodStart, periodEnd }) => ({ datasetId: id, periodStart: isoDay(periodStart), periodEnd: isoDay(periodEnd)! })), days.from, days.to);
        if ('problem' in covered) {
            if (covered.problem === 'DATASETS_OVERLAP') throw new ConflictError('Two of these files of movements cover the same days, so their movements would be counted twice.', { reason: covered.problem, datasetIds: covered.datasetIds, side: 'MOVEMENTS' });
            throw new ConflictError('These movements do not cover every day between the count and the list.', { reason: covered.problem, from: covered.from, to: covered.to, side: 'MOVEMENTS' });
        }
        for (const dataset of movements) if ((await flowOf(db, ctx, dataset.id)) === 'SIGN' && !warnings.includes('FLOW_READ_BY_SIGN')) warnings.push('FLOW_READ_BY_SIGN');
        if (movements.some((dataset) => !factsOf(dataset)!.filledColumns.includes('movementType'))) warnings.push('ADJUSTMENTS_NOT_TOLD_APART');
    }

    const itemCodes = [...new Set(lines.flatMap(({ itemCode }) => (itemCode === null ? [] : [itemCode])))];
    await AuditInventoryReadRepository.prepare(db, CALCULATION_TIMEOUT_MS);
    const listed = await AuditInventoryReadRepository.listForComparison(db, ctx, { datasetId: list.id, byPlace: count.byPlace, itemCodes });
    if (listed.cut) throw new ConflictError('The list has too many lines for these items to compare.', { reason: 'TOO_MANY_LINES', side: 'LIST' });
    const read = days === null ? { rows: [], cut: false } : await AuditInventoryReadRepository.movesForComparison(db, ctx, { datasetIds: parameters.datasetIds, itemCodes, from: days.from, to: days.to, leftOut: parameters.leftOut, byPlace: count.byPlace });
    if (read.cut) throw new ConflictError('There are too many movements of these items in the days between to compare.', { reason: 'TOO_MANY_MOVEMENTS', side: 'MOVEMENTS' });
    const lastDay = days === null ? null : await AuditInventoryReadRepository.lastMovementDay(db, ctx, parameters.datasetIds);
    if (days !== null && (lastDay === null || lastDay < days.to)) warnings.push('DATA_ENDS_EARLIER');

    const listOf = new Map(listed.rows.map((row) => [keyOf(row.code, row.place), row]));
    const placesOfItem = Map.groupBy(listed.rows, ({ code }) => code);
    const toCompare: LineToCompare[] = bare.map((line) => {
        const found = line.itemCode === null ? undefined : listOf.get(keyOf(line.itemCode, count.byPlace ? line.place : ''));
        return { ...line, list: found ? { quantity: found.quantity, value: found.value, unit: found.unit } : null, listPlaces: line.itemCode === null ? [] : (placesOfItem.get(line.itemCode) ?? []).map(({ place }) => place) };
    });
    const moves: MovementDay[] = read.rows.map((row) => ({ ...row }));
    const firstDays = movements.map((dataset) => ({ datasetId: dataset.id, day: isoDay(dataset.periodStart) ?? isoDay(dataset.periodEnd)! }));
    const compared = compareCount({ countMoment: moment.countMoment, listDay, lines: toCompare, moves, firstDays });
    if (compared.refusal) {
        throw new ConflictError('The first day of these movements holds the stock as receipts: an opening balance, not goods that came in. Import the file again with its movement types, so that the opening balance is told apart.', { ...compared.refusal, side: 'MOVEMENTS' });
    }
    if (compared.firstDayReceipts > 0) warnings.push('FIRST_DAY_RECEIPTS');
    const figures = figuresFrom(compared, moves, lastDay);

    const rows = movements.reduce((all, { rowsTotal }) => all + rowsTotal, 0);
    await takeCalculationTurn(db, ctx, rows);
    const meanwhile = await madeBefore(db, ctx, input, chosenParameters);
    if (meanwhile) return toComparisonView(db, ctx, meanwhile);
    const number = await nextNumber(db, ctx, audit, 'COUNT_COMPARISON');
    const standsOn = (await AuditInventoryCountRepository.markOfRecords(db, ctx, [count.id])).get(count.id) ?? '';
    const id = await AuditInventoryRunRepository.add(
        db,
        ctx,
        {
            auditId: audit.id,
            number,
            procedure: 'COUNT_COMPARISON',
            formulaVersion: COMPARISON_FORMULA_VERSION,
            stockDatasetId: list.id,
            stockDatasetHash: list.contentHash!,
            asAtOn: listDay,
            currency: list.currency,
            parameters,
            warnings,
            commandKey: input.commandKey,
            countId: count.id,
            standsOn,
            sources: movements.map((dataset) => ({ datasetId: dataset.id, role: 'MOVEMENTS', contentHash: dataset.contentHash! })),
        },
        comparisonResultsSql(figures, rowsToKeep(compared.lines, lines)),
        COMPARISON_COLUMNS,
    );

    const held = await AuditRepository.lockStatus(db, ctx, audit.id);
    if (!held) throw notFound('Audit not found');
    if (isAuditReadOnly(held.status)) throw new ConflictError('This audit was completed or cancelled meanwhile, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
    await dataToCompare(db, ctx, input);
    const stored = await readRun(db, ctx, id, 'COUNT_COMPARISON');
    const view = await toComparisonView(db, ctx, stored);
    await logEvent(db, ctx, {
        action: 'INVENTORY_RUN_MADE',
        entityType: 'AuditInventoryRun',
        entityId: stored.id,
        detailsJson: {
            category: 'custom',
            event: 'inventory_run_made',
            auditId: stored.auditId,
            number,
            procedure: stored.procedure,
            countId: count.id,
            datasetId: stored.stockDatasetId,
            contentHash: stored.stockDatasetHash,
            sources: stored.sources.map(({ role, datasetId }) => ({ role, datasetId })),
            lines: figures.lines,
            outcomes: Object.fromEntries(COMPARISON_OUTCOMES.map((outcome) => [outcome, figures.outcomes[outcome].lines])),
        },
    });
    return view;
}

const magnitude = (amount: string | null) => (amount === null ? null : toMillionths(amount.replace('-', '')));
const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** Each outcome's lines ranked, the largest difference in value first, then in quantity, then by code and place. */
function rowsToKeep(compared: readonly ComparedLine[], lines: ReadonlyArray<{ id: string; itemCode: string | null; itemName: string | null; productGroup: string | null; unit: string | null; place: string }>): ComparisonRowToKeep[] {
    const lineOf = new Map(lines.map((line) => [line.id, line]));
    const kept: ComparisonRowToKeep[] = [];
    for (const outcome of COMPARISON_OUTCOMES) {
        const of = compared
            .filter((line) => line.outcome === outcome)
            .sort((a, b) => {
                const [va, vb] = [magnitude(a.differenceValue), magnitude(b.differenceValue)];
                if (va !== vb) return va === null ? 1 : vb === null ? -1 : va > vb ? -1 : 1;
                const [qa, qb] = [magnitude(a.difference), magnitude(b.difference)];
                if (qa !== qb) return qa === null ? 1 : qb === null ? -1 : qa > qb ? -1 : 1;
                const [la, lb] = [lineOf.get(a.lineId)!, lineOf.get(b.lineId)!];
                return byteOrder(la.itemCode ?? '', lb.itemCode ?? '') || byteOrder(la.place, lb.place) || byteOrder(a.lineId, b.lineId);
            });
        of.forEach((line, i) => {
            const stored = lineOf.get(line.lineId)!;
            kept.push({
                outcome,
                rank: i + 1,
                itemCode: stored.itemCode,
                itemName: stored.itemName,
                productGroup: stored.productGroup,
                unit: stored.unit,
                quantity: line.counted,
                value: line.differenceValue,
                signs: line.signs,
                whyNot: line.whyNot,
                countLineId: line.lineId,
                movedQuantity: line.moved,
                adjustedQuantity: line.adjusted,
                edgeOn: line.edgeDay,
                atListDay: line.atListDay,
                listQuantity: line.listQuantity,
                listValue: line.listValue,
                comparedBy: line.comparedBy,
            });
        });
    }
    return kept;
}
