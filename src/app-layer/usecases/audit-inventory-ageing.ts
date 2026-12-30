/**
 * SLOW-MOVING AND OBSOLETE STOCK (Infleqt Audit 7d): how long each item of a stock list
 * has not moved, from up to five files of its movements or from the list's own date of
 * the last movement, and how many years of stock it holds. The rules are
 * `lib/audit-inventory/ageing.ts`'s; this makes a run, shows it and sets it aside, as a
 * valuation is made (`usecases/audit-inventory-runs.ts`), under the same rules:
 *
 *   - A run is made whole or not at all, and the audit is asked again at the end.
 *   - What it was made with is kept with it: the files, the movement types left out,
 *     the thresholds, and the warnings said from the data before it.
 *   - Nothing here proposes a write-down. The thresholds are the auditor's and no
 *     standard sets them; the auditor decides about each item.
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
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { whyNoItems, type NotEnough } from '@/lib/audit-datasets/column-uses';
import { isRunningDataset } from '@/lib/audit-datasets/statuses';
import { CALCULATION_TIMEOUT_MS, CALCULATION_TRANSACTION_MS, LARGE_CALCULATION_ROWS, LARGE_CALCULATION_TIMEOUT_MS, RESULTS_PAGE } from '@/lib/audit-inventory/runs';
import { AGEING_FORMULA_VERSION, AGEING_OUTCOMES, coverageOf, daysForYears, firstDayIsOpening, type AgeingOutcome, type AgeingParameters, type AgeingWarning } from '@/lib/audit-inventory/ageing';
import { assertCanReadInventory, assertCanRecordInventory, mayRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryReadRepository, type DatasetForInventory, type MovementType } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import { AGEING_COLUMNS, ageingSql } from '../repositories/AuditInventoryAgeingSql';
import { AuditRepository } from '../repositories/AuditRepository';
import { logEvent } from '../events/audit';
import { takeCalculationTurn } from '../services/audit-inventory-calculation-turn';
import { factsOf } from '../services/audit-inventory-facts';
import { keyReused } from '../services/audit-inventory-hold';
import { ageingFiguresOf, ageingParametersOf, toAgeingRows, toAgeingSummaries, toAgeingView, type AgeingResultRow, type AgeingRunSummary, type AgeingRunView } from '../services/audit-inventory-ageing-runs';
import { StoredReadingSchema } from '../schemas/audit-dataset.schemas';
import type { InventoryResultsQuery, MakeAgeingRunInput, SetInventoryRunAsideInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';
import { STOPPED, nextNumber, readAudit, readRun, setRunAside, whyNoRows } from './audit-inventory-runs';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

export type { AgeingResultRow, AgeingRunSummary, AgeingRunView };

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);

// ─── What can be chosen ───

export interface AgeingListChoice {
    datasetId: string;
    label: string;
    rows: number;
    day: string;
    /** Null: it can be aged. */
    why: NotEnough | null;
    /** It has its own date of the last movement, so it can be aged without movements. */
    ownDates: boolean;
}

export interface MovementFileChoice {
    datasetId: string;
    label: string;
    rows: number;
    /** Null: its rows can be read. */
    why: NotEnough | null;
    periodStart: string | null;
    periodEnd: string;
    /** How it says what comes in and goes out. Null: not known. */
    flowBy: 'SIGN' | 'COLUMNS' | 'TYPE' | null;
    /** Its movement types, the most lines first. Null: it has no type column, or more than 100 of them. */
    types: MovementType[] | null;
    tooManyTypes: boolean;
}

export interface AgeingChoices {
    stockLists: AgeingListChoice[];
    movements: MovementFileChoice[];
}

export interface AgeingRunsView {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    runs: AgeingRunSummary[];
    newestId: string | null;
    choices: AgeingChoices;
    can: { make: boolean };
}

const TYPES_SHOWN = 100;

async function flowOf(db: PrismaTx, ctx: RequestContext, datasetId: string): Promise<MovementFileChoice['flowBy']> {
    const file = await AuditInventoryReadRepository.fileOf(db, ctx, datasetId);
    const reading = StoredReadingSchema.safeParse(file?.readingJson);
    return reading.success ? (reading.data.flow?.by ?? null) : null;
}

async function readChoices(db: PrismaTx, ctx: RequestContext, auditId: string): Promise<AgeingChoices> {
    const datasets = (await AuditInventoryReadRepository.listForAudit(db, ctx, auditId)).filter((dataset) => factsOf(dataset) !== null && (dataset.status === 'COMPLETE' || isRunningDataset(dataset.status)));
    const movements: MovementFileChoice[] = [];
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
    return {
        stockLists: datasets
            .filter(({ datasetKind }) => datasetKind === 'STOCK_LIST')
            .map((list) => ({ datasetId: list.id, label: list.label, rows: list.rowsTotal, day: isoDay(list.periodEnd)!, why: whyNoItems(factsOf(list)!), ownDates: factsOf(list)!.filledColumns.includes('lastMovementOn') })),
        movements,
    };
}

