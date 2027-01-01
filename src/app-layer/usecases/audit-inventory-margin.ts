/**
 * MARGIN PER PRODUCT AND PERIOD (Infleqt Audit 8a): from a client's sales, and from its
 * purchase costs for the lines without a cost, what each product sold for, cost and made in
 * each month, quarter or year. The rules are `lib/audit-inventory/margin.ts`'s; this makes a
 * run, shows it and sets it aside, as a valuation is made (`usecases/audit-inventory-runs.ts`),
 * under the same rules:
 *
 *   - A run is made whole or not at all, and the audit is asked again at the end.
 *   - What it was made with is kept with it: the files, the period, the groups and the rates.
 *   - A margin that is not whole is not given: a line without a revenue or a cost leaves its
 *     product's margin out, with how many lines had each, and nothing is read as a zero.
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
import { marginReadiness, salesHaveCost, type NotEnough } from '@/lib/audit-datasets/column-uses';
import { isRunningDataset } from '@/lib/audit-datasets/statuses';
import { vatIn } from '@/lib/audit-datasets/header-suggestions';
import { CALCULATION_TIMEOUT_MS, CALCULATION_TRANSACTION_MS, LARGE_CALCULATION_ROWS, LARGE_CALCULATION_TIMEOUT_MS, RESULTS_PAGE } from '@/lib/audit-inventory/runs';
import { MARGIN_FORMULA_VERSION, MARGIN_OUTCOMES, MARGIN_PERIODS_MAX, periodsBetween, type MarginParameters, type MarginWarning } from '@/lib/audit-inventory/margin';
import { assertCanReadInventory, assertCanRecordInventory, mayRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryReadRepository, type DatasetForInventory } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import { MARGIN_COLUMNS, marginSql } from '../repositories/AuditInventoryMarginSql';
import { AuditRepository } from '../repositories/AuditRepository';
import { logEvent } from '../events/audit';
import { takeCalculationTurn } from '../services/audit-inventory-calculation-turn';
import { factsOf } from '../services/audit-inventory-facts';
import { keyReused } from '../services/audit-inventory-hold';
import { marginFiguresOf, marginParametersOf, toMarginRows, toMarginSummaries, toMarginView, type MarginResultRow, type MarginRunSummary, type MarginRunView } from '../services/audit-inventory-margin-runs';
import type { InventoryResultsQuery, MakeMarginRunInput, SetInventoryRunAsideInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';
import { STOPPED, costHeaderOf, fileBeside, nextNumber, rateInto, readAudit, readRun, setRunAside, whyNoRows } from './audit-inventory-runs';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

export type { MarginResultRow, MarginRunSummary, MarginRunView };

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);

// ─── What can be chosen ───

export interface MarginFileChoice {
    datasetId: string;
    label: string;
    rows: number;
    /** Null: its rows can be read. */
    why: NotEnough | null;
    periodStart: string | null;
    periodEnd: string;
    currency: string | null;
    /** Of sales: whether their amounts include VAT. Null: not said. */
    vatBasis: string | null;
    /** Of sales: whether any line gives a cost. */
    hasCost: boolean;
}

export interface MarginRunsView {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    runs: MarginRunSummary[];
    newestId: string | null;
    /** What the audit's data is enough for: null, enough. */
    why: NotEnough | null;
    choices: { sales: MarginFileChoice[]; purchases: MarginFileChoice[] };
    can: { make: boolean };
}

