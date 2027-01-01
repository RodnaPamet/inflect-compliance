/**
 * THE CALCULATIONS OVER A WHOLE STOCK LIST (Infleqt Audit 7c). Valuation is the first:
 * what goods are carried at against what they can be sold for, against what they were
 * last bought for, and the list's own arithmetic. The rules are
 * `lib/audit-inventory/valuation.ts`'s; this makes a run, shows it and sets it aside.
 *
 *   - A run is made whole or not at all: the calculation and what it found are one
 *     statement, and a refusal found on the way or after it takes everything back.
 *   - The audit is not held while it works. It is asked again at the end, so an audit
 *     completed, a dataset deleted or its rows removed meanwhile refuses the run.
 *   - What it was made with is kept with it. Making it again is another run.
 *   - Nothing here proposes a write-down. The program says what is carried above what,
 *     and the auditor judges (`usecases/audit-inventory-run-judgement.ts`).
 *
 * Fieldwork, while the audit is planned or in progress. Audit edition only.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { failureCode } from '@/lib/errors/failure-code';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { fromMillionths, toMillionths, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { whyNoItems, type NotEnough } from '@/lib/audit-datasets/column-uses';
import { vatIn } from '@/lib/audit-datasets/header-suggestions';
import { isRunningDataset } from '@/lib/audit-datasets/statuses';
import { REASON_MAX } from '@/lib/audit-inventory/count';
import { CALCULATION_TIMEOUT_MS, CALCULATION_TRANSACTION_MS, LARGE_CALCULATION_ROWS, LARGE_CALCULATION_TIMEOUT_MS, RESULTS_PAGE, RUNS_KEPT_MAX, RUNS_LIVE_MAX, type RunProcedure } from '@/lib/audit-inventory/runs';
import { VALUATION_FORMULA_VERSION, VALUATION_OUTCOMES, rateBetween, type ValuationOutcome, type ValuationParameters, type ValuationWarning } from '@/lib/audit-inventory/valuation';
import { assertCanReadInventory, assertCanRecordInventory, mayRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryReadRepository, type DatasetForInventory } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository, type RunSourceRole, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import { VALUATION_COLUMNS, valuationSql } from '../repositories/AuditInventoryValuationSql';
import { AuditRepository } from '../repositories/AuditRepository';
import { logEvent } from '../events/audit';
import { takeCalculationTurn } from '../services/audit-inventory-calculation-turn';
import { factsOf } from '../services/audit-inventory-facts';
import { holdRun, keyReused } from '../services/audit-inventory-hold';
import { cleanOrNull } from '../services/audit-inventory-records';
import { figuresOf, parametersOf, toResultRows, toRunSummaries, toRunView, type ChangedSince, type DamagedAtCount, type DecidedAbout, type ResultRow, type RunConclusionView, type RunDecisionView, type RunFiguresThen, type RunSummary, type RunView } from '../services/audit-inventory-runs';
import { StoredMappingSchema } from '../schemas/audit-dataset.schemas';
import type { InventoryResultsQuery, InventoryRunsQuery, MakeInventoryRunInput, SetInventoryRunAsideInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';

export type { ChangedSince, DamagedAtCount, DecidedAbout, ResultRow, RunConclusionView, RunDecisionView, RunFiguresThen, RunSummary, RunView };

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);

// ─── What can be chosen ───

interface Choice {
    datasetId: string;
    label: string;
    currency: string | null;
    rows: number;
}
export interface StockListChoice extends Choice {
    day: string;
    /** Null: it can be judged. */
    why: NotEnough | null;
    /** It has a unit cost and an amount beside it, and its rows: its own arithmetic is tested in every run. */
    ownArithmetic: boolean;
}
export interface PriceChoice extends Choice {
    /** Null: it can be compared with. */
    why: NotEnough | null;
    vatIncluded: boolean;
    /** Of sales and purchases: the days they cover. A price list shows one day. */
    periodStart: string | null;
    periodEnd: string;
}
export interface PurchasesChoice extends Omit<PriceChoice, 'vatIncluded'> {
    /** The header of the cost column in the client's file, and what it says of VAT. Null: it is not told, or says nothing. */
    costHeader: string | null;
    headerSaysVat: 'INCLUDED' | 'EXCLUDED' | null;
}
export interface ValuationChoices {
    /** Newest first, each of them. What is in another currency than the list is refused, but for lev and euro. */
    stockLists: StockListChoice[];
    priceLists: PriceChoice[];
    sales: PriceChoice[];
    purchases: PurchasesChoice[];
}