/** The ageings of an audit, and what another can be made with. */
export async function listAgeingRuns(ctx: RequestContext, auditId: string): Promise<AgeingRunsView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const audit = await readAudit(db, ctx, auditId);
        const closed = isAuditReadOnly(audit.status);
        const runs = await AuditInventoryRunRepository.listForAudit(db, ctx, audit.id, 'AGEING');
        return {
            audit,
            closed,
            runs: await toAgeingSummaries(db, ctx, runs),
            newestId: runs.find(({ setAsideAt }) => setAsideAt === null)?.id ?? null,
            choices: await readChoices(db, ctx, audit.id),
            can: { make: !closed && mayRecordInventory(ctx) },
        };
    });
}

export async function getAgeingRun(ctx: RequestContext, runId: string): Promise<AgeingRunView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => toAgeingView(db, ctx, await readRun(db, ctx, runId, 'AGEING')));
}

export interface AgeingResultsPageView {
    rows: AgeingResultRow[];
    nextAfter: string | null;
    listed: number;
}

/** A page of the listed items of one outcome, the largest first. */
export async function listAgeingResults(ctx: RequestContext, runId: string, query: InventoryResultsQuery): Promise<AgeingResultsPageView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const run = await readRun(db, ctx, runId, 'AGEING');
        const outcome = AGEING_OUTCOMES.find((one) => one === query.outcome);
        if (!outcome) throw badRequest('An ageing has no such outcome.', { reason: 'OUTCOME_UNKNOWN' });
        const audit = await readAudit(db, ctx, run.auditId);
        const found = await AuditInventoryRunRepository.results(db, ctx, run.id, outcome, Number(query.after ?? 0), RESULTS_PAGE + 1, query.decided === undefined ? undefined : query.decided === 'yes');
        const page = found.slice(0, RESULTS_PAGE);
        const mayDecide = !isAuditReadOnly(audit.status) && run.setAsideAt === null && mayRecordInventory(ctx);
        return { rows: await toAgeingRows(db, ctx, run, page, mayDecide), nextAfter: found.length > RESULTS_PAGE ? String(page.at(-1)!.rank) : null, listed: ageingFiguresOf(run).listed[outcome] };
    });
}

export async function setAgeingRunAside(ctx: RequestContext, runId: string, input: SetInventoryRunAsideInput): Promise<AgeingRunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return setRunAside(ctx, runId, input, 'AGEING', toAgeingView);
}

// ─── Making one ───

const same = (amount: string) => fromMillionths(toMillionths(amount));

/** What is asked for, in the one form it is kept in, or a refusal that names what is wrong with it. */
function chosen(input: MakeAgeingRunInput): AgeingParameters {
    const { groups, source, slowDays, obsoleteDays, yearsLimit } = input;
    if (slowDays >= obsoleteDays) throw badRequest('Slow-moving starts before obsolete. Give it fewer days.', { reason: 'DAYS_NOT_IN_ORDER' });
    if (toMillionths(yearsLimit) === BigInt(0)) throw badRequest('Give the years of stock above which an item is listed.', { reason: 'YEARS_NEEDED' });
    const inOrder = <T extends string | null>(values: readonly T[]) => [...values].sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : 1));
    return {
        groups: groups && inOrder(groups),
        source: source.from === 'LIST' ? { from: 'LIST' } : { from: 'MOVEMENTS', datasetIds: [...source.datasetIds].sort(), basis: source.basis, leftOut: inOrder(source.leftOut) },
        slowDays,
        obsoleteDays,
        yearsLimit: same(yearsLimit),
    };
}

async function madeBefore(db: PrismaTx, ctx: RequestContext, input: MakeAgeingRunInput, parameters: AgeingParameters): Promise<StoredRun | null> {
    const known = await AuditInventoryRunRepository.findByCommand(db, ctx, input.commandKey);
    if (known === null) return null;
    const isSame = known.createdByUserId === ctx.userId && known.auditId === input.auditId && known.procedure === 'AGEING' && known.stockDatasetId === input.datasetId && canonicalJson(ageingParametersOf(known)) === canonicalJson(parameters);
    if (!isSame) throw keyReused();
    return known;
}