async function readChoices(db: PrismaTx, ctx: RequestContext, auditId: string): Promise<{ why: NotEnough | null; choices: MarginRunsView['choices'] }> {
    const datasets = (await AuditInventoryReadRepository.listForAudit(db, ctx, auditId)).filter((dataset) => factsOf(dataset) !== null && (dataset.status === 'COMPLETE' || isRunningDataset(dataset.status)));
    const choice = (dataset: DatasetForInventory): MarginFileChoice => ({
        datasetId: dataset.id,
        label: dataset.label,
        rows: dataset.rowsTotal,
        why: whyNoRows(dataset),
        periodStart: isoDay(dataset.periodStart),
        periodEnd: isoDay(dataset.periodEnd)!,
        currency: dataset.currency,
        vatBasis: dataset.vatBasis,
        hasCost: salesHaveCost(factsOf(dataset)!),
    });
    return {
        why: marginReadiness(datasets.map((dataset) => factsOf(dataset)!)).why,
        choices: {
            sales: datasets.filter(({ datasetKind }) => datasetKind === 'SALES_LINES').map(choice),
            purchases: datasets.filter(({ datasetKind }) => datasetKind === 'PURCHASE_COSTS').map(choice),
        },
    };
}

/** The margins of an audit, and what another can be made with. */
export async function listMarginRuns(ctx: RequestContext, auditId: string): Promise<MarginRunsView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const audit = await readAudit(db, ctx, auditId);
        const closed = isAuditReadOnly(audit.status);
        const runs = await AuditInventoryRunRepository.listForAudit(db, ctx, audit.id, 'MARGIN');
        const { why, choices } = await readChoices(db, ctx, audit.id);
        return {
            audit,
            closed,
            runs: await toMarginSummaries(db, ctx, runs),
            newestId: runs.find(({ setAsideAt }) => setAsideAt === null)?.id ?? null,
            why,
            choices,
            can: { make: !closed && why === null && mayRecordInventory(ctx) },
        };
    });
}

export async function getMarginRun(ctx: RequestContext, runId: string): Promise<MarginRunView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => toMarginView(db, ctx, await readRun(db, ctx, runId, 'MARGIN')));
}

export interface MarginResultsPageView {
    rows: MarginResultRow[];
    nextAfter: string | null;
    listed: number;
}

/** A page of the listed products, the largest revenue first, or of one exception, the largest shortfall first. */
export async function listMarginResults(ctx: RequestContext, runId: string, query: InventoryResultsQuery): Promise<MarginResultsPageView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const run = await readRun(db, ctx, runId, 'MARGIN');
        const outcome = MARGIN_OUTCOMES.find((one) => one === query.outcome);
        if (!outcome) throw badRequest('A margin has no such outcome.', { reason: 'OUTCOME_UNKNOWN' });
        if (outcome === 'LISTED' && query.decided !== undefined) throw badRequest('Nothing is decided about the products a margin only lists.', { reason: 'NOTHING_DECIDED' });
        const audit = await readAudit(db, ctx, run.auditId);
        const group = query.group === undefined ? undefined : query.group === '-' ? null : query.group.slice(1);
        const found = await AuditInventoryRunRepository.results(db, ctx, run.id, outcome, Number(query.after ?? 0), RESULTS_PAGE + 1, query.decided === undefined ? undefined : query.decided === 'yes', group);
        const page = found.slice(0, RESULTS_PAGE);
        const mayDecide = outcome !== 'LISTED' && !isAuditReadOnly(audit.status) && run.setAsideAt === null && mayRecordInventory(ctx);
        const figures = marginFiguresOf(run);
        return {
            rows: await toMarginRows(db, ctx, run, page, mayDecide),
            nextAfter: found.length > RESULTS_PAGE ? String(page.at(-1)!.rank) : null,
            listed: group !== undefined ? await AuditInventoryRunRepository.countInGroup(db, ctx, run.id, outcome, group) : outcome === 'LISTED' ? figures.listed : (figures.found?.[outcome]?.kept ?? 0),
        };
    });
}

export async function setMarginRunAside(ctx: RequestContext, runId: string, input: SetInventoryRunAsideInput): Promise<MarginRunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return setRunAside(ctx, runId, input, 'MARGIN', toMarginView);
}

// ─── Making one ───

const same = (amount: string) => fromMillionths(toMillionths(amount));
const NONE = BigInt(0);