export interface RunsView {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    /** The newest first, those set aside too. */
    runs: RunSummary[];
    /** The newest that is not set aside. */
    newestId: string | null;
    choices: ValuationChoices;
    can: { make: boolean };
}

/** Why the rows of a file beside the list cannot be read. */
export const whyNoRows = ({ status, linesRemovedAt }: DatasetForInventory): NotEnough | null => (status !== 'COMPLETE' ? 'DATASET_NOT_COMPLETE' : linesRemovedAt !== null ? 'DATASET_LINES_REMOVED' : null);
const hasOwnArithmetic = (list: DatasetForInventory) => {
    const { filledColumns, linesRemoved } = factsOf(list)!;
    return { columns: filledColumns.includes('unitCost') && filledColumns.includes('amount'), rows: !linesRemoved };
};
/** Why a stock list cannot be judged. */
const whyNotJudged = (list: DatasetForInventory, hasValue: boolean): NotEnough | null => whyNoItems(factsOf(list)!) ?? (hasValue ? null : 'STOCK_VALUE_MISSING');

export async function costHeaderOf(db: PrismaTx, ctx: RequestContext, datasetId: string): Promise<string | null> {
    const file = await AuditInventoryReadRepository.fileOf(db, ctx, datasetId);
    const mapping = StoredMappingSchema.safeParse(file?.mappingJson);
    return mapping.success ? ((mapping.data.unitCost ?? mapping.data.amount)?.header ?? null) : null;
}

async function readChoices(db: PrismaTx, ctx: RequestContext, auditId: string): Promise<ValuationChoices> {
    // One that failed or was refused is no choice; one on its way says so.
    const datasets = (await AuditInventoryReadRepository.listForAudit(db, ctx, auditId)).filter((dataset) => factsOf(dataset) !== null && (dataset.status === 'COMPLETE' || isRunningDataset(dataset.status)));
    const of = (kind: DatasetKind) => datasets.filter(({ datasetKind }) => datasetKind === kind);
    const valued = await AuditInventoryReadRepository.listsWithValue(db, ctx, of('STOCK_LIST').map(({ id }) => id));
    const choice = ({ id, label, currency, rowsTotal }: DatasetForInventory): Choice => ({ datasetId: id, label, currency, rows: rowsTotal });
    const beside = (dataset: DatasetForInventory) => ({ ...choice(dataset), why: whyNoRows(dataset), periodStart: isoDay(dataset.periodStart), periodEnd: isoDay(dataset.periodEnd)! });
    const purchases: PurchasesChoice[] = [];
    for (const dataset of of('PURCHASE_COSTS')) {
        const costHeader = await costHeaderOf(db, ctx, dataset.id);
        purchases.push({ ...beside(dataset), costHeader, headerSaysVat: vatIn(costHeader ?? '') });
    }
    return {
        stockLists: of('STOCK_LIST').map((list) => {
            const own = hasOwnArithmetic(list);
            return { ...choice(list), day: isoDay(list.periodEnd)!, why: whyNotJudged(list, valued.has(list.id)), ownArithmetic: own.columns && own.rows };
        }),
        priceLists: of('PRICE_LIST').map((dataset) => ({ ...beside(dataset), vatIncluded: dataset.vatBasis === 'INCLUDED' })),
        sales: of('SALES_LINES').map((dataset) => ({ ...beside(dataset), vatIncluded: dataset.vatBasis === 'INCLUDED' })),
        purchases,
    };
}