/** The stock list, or a refusal that names why it cannot be aged. */
async function listToAge(db: PrismaTx, ctx: RequestContext, auditId: string, datasetId: string, parameters: AgeingParameters): Promise<DatasetForInventory> {
    const list = await AuditInventoryReadRepository.get(db, ctx, datasetId);
    if (!list || !factsOf(list) || list.auditId !== auditId || list.status === 'DELETED') throw notFound('Stock list not found');
    const why = whyNoItems(factsOf(list)!);
    switch (why) {
        case null:
            break;
        case 'NOT_A_STOCK_LIST':
            throw new ConflictError('This is not a stock list, so there is nothing in it to age.', { reason: why, side: 'LIST' });
        case 'DATASET_NOT_COMPLETE':
            throw new ConflictError('This stock list was not imported completely, so it cannot be aged.', { reason: why, side: 'LIST' });
        case 'DATASET_SUMMARY_FAILED':
            throw new ConflictError('This stock list could not be added up. A partner or a manager can have it added up again.', { reason: why, side: 'LIST' });
        default:
            throw new ConflictError('This stock list is still being added up. Age it when that is done.', { reason: why, side: 'LIST' });
    }
    if (parameters.source.from === 'LIST' && !factsOf(list)!.filledColumns.includes('lastMovementOn')) {
        throw new ConflictError('This stock list has no date of the last movement. Choose the movements to age it from.', { reason: 'NO_MOVEMENT_DATES', side: 'LIST' });
    }
    return list;
}

interface ToAge {
    list: DatasetForInventory;
    movements: DatasetForInventory[];
}

/** Everything an ageing reads, asked for before it and again after it. */
async function dataToAge(db: PrismaTx, ctx: RequestContext, input: MakeAgeingRunInput, parameters: AgeingParameters): Promise<ToAge> {
    const list = await listToAge(db, ctx, input.auditId, input.datasetId, parameters);
    const movements: DatasetForInventory[] = [];
    if (parameters.source.from === 'MOVEMENTS') {
        for (const datasetId of parameters.source.datasetIds) {
            const dataset = await AuditInventoryReadRepository.get(db, ctx, datasetId);
            if (!dataset || dataset.auditId !== input.auditId || dataset.status === 'DELETED') throw notFound('Client data not found');
            if (dataset.datasetKind !== 'STOCK_MOVEMENTS') throw badRequest('This client data is not stock movements.', { reason: 'WRONG_KIND_OF_DATA', side: 'MOVEMENTS' });
            const why = whyNoRows(dataset);
            if (why === 'DATASET_NOT_COMPLETE') throw new ConflictError('These movements were not imported completely, so nothing can be aged from them.', { reason: why, datasetId, side: 'MOVEMENTS' });
            if (why !== null) throw new ConflictError('The rows of these movements were removed. Import the client’s file again to age from it.', { reason: why, datasetId, side: 'MOVEMENTS' });
            movements.push(dataset);
        }
    }
    return { list, movements };
}

/** The first day the files cover together, or a refusal that names the gap or the two that meet. */
function firstDayOf(movements: readonly DatasetForInventory[], listDay: string): string {
    const covered = coverageOf(
        movements.map(({ id, periodStart, periodEnd }) => ({ datasetId: id, periodStart: isoDay(periodStart), periodEnd: isoDay(periodEnd)! })),
        listDay,
    );
    if ('firstDay' in covered) return covered.firstDay;
    if (covered.problem === 'DATASETS_OVERLAP') throw new ConflictError('Two of these files of movements cover the same days, so their movements would be counted twice.', { reason: covered.problem, datasetIds: covered.datasetIds, side: 'MOVEMENTS' });
    throw new ConflictError('These movements do not cover every day up to the list’s day.', { reason: covered.problem, from: covered.from, to: covered.to, side: 'MOVEMENTS' });
}

/**
 * Age a stock list from its movements or from its own date of the last movement, and keep
 * what was found. The same request sent again answers with the first run.
 */
export async function makeAgeingRun(ctx: RequestContext, input: MakeAgeingRunInput): Promise<AgeingRunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const parameters = chosen(input);
    try {
        return await runInTenantContext(ctx, (db) => make(db, ctx, input, parameters), { timeout: CALCULATION_TRANSACTION_MS });
    } catch (err) {
        if (failureCode(err) !== STOPPED) throw err;
        throw new ConflictError('This calculation took too long and was stopped. Choose fewer product groups or fewer files of movements, or try again later.', { reason: 'CALCULATION_TOO_LONG' });
    }
}