/** What is asked for, in the one form it is kept in, or a refusal that names what is wrong with it. */
function chosen(input: MakeMarginRunInput): MarginParameters {
    const { period, groups, vatRate, purchases, thinPercent, sharpPoints } = input;
    if (purchases !== null && purchases.includesVat && purchases.vatRate === null) throw badRequest('Give the VAT rate that the purchase costs include.', { reason: 'VAT_RATE_NEEDED', side: 'PURCHASES' });
    if (purchases !== null && !purchases.includesVat && purchases.vatRate !== null) throw badRequest('These purchase costs do not include VAT, so they need no rate.', { reason: 'VAT_RATE_NOT_NEEDED', side: 'PURCHASES' });
    const rate = (value: string | null) => (value === null || toMillionths(value) === NONE ? null : same(value));
    const inOrder = <T extends string | null>(values: readonly T[]) => [...values].sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : 1));
    return {
        period,
        groups: groups && inOrder(groups),
        vatRate: vatRate === null ? null : same(vatRate),
        purchases: purchases && { datasetId: purchases.datasetId, vatRate: rate(purchases.vatRate) },
        thresholds: { thinPercent: same(thinPercent), sharpPoints: same(sharpPoints) },
    };
}

async function madeBefore(db: PrismaTx, ctx: RequestContext, input: MakeMarginRunInput, parameters: MarginParameters): Promise<StoredRun | null> {
    const known = await AuditInventoryRunRepository.findByCommand(db, ctx, input.commandKey);
    if (known === null) return null;
    const isSame = known.createdByUserId === ctx.userId && known.auditId === input.auditId && known.procedure === 'MARGIN' && known.stockDatasetId === input.datasetId && canonicalJson(marginParametersOf(known)) === canonicalJson(parameters);
    if (!isSame) throw keyReused();
    return known;
}

interface ToAdd {
    sales: DatasetForInventory;
    purchases: DatasetForInventory | null;
}

/** Everything a margin reads, asked for before it and again after it. */
async function dataToAdd(db: PrismaTx, ctx: RequestContext, input: MakeMarginRunInput, parameters: MarginParameters): Promise<ToAdd> {
    const sales = await fileBeside(db, ctx, input.auditId, input.datasetId, 'SALES_LINES', 'SALES');
    const purchases = parameters.purchases && (await fileBeside(db, ctx, input.auditId, parameters.purchases.datasetId, 'PURCHASE_COSTS', 'PURCHASES'));
    if (sales.currency === null) throw new ConflictError('These sales say no currency, so their amounts cannot be added up.', { reason: 'CURRENCY_MISSING', side: 'SALES' });
    if (sales.vatBasis === 'INCLUDED' && parameters.vatRate === null) throw badRequest('These sales include VAT. Give the rate.', { reason: 'VAT_RATE_NEEDED', side: 'SALES' });
    if (sales.vatBasis !== 'INCLUDED' && parameters.vatRate !== null) throw badRequest('These sales do not include VAT, so they need no rate.', { reason: 'VAT_RATE_NOT_NEEDED', side: 'SALES' });
    if (purchases === null && !salesHaveCost(factsOf(sales)!)) {
        throw new ConflictError('These sales give no cost on any line. Choose purchase costs to take the cost from.', { reason: 'NO_COST', side: 'PURCHASES' });
    }
    return { sales, purchases };
}

/**
 * Work out the margin of every product in every period of the sales, and keep it. The same
 * request sent again answers with the first run.
 */
export async function makeMarginRun(ctx: RequestContext, input: MakeMarginRunInput): Promise<MarginRunView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const parameters = chosen(input);
    try {
        return await runInTenantContext(ctx, (db) => make(db, ctx, input, parameters), { timeout: CALCULATION_TRANSACTION_MS });
    } catch (err) {
        if (failureCode(err) !== STOPPED) throw err;
        throw new ConflictError('This calculation took too long and was stopped. Choose fewer product groups, or try again later.', { reason: 'CALCULATION_TOO_LONG' });
    }
}