export async function readAudit(db: PrismaTx, ctx: RequestContext, auditId: string) {
    const audit = await db.audit.findFirst({ where: { id: auditId, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true, title: true, status: true } });
    if (!audit) throw notFound('Audit not found');
    return audit;
}

/** The runs of one procedure in an audit, and what another can be made with. */
export async function listInventoryRuns(ctx: RequestContext, query: InventoryRunsQuery): Promise<RunsView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const audit = await readAudit(db, ctx, query.auditId);
        const closed = isAuditReadOnly(audit.status);
        const runs = await AuditInventoryRunRepository.listForAudit(db, ctx, audit.id, query.procedure);
        return {
            audit,
            closed,
            runs: await toRunSummaries(db, ctx, runs),
            newestId: runs.find(({ setAsideAt }) => setAsideAt === null)?.id ?? null,
            choices: await readChoices(db, ctx, audit.id),
            can: { make: !closed && mayRecordInventory(ctx) },
        };
    });
}

/** A run of this procedure: one of another is not found, so that no reader of one reads the other's figures as its own. */
export async function readRun(db: PrismaTx, ctx: RequestContext, runId: string, procedure: RunProcedure = 'VALUATION'): Promise<StoredRun> {
    const run = await AuditInventoryRunRepository.get(db, ctx, runId);
    if (!run || run.procedure !== procedure) throw notFound('Calculation not found');
    return run;
}

/** Which procedure a run is of, for a route that serves them all. */
export async function procedureOfRun(ctx: RequestContext, runId: string): Promise<RunProcedure> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const run = await AuditInventoryRunRepository.get(db, ctx, runId);
        if (!run) throw notFound('Calculation not found');
        return run.procedure as RunProcedure;
    });
}

export async function getInventoryRun(ctx: RequestContext, runId: string): Promise<RunView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => toRunView(db, ctx, await readRun(db, ctx, runId)));
}

export interface ResultsPageView {
    rows: ResultRow[];
    /** What `after` is for the next page; null at the end. */
    nextAfter: string | null;
    /** How many of this outcome are listed. More can have been found: `figures` has them all. */
    listed: number;
}

/** A page of the listed items of one outcome, the largest first. */
export async function listInventoryResults(ctx: RequestContext, runId: string, query: InventoryResultsQuery): Promise<ResultsPageView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const run = await readRun(db, ctx, runId);
        const outcome = VALUATION_OUTCOMES.find((one) => one === query.outcome);
        if (!outcome) throw badRequest('A valuation has no such outcome.', { reason: 'OUTCOME_UNKNOWN' });
        const audit = await readAudit(db, ctx, run.auditId);
        const found = await AuditInventoryRunRepository.results(db, ctx, run.id, outcome, Number(query.after ?? 0), RESULTS_PAGE + 1, query.decided === undefined ? undefined : query.decided === 'yes');
        const page = found.slice(0, RESULTS_PAGE);
        const mayDecide = !isAuditReadOnly(audit.status) && run.setAsideAt === null && mayRecordInventory(ctx);
        return { rows: await toResultRows(db, ctx, run, page, mayDecide), nextAfter: found.length > RESULTS_PAGE ? String(page.at(-1)!.rank) : null, listed: figuresOf(run).listed[outcome] };
    });
}

// ─── Making one ───

const same = (amount: string) => fromMillionths(toMillionths(amount));