async function make(db: PrismaTx, ctx: RequestContext, input: MakeAgeingRunInput, parameters: AgeingParameters): Promise<AgeingRunView> {
    const audit = await readAudit(db, ctx, input.auditId);
    const before = await madeBefore(db, ctx, input, parameters);
    if (before) return toAgeingView(db, ctx, before);
    await nextNumber(db, ctx, audit, 'AGEING');
    const { list, movements } = await dataToAge(db, ctx, input, parameters);
    const listDay = isoDay(list.periodEnd)!;
    const { source } = parameters;
    const warnings: AgeingWarning[] = [];
    let firstDay: string | null = null;
    let hasOpenings = false;
    let firstDayAsOpening = false;
    if (source.from === 'MOVEMENTS') {
        firstDay = firstDayOf(movements, listDay);
        const flows = new Map<string, MovementFileChoice['flowBy']>();
        for (const dataset of movements) flows.set(dataset.id, await flowOf(db, ctx, dataset.id));
        if ([...flows.values()].includes('SIGN')) warnings.push('FLOW_READ_BY_SIGN');
        if (movements.some((dataset) => !factsOf(dataset)!.filledColumns.includes('movementType'))) warnings.push('ADJUSTMENTS_NOT_TOLD_APART');
        const facts = await AuditInventoryReadRepository.movementFacts(db, ctx, { stockDatasetId: list.id, listDay, parameters, firstDay });
        if (facts.lastLineOn === null) throw new ConflictError('These files have no movement with a quantity, so there is nothing to age from.', { reason: 'NO_MOVEMENT_DATES', side: 'MOVEMENTS' });
        if (facts.lastLineOn < listDay) warnings.push('DATA_ENDS_EARLIER');
        if (facts.movedAfter > 0) warnings.push('MOVED_AFTER_LIST_DAY');
        hasOpenings = facts.hasOpenings;
        // Only a file that says in and out by sign or by two columns can have written its opening balance as receipts.
        const earliest = movements.find(({ periodStart, periodEnd }) => (isoDay(periodStart) ?? isoDay(periodEnd)) === firstDay);
        const flow = earliest ? flows.get(earliest.id) : null;
        if (!hasOpenings && (flow === 'SIGN' || flow === 'COLUMNS') && firstDayIsOpening(facts)) {
            firstDayAsOpening = true;
            hasOpenings = true;
            warnings.push('FIRST_DAY_TAKEN_AS_OPENING');
        }
    }
    const yearDays = firstDay === null ? null : daysForYears({ listDay, firstDay });

    const rows = list.rowsTotal + movements.reduce((all, { rowsTotal }) => all + rowsTotal, 0);
    await takeCalculationTurn(db, ctx, rows);
    const meanwhile = await madeBefore(db, ctx, input, parameters);
    if (meanwhile) return toAgeingView(db, ctx, meanwhile);
    const number = await nextNumber(db, ctx, audit, 'AGEING');
    await AuditInventoryRunRepository.prepare(db, rows > LARGE_CALCULATION_ROWS ? LARGE_CALCULATION_TIMEOUT_MS : CALCULATION_TIMEOUT_MS);
    const id = await AuditInventoryRunRepository.add(
        db,
        ctx,
        {
            auditId: audit.id,
            number,
            procedure: 'AGEING',
            formulaVersion: AGEING_FORMULA_VERSION,
            stockDatasetId: list.id,
            stockDatasetHash: list.contentHash!,
            asAtOn: listDay,
            currency: list.currency,
            parameters,
            warnings,
            commandKey: input.commandKey,
            sources: movements.map((dataset) => ({ datasetId: dataset.id, role: 'MOVEMENTS', contentHash: dataset.contentHash! })),
        },
        ageingSql(ctx, { stockDatasetId: list.id, listDay, parameters, firstDay, yearDays, hasOpenings, firstDayAsOpening }),
        AGEING_COLUMNS,
    );
    await AuditInventoryRunRepository.planAsUsual(db);

    const held = await AuditRepository.lockStatus(db, ctx, audit.id);
    if (!held) throw notFound('Audit not found');
    if (isAuditReadOnly(held.status)) throw new ConflictError('This audit was completed or cancelled meanwhile, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
    await dataToAge(db, ctx, input, parameters);
    const stored = await readRun(db, ctx, id, 'AGEING');
    if (ageingFiguresOf(stored).all.items === 0) throw badRequest('The stock list has nothing in stock in these product groups.', { reason: 'GROUP_NOT_IN_LIST' });
    const view = await toAgeingView(db, ctx, stored);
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
            datasetId: stored.stockDatasetId,
            contentHash: stored.stockDatasetHash,
            sources: stored.sources.map(({ role, datasetId }) => ({ role, datasetId })),
            items: view.figures.all.items,
            listed: view.figures.listed,
        },
    });
    return view;
}