async function make(db: PrismaTx, ctx: RequestContext, input: MakeMarginRunInput, parameters: MarginParameters): Promise<MarginRunView> {
    const audit = await readAudit(db, ctx, input.auditId);
    const before = await madeBefore(db, ctx, input, parameters);
    if (before) return toMarginView(db, ctx, before);
    await nextNumber(db, ctx, audit, 'MARGIN');
    const { sales, purchases } = await dataToAdd(db, ctx, input, parameters);
    const [coverFrom, coverTo] = [isoDay(sales.periodStart), isoDay(sales.periodEnd)!];
    if (coverFrom !== null && periodsBetween(coverFrom, coverTo, parameters.period).length > MARGIN_PERIODS_MAX) {
        throw badRequest(`A margin has up to ${MARGIN_PERIODS_MAX} periods. Choose longer ones.`, { reason: 'TOO_MANY_PERIODS', max: MARGIN_PERIODS_MAX });
    }
    const purchaseRate = purchases && rateInto(sales, purchases, 'PURCHASES');
    const warnings: MarginWarning[] = [];
    if (purchaseRate !== null && (purchaseRate.up !== '1' || purchaseRate.down !== '1')) warnings.push('LEV_AND_EURO_COMPARED');
    if (purchases && parameters.purchases!.vatRate === null && vatIn((await costHeaderOf(db, ctx, purchases.id)) ?? '') === 'INCLUDED') warnings.push('COST_HEADER_SAYS_VAT');

    const rows = sales.rowsTotal + (purchases?.rowsTotal ?? 0);
    await takeCalculationTurn(db, ctx, rows);
    // The same request sent twice: the first one can have ended between the question above and this turn.
    const meanwhile = await madeBefore(db, ctx, input, parameters);
    if (meanwhile) return toMarginView(db, ctx, meanwhile);
    // Under the workspace's turn, so no other run takes this number.
    const number = await nextNumber(db, ctx, audit, 'MARGIN');
    await AuditInventoryRunRepository.prepare(db, rows > LARGE_CALCULATION_ROWS ? LARGE_CALCULATION_TIMEOUT_MS : CALCULATION_TIMEOUT_MS);
    const id = await AuditInventoryRunRepository.add(
        db,
        ctx,
        {
            auditId: audit.id,
            number,
            procedure: 'MARGIN',
            formulaVersion: MARGIN_FORMULA_VERSION,
            stockDatasetId: sales.id,
            stockDatasetHash: sales.contentHash!,
            asAtOn: coverTo,
            currency: sales.currency,
            parameters,
            warnings,
            commandKey: input.commandKey,
            sources: purchases ? [{ datasetId: purchases.id, role: 'PURCHASES', contentHash: purchases.contentHash! }] : [],
        },
        marginSql(ctx, { salesDatasetId: sales.id, coverFrom, coverTo, parameters, purchaseRate, thresholds: parameters.thresholds! }),
        MARGIN_COLUMNS,
    );
    await AuditInventoryRunRepository.planAsUsual(db);

    // Only now is the audit held, for the moments it takes to finish. Everything that could have changed is asked again.
    const held = await AuditRepository.lockStatus(db, ctx, audit.id);
    if (!held) throw notFound('Audit not found');
    if (isAuditReadOnly(held.status)) throw new ConflictError('This audit was completed or cancelled meanwhile, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
    await dataToAdd(db, ctx, input, parameters);
    const stored = await readRun(db, ctx, id, 'MARGIN');
    const figures = marginFiguresOf(stored);
    if (figures.all.items === 0) throw badRequest('The sales have nothing in these product groups.', { reason: 'GROUP_NOT_IN_SALES' });
    // Without a first day the periods begin at the first line, which only the statement knows.
    if (figures.periods.length > MARGIN_PERIODS_MAX) throw badRequest(`A margin has up to ${MARGIN_PERIODS_MAX} periods. Choose longer ones.`, { reason: 'TOO_MANY_PERIODS', max: MARGIN_PERIODS_MAX });
    const view = await toMarginView(db, ctx, stored);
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
            items: figures.all.items,
            listed: figures.listed,
        },
    });
    return view;
}