/** What is asked for, in the one form it is kept in, or a refusal that names what is wrong with it. */
function chosen(input: MakeInventoryRunInput): ValuationParameters {
    const { groups, selling, purchases, smallest } = input;
    if (selling !== null && toMillionths(selling.sellingCost) + toMillionths(selling.completionCost) >= toMillionths('100')) {
        throw badRequest('The costs of selling and completing take the whole price. Together they have to be below 100%.', { reason: 'COSTS_TAKE_THE_WHOLE_PRICE' });
    }
    if (selling?.from === 'SALES' && selling.firstDay > selling.lastDay) throw badRequest('The first day is after the last one.', { reason: 'DAYS_NOT_IN_ORDER' });
    if (purchases !== null && purchases.includesVat && purchases.vatRate === null) throw badRequest('Give the VAT rate that the purchase costs include.', { reason: 'VAT_RATE_NEEDED', side: 'PURCHASES' });
    if (purchases !== null && !purchases.includesVat && purchases.vatRate !== null) throw badRequest('These purchase costs do not include VAT, so they need no rate.', { reason: 'VAT_RATE_NOT_NEEDED', side: 'PURCHASES' });
    const shared = selling && { datasetId: selling.datasetId, sellingCost: same(selling.sellingCost), completionCost: same(selling.completionCost), vatRate: selling.vatRate === null ? null : same(selling.vatRate) };
    return {
        // As the list has them: every character counts. In one order, so that the same choice is the same.
        groups: groups && [...groups].sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : 1)),
        selling:
            selling === null || shared === null
                ? null
                : selling.from === 'PRICE_LIST'
                  ? { from: 'PRICE_LIST', ...shared, discount: same(selling.discount), later: selling.later }
                  : { from: 'SALES', ...shared, firstDay: selling.firstDay, lastDay: selling.lastDay, smallestShare: same(selling.smallestShare) },
        purchases: purchases && { datasetId: purchases.datasetId, vatRate: purchases.vatRate === null ? null : same(purchases.vatRate) },
        smallest: { amount: same(smallest.amount), percent: same(smallest.percent) },
    };
}

/** What was already made with this key, when it is the same run. */
async function madeBefore(db: PrismaTx, ctx: RequestContext, input: MakeInventoryRunInput, parameters: ValuationParameters): Promise<StoredRun | null> {
    const known = await AuditInventoryRunRepository.findByCommand(db, ctx, input.commandKey);
    if (known === null) return null;
    const isSame = known.createdByUserId === ctx.userId && known.auditId === input.auditId && known.procedure === input.procedure && known.stockDatasetId === input.datasetId && canonicalJson(parametersOf(known)) === canonicalJson(parameters);
    if (!isSame) throw keyReused();
    return known;
}

/** The audit takes another run of this procedure. Returns its number. */
export async function nextNumber(db: PrismaTx, ctx: RequestContext, audit: { id: string; status: string }, procedure: RunProcedure): Promise<number> {
    if (isAuditReadOnly(audit.status)) throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
    const runs = await AuditInventoryRunRepository.howMany(db, ctx, audit.id);
    const most = RUNS_LIVE_MAX[procedure];
    if (runs.filter((run) => run.procedure === procedure && run.live).length >= most) {
        throw new ConflictError(`An audit holds up to ${most} calculations of one kind. Set one aside first.`, { reason: 'RUNS_MAX', max: most, of: 'LIVE' });
    }
    if (runs.filter((run) => run.procedure !== 'COUNT_COMPARISON').length >= RUNS_KEPT_MAX) {
        throw new ConflictError(`An audit keeps up to ${RUNS_KEPT_MAX} calculations over the whole list, those set aside included.`, { reason: 'RUNS_MAX', max: RUNS_KEPT_MAX, of: 'KEPT' });
    }
    return (runs[0]?.number ?? 0) + 1;
}

/** Which of the files a refusal is about, so that a form says it beside that one. */
export type Side = 'LIST' | 'SELLING' | 'PURCHASES' | 'SALES';

/** The stock list, or a refusal that names why it cannot be judged. */
async function listToJudge(db: PrismaTx, ctx: RequestContext, auditId: string, datasetId: string): Promise<DatasetForInventory> {
    const list = await AuditInventoryReadRepository.get(db, ctx, datasetId);
    if (!list || !factsOf(list) || list.auditId !== auditId || list.status === 'DELETED') throw notFound('Stock list not found');
    const why = whyNotJudged(list, (await AuditInventoryReadRepository.listsWithValue(db, ctx, [list.id])).has(list.id));
    switch (why) {
        case null:
            return list;
        case 'NOT_A_STOCK_LIST':
            throw new ConflictError('This is not a stock list, so there is nothing in it to value.', { reason: why, side: 'LIST' });
        case 'DATASET_NOT_COMPLETE':
            throw new ConflictError('This stock list was not imported completely, so it cannot be compared with anything.', { reason: why, side: 'LIST' });
        case 'STOCK_VALUE_MISSING':
            throw new ConflictError('This stock list has no costs, so there is nothing to compare a price with.', { reason: why, side: 'LIST' });
        case 'DATASET_SUMMARY_FAILED':
            throw new ConflictError('This stock list could not be added up. A partner or a manager can have it added up again.', { reason: why, side: 'LIST' });
        default:
            throw new ConflictError('This stock list is still being added up. Compare it when that is done.', { reason: why, side: 'LIST' });
    }
}

/** A file beside the list whose rows can be read, of this kind, or a refusal. */
export async function fileBeside(db: PrismaTx, ctx: RequestContext, auditId: string, datasetId: string, kind: DatasetKind, side: Side): Promise<DatasetForInventory> {
    const dataset = await AuditInventoryReadRepository.get(db, ctx, datasetId);
    if (!dataset || dataset.auditId !== auditId || dataset.status === 'DELETED') throw notFound('Client data not found');
    if (dataset.datasetKind !== kind) throw badRequest('This client data is of another kind than the one you chose it for.', { reason: 'WRONG_KIND_OF_DATA', side });
    if (whyNoRows(dataset) === 'DATASET_NOT_COMPLETE') throw new ConflictError('This client data was not imported completely, so nothing can be compared with it.', { reason: 'DATASET_NOT_COMPLETE', datasetId, side });
    if (whyNoRows(dataset) !== null) throw new ConflictError('The rows of this client data were removed. Import the client’s file again to compare with it.', { reason: 'DATASET_LINES_REMOVED', datasetId, side });
    return dataset;
}

export function rateInto(list: DatasetForInventory, beside: DatasetForInventory, side: Side): { up: string; down: string } {
    const rate = list.currency !== null && beside.currency !== null ? rateBetween(beside.currency, list.currency) : null;
    if (rate === null) throw new ConflictError('The two files are in different currencies. Only the lev and the euro are compared, at the fixed rate.', { reason: 'CURRENCIES_DIFFER', list: list.currency, beside: beside.currency, side });
    return rate;
}

interface ToCompare {
    list: DatasetForInventory;
    selling: DatasetForInventory | null;
    purchases: DatasetForInventory | null;
}

/** Everything a valuation reads, asked for before it and again after it. */
async function dataToCompare(db: PrismaTx, ctx: RequestContext, input: MakeInventoryRunInput, parameters: ValuationParameters): Promise<ToCompare> {
    const list = await listToJudge(db, ctx, input.auditId, input.datasetId);
    const { selling, purchases } = parameters;
    return {
        list,
        selling: selling && (await fileBeside(db, ctx, input.auditId, selling.datasetId, selling.from === 'PRICE_LIST' ? 'PRICE_LIST' : 'SALES_LINES', 'SELLING')),
        purchases: purchases && (await fileBeside(db, ctx, input.auditId, purchases.datasetId, 'PURCHASE_COSTS', 'PURCHASES')),
    };
}

/** What cannot be compared as it was asked, by name. */
function assertComparable({ list, selling, purchases }: ToCompare, parameters: ValuationParameters): void {
    const own = hasOwnArithmetic(list);
    if (selling === null && purchases === null && !(own.columns && own.rows)) {
        throw new ConflictError('Choose a price list, sales or purchase costs to compare with. This stock list has nothing of its own to test.', { reason: 'NO_PRICE_TO_COMPARE' });
    }
    if (selling === null || parameters.selling === null) return;
    const { vatRate } = parameters.selling;
    if (selling.vatBasis === 'INCLUDED' && vatRate === null) throw badRequest('These prices include VAT. Give the rate.', { reason: 'VAT_RATE_NEEDED', side: 'SELLING' });
    if (selling.vatBasis !== 'INCLUDED' && vatRate !== null) throw badRequest('These prices do not include VAT, so they need no rate.', { reason: 'VAT_RATE_NOT_NEEDED', side: 'SELLING' });
    if (parameters.selling.from !== 'SALES') return;
    const { firstDay, lastDay } = parameters.selling;
    const [starts, ends] = [isoDay(selling.periodStart), isoDay(selling.periodEnd)!];
    if (lastDay > ends || (starts !== null && firstDay < starts)) {
        throw badRequest('The sales do not cover all of these days.', { reason: 'SALES_DAYS_NOT_COVERED', from: starts, to: ends });
    }
}

export const STOPPED = '57014';

/**
 * Compare a stock list with prices, with purchase costs and with itself, and keep what
 * was found. The same request sent again answers with the first run.
 */
export async function makeInventoryRun(ctx: RequestContext, input: MakeInventoryRunInput): Promise<RunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const parameters = chosen(input);
    try {
        return await runInTenantContext(ctx, (db) => make(db, ctx, input, parameters), { timeout: CALCULATION_TRANSACTION_MS });
    } catch (err) {
        if (failureCode(err) !== STOPPED) throw err;
        throw new ConflictError('This calculation took too long and was stopped. Compare the prices and the purchases in two calculations, choose fewer product groups, or try again later.', { reason: 'CALCULATION_TOO_LONG' });
    }
}

async function make(db: PrismaTx, ctx: RequestContext, input: MakeInventoryRunInput, parameters: ValuationParameters): Promise<RunView> {
    const audit = await readAudit(db, ctx, input.auditId);
    const before = await madeBefore(db, ctx, input, parameters);
    if (before) return toRunView(db, ctx, before);
    await nextNumber(db, ctx, audit, input.procedure);
    const data = await dataToCompare(db, ctx, input, parameters);
    const { list, selling, purchases } = data;
    assertComparable(data, parameters);
    const [sellingRate, purchaseRate] = [selling && rateInto(list, selling, 'SELLING'), purchases && rateInto(list, purchases, 'PURCHASES')];
    const own = hasOwnArithmetic(list);
    const warnings: ValuationWarning[] = [];
    if ([sellingRate, purchaseRate].some((rate) => rate !== null && (rate.up !== '1' || rate.down !== '1'))) warnings.push('LEV_AND_EURO_COMPARED');
    if (own.columns && !own.rows) warnings.push('LIST_ROWS_REMOVED');
    if (purchases && parameters.purchases!.vatRate === null && vatIn((await costHeaderOf(db, ctx, purchases.id)) ?? '') === 'INCLUDED') warnings.push('COST_HEADER_SAYS_VAT');

    const rows = list.rowsTotal + (selling?.rowsTotal ?? 0) + (purchases?.rowsTotal ?? 0);
    await takeCalculationTurn(db, ctx, rows);
    // The same request sent twice: the first one can have ended between the question above and this turn.
    const meanwhile = await madeBefore(db, ctx, input, parameters);
    if (meanwhile) return toRunView(db, ctx, meanwhile);
    const sources: Array<[RunSourceRole, DatasetForInventory | null]> = [[parameters.selling?.from === 'SALES' ? 'SALES' : 'PRICE', selling], ['PURCHASES', purchases]];
    // Under the workspace's turn, so no other run takes this number.
    const number = await nextNumber(db, ctx, audit, input.procedure);
    const listDay = isoDay(list.periodEnd)!;
    await AuditInventoryRunRepository.prepare(db, rows > LARGE_CALCULATION_ROWS ? LARGE_CALCULATION_TIMEOUT_MS : CALCULATION_TIMEOUT_MS);
    const id = await AuditInventoryRunRepository.add(
        db,
        ctx,
        {
            auditId: audit.id,
            number,
            procedure: input.procedure,
            formulaVersion: VALUATION_FORMULA_VERSION,
            stockDatasetId: list.id,
            stockDatasetHash: list.contentHash!,
            asAtOn: listDay,
            currency: list.currency,
            parameters,
            warnings,
            commandKey: input.commandKey,
            sources: sources.flatMap(([role, dataset]) => (dataset === null ? [] : [{ datasetId: dataset.id, role, contentHash: dataset.contentHash! }])),
        },
        valuationSql(ctx, { stockDatasetId: list.id, listDay, priceListDay: parameters.selling?.from === 'PRICE_LIST' ? isoDay(selling!.periodEnd) : null, parameters, sellingRate, purchaseRate, ownArithmetic: own.columns && own.rows }),
        VALUATION_COLUMNS,
    );
    await AuditInventoryRunRepository.planAsUsual(db);

    // Only now is the audit held, for the moments it takes to finish. Everything that could have changed is asked again.
    const held = await AuditRepository.lockStatus(db, ctx, audit.id);
    if (!held) throw notFound('Audit not found');
    if (isAuditReadOnly(held.status)) throw new ConflictError('This audit was completed or cancelled meanwhile, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
    await dataToCompare(db, ctx, input, parameters);
    const stored = await readRun(db, ctx, id);
    assertCompared(stored);
    const view = await toRunView(db, ctx, stored);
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

/** Something was compared with something. Asked of the run that was just made, which is taken back when not. */
function assertCompared(run: StoredRun): void {
    const { all, selling, purchases } = figuresOf(run);
    if (all.items === 0) throw badRequest('The stock list has nothing in these product groups.', { reason: 'GROUP_NOT_IN_LIST' });
    // One file without a single code of the list is the wrong file, or writes the codes another way.
    const none = [...(selling?.found === 0 ? ['SELLING'] : []), ...(purchases?.found === 0 ? ['PURCHASES'] : [])];
    if (none.length > 0) throw new ConflictError('No item of the stock list is in the other file. Check that both write the item codes the same way.', { reason: 'NO_ITEM_IN_COMMON', sides: none });
}

// ─── Setting aside ───

/** Set a run aside: it no longer counts, what is in it stays, and the data it read can be deleted. Asked again the same way it answers with it. */
export async function setInventoryRunAside(ctx: RequestContext, runId: string, input: SetInventoryRunAsideInput): Promise<RunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return setRunAside(ctx, runId, input, 'VALUATION', toRunView);
}

/** Of any procedure, shown as its own view. */
export async function setRunAside<View>(ctx: RequestContext, runId: string, input: SetInventoryRunAsideInput, procedure: RunProcedure, toView: (db: PrismaTx, ctx: RequestContext, run: StoredRun) => Promise<View>): Promise<View> {
    // Its callers ask the edition, each in its own body, after the permission.
    assertCanRecordInventory(ctx);
    const note = cleanOrNull(input.setAside.note, REASON_MAX);
    const { code } = input.setAside;
    if (code === 'OTHER_REASON' && note === null) throw badRequest('Say why this calculation is set aside.', { reason: 'NOTE_NEEDED' });
    return runInTenantContext(ctx, async (db) => {
        const { run, assertOpen } = await holdRun(db, ctx, runId, 'ALONE');
        if (run.procedure !== procedure) throw notFound('Calculation not found');
        if (run.setAsideAt !== null && run.setAsideByUserId === ctx.userId && run.setAsideCode === code && run.setAsideNote === note) return toView(db, ctx, run);
        assertOpen();
        if (!(await AuditInventoryRunRepository.setAside(db, ctx, run.id, { code, note }))) throw new ConflictError('This calculation was set aside.', { reason: 'RUN_SET_ASIDE' });
        const view = await toView(db, ctx, await readRun(db, ctx, run.id, procedure));
        await logEvent(db, ctx, {
            action: 'INVENTORY_RUN_SET_ASIDE',
            entityType: 'AuditInventoryRun',
            entityId: run.id,
            detailsJson: { category: 'custom', event: 'inventory_run_set_aside', auditId: run.auditId, number: run.number, procedure: run.procedure, code, explained: note !== null },
        });
        return view;
    });
}
