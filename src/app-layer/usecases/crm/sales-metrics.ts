/**
 * CRM's sales report (Inflect Business P11.1): the six figures of the metric
 * dictionary (`src/lib/crm/sales-metrics.ts`), each computed from the records
 * the caller may see, its drill-down, and an export of that drill-down.
 *
 * ONE WHERE CLAUSE PER FIGURE. Every figure is read through one builder below,
 * and its records route and its export read the SAME builder with the same
 * scope, so a headline never counts a record the person cannot open, and the
 * sum of a drill-down is the headline:
 *  - open value and stage age: `dealListWhere` with `outcome: open`, the very
 *    clause the board and the deal list use;
 *  - closed win rate: `dealListWhere` with the period as `closedFrom` /
 *    `closedTo` (a deal's latest close; the database holds `closedAt` set
 *    exactly while the deal is won or lost);
 *  - overdue tasks: `crmTaskModuleQuery` with `view: overdue`, the query CRM's
 *    overdue task list asks, counted by the task engine;
 *  - accepted value: accepted revisions whose ACCEPT decision was recorded in
 *    the period, on deals the caller sees;
 *  - outstanding invoices: issued invoices (an effective reference, linked or
 *    in review) for finance, or on deals the caller sees for anybody else,
 *    each judged by the invoice standing's own rules (`invoiceDimensions`).
 *    What is unpaid and settled is finance's alone: for anybody else the
 *    amounts are taken away as the invoice is judged (`withoutAmounts`), so
 *    the figure, its records and its export carry the payment state only.
 *
 * Nothing here writes a record (the default pipeline apart, made on first use
 * exactly as the board makes it), and nothing is stored: every figure is
 * rebuilt from its source rows on each read, so there is no derived total to
 * go stale or to rebuild.
 */
import type { CrmStageKind, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { canonicalTimeZone } from '@/lib/tasks/deadline';
import { formatMinorAsDecimal, normaliseCurrency } from '@/lib/crm/money';
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import {
    invoiceDimensions,
    withoutAmounts,
    type CrmInvoiceAmounts,
    type CrmInvoiceBalanceSource,
    type CrmInvoiceFactKind,
    type CrmInvoicePaymentState,
    type InvoiceBalanceObservationFacts,
    type InvoiceStatusFactFacts,
} from '@/lib/crm/invoice-status';
import {
    basisPointsOf,
    CRM_IDLE_DEAL_DAYS,
    CRM_SALES_METRIC_DICTIONARY,
    CRM_SALES_METRIC_DICTIONARY_VERSION,
    compareCurrencies,
    daysOf,
    invoiceStandingOf,
    isCrmSalesMetricId,
    medianOf,
    MoneyByCurrency,
    outstandingStateOf,
    resolveMetricPeriod,
    type CrmAcceptedValueMetric,
    type CrmClosedWinRateMetric,
    type CrmInvoiceMetricStanding,
    type CrmMetricPeriod,
    type CrmMetricPeriodRefusal,
    type CrmOpenValueMetric,
    type CrmOutstandingInvoicesMetric,
    type CrmOverdueTasksMetric,
    type CrmSalesMetricId,
    type CrmSalesMetrics,
    type CrmStageAgeMetric,
    type CrmStageAgeRow,
    type CrmWinRateByCurrency,
} from '@/lib/crm/sales-metrics';
import { countModuleTasksInTx, listModuleTasksInTx } from '@/app-layer/usecases/task-module';
import { ownReminderTimeZone } from '@/app-layer/usecases/task-reminders';
import { assertCrm, isCrmFinanceReviewer, isRecordId, visibleDealWhere } from './policy';
import { dealListWhere, dealSelect, pipelineOf, toDealView, type CrmDealFilters, type CrmDealView } from './deals';
import { crmTaskModuleQuery, listCrmTasks, type CrmTaskListItem } from './tasks';
import { quoteReference } from './quote-views';
import { pageSize } from './records';

/** Open deals a stage-age reading takes at most; more is TOO_MANY_RECORDS, never a median of some of them. */
export const CRM_STAGE_AGE_READ_MAX = 50_000;
/** Issued invoices an outstanding reading takes at most. */
export const CRM_OUTSTANDING_READ_MAX = 2_000;
/** Balance readings and status facts it takes at most, each. */
export const CRM_OUTSTANDING_ROWS_MAX = 50_000;
/** Records one export holds at most; more is refused, never cut short. */
export const CRM_METRIC_EXPORT_MAX = 10_000;

export interface CrmSalesMetricsQuery {
    /** `YYYY-MM-DD`, both included; absent: the last `days` days ending today. */
    from?: string | null;
    to?: string | null;
    /** The period's length when a day is absent (1 to 366; default 90), so a "last 30 days" stays relative. */
    days?: number | null;
    /** The zone the days are read in; absent: the caller's own (Europe/Sofia unless they chose another). */
    timeZone?: string | null;
    /** Absent: the default pipeline for the deal figures, every pipeline for accepted value and invoices. */
    pipelineId?: string | null;
    /** A member's id, `me`, or `none` for records nobody owns; absent: everybody's. */
    ownerUserId?: string | null;
    /** ISO 4217: only records in that currency. */
    currency?: string | null;
}

/** What every figure of one report is read with. */
interface MetricScope {
    now: Date;
    period: CrmMetricPeriod;
    pipelineId: string;
    pipelineNamed: boolean;
    /** A member's id, `none`, or null for everybody. */
    owner: string | null;
    currency: string | null;
    /** The caller reviews finance: every issued invoice, and what is unpaid and settled on them. */
    finance: boolean;
}

/** Each refusal a literal sentence, so the error dictionary can translate it. */
function periodRefusal(refusal: CrmMetricPeriodRefusal): Error {
    const details = { reason: `CRM_METRIC_PERIOD_${refusal}`, field: 'from' };
    switch (refusal) {
        case 'DAY_INVALID':
            return badRequest('That is not a calendar day.', details);
        case 'DAYS_INVALID':
            return badRequest('A report period is from 1 to 366 days long.', { ...details, field: 'days' });
        case 'ORDER':
            return badRequest('A report period starts on or before the day it ends.', details);
        case 'TOO_LONG':
            return badRequest('A report period is at most 366 days.', details);
    }
}

async function scopeOf(db: PrismaTx, ctx: RequestContext, q: CrmSalesMetricsQuery): Promise<MetricScope> {
    const now = new Date();
    const asked = q.timeZone ? canonicalTimeZone(q.timeZone) : null;
    if (q.timeZone && !asked) throw badRequest('That is not a time zone.', { reason: 'CRM_METRIC_TIME_ZONE', field: 'timeZone' });
    let owner: string | null = q.ownerUserId || null;
    if (owner === 'me') {
        if (!ctx.userId) throw badRequest('A key has no records of its own.', { reason: 'CRM_METRIC_OWNER', field: 'ownerUserId' });
        owner = ctx.userId;
    }
    if (owner !== null && owner !== 'none' && (owner === 'unassigned' || !isRecordId(owner))) {
        throw badRequest('That is not a member.', { reason: 'CRM_METRIC_OWNER', field: 'ownerUserId' });
    }
    let currency: string | null = null;
    if (q.currency) {
        currency = normaliseCurrency(q.currency);
        if (!currency) throw badRequest('That is not a currency code.', { reason: 'CRM_METRIC_CURRENCY', field: 'currency' });
    }
    const zone = asked ?? (await ownReminderTimeZone(db, ctx));
    const resolved = resolveMetricPeriod({ from: q.from, to: q.to, days: q.days }, zone, now);
    if ('refusal' in resolved) {
        throw periodRefusal(resolved.refusal);
    }
    return {
        now,
        period: resolved.period,
        pipelineId: await pipelineOf(db, ctx, q.pipelineId),
        pipelineNamed: !!q.pipelineId,
        owner,
        currency,
        finance: isCrmFinanceReviewer(ctx),
    };
}

// ─── The where clauses: one per figure, shared by the figure, its records and its export ───

function dealFilters(s: MetricScope): CrmDealFilters {
    return { ownerUserId: s.owner, currency: s.currency };
}

function openDealsWhere(ctx: RequestContext, s: MetricScope): Prisma.CrmDealWhereInput {
    return dealListWhere(ctx, s.pipelineId, { ...dealFilters(s), outcome: 'open' });
}

function closedDealsWhere(ctx: RequestContext, s: MetricScope): Prisma.CrmDealWhereInput {
    return dealListWhere(ctx, s.pipelineId, { ...dealFilters(s), closedFrom: s.period.start, closedTo: s.period.end });
}

function overdueTaskQuery(ctx: RequestContext, s: MetricScope) {
    const assignee = s.owner === 'none' ? 'unassigned' : (s.owner ?? undefined);
    return crmTaskModuleQuery(ctx, { assignee, view: 'overdue' }, s.now, s.period.timeZone);
}

/** A deal an acceptance or an invoice belongs to, as the scope narrows it; `visible` adds the caller's visibility. */
function scopedDealWhere(ctx: RequestContext, s: MetricScope, visible: boolean): Prisma.CrmDealWhereInput[] {
    const and: Prisma.CrmDealWhereInput[] = visible ? [visibleDealWhere(ctx)] : [];
    if (s.pipelineNamed) and.push({ pipelineId: s.pipelineId });
    if (s.owner === 'none') and.push({ ownerUserId: null });
    else if (s.owner) and.push({ ownerUserId: s.owner });
    return and;
}

function acceptedRevisionsWhere(ctx: RequestContext, s: MetricScope): Prisma.CrmQuoteRevisionWhereInput {
    return {
        tenantId: ctx.tenantId,
        status: 'ACCEPTED',
        ...(s.currency ? { currency: s.currency } : {}),
        decisions: { some: { action: 'ACCEPT', createdAt: { gte: s.period.start, lte: s.period.end } } },
        quote: { deal: { AND: scopedDealWhere(ctx, s, true) } },
    };
}

function issuedInvoicesWhere(ctx: RequestContext, s: MetricScope): Prisma.CrmInvoiceIntentWhereInput {
    const deal = scopedDealWhere(ctx, s, !s.finance);
    return {
        tenantId: ctx.tenantId,
        status: { in: ['LINKED', 'IN_REVIEW'] },
        links: { some: { state: 'EFFECTIVE' } },
        ...(s.currency ? { currency: s.currency } : {}),
        ...(deal.length > 0 ? { revision: { quote: { deal: { AND: deal } } } } : {}),
    };
}

// ─── The figures ───

async function readStages(db: PrismaTx, ctx: RequestContext, pipelineId: string) {
    return db.crmStage.findMany({
        where: { tenantId: ctx.tenantId, pipelineId },
        take: 200,
        select: { id: true, name: true, kind: true, position: true, retiredAt: true },
    });
}

async function openValueOf(db: PrismaTx, ctx: RequestContext, s: MetricScope): Promise<CrmOpenValueMetric> {
    const where = openDealsWhere(ctx, s);
    const [groups, latest] = await Promise.all([
        db.crmDeal.groupBy({ by: ['currency'], where, _count: { _all: true }, _sum: { amountMinor: true } }),
        db.crmDeal.aggregate({ where, _max: { updatedAt: true } }),
    ]);
    const money = new MoneyByCurrency();
    for (const g of groups) money.add(g.currency, g._sum.amountMinor ?? 0, g._count._all);
    const totals = money.totals();
    return {
        state: 'AVAILABLE',
        count: totals.reduce((n, t) => n + t.count, 0),
        totals,
        freshness: { computedAt: s.now, sourceLatestAt: latest._max.updatedAt ?? null },
    };
}

async function winRateOf(
    db: PrismaTx,
    ctx: RequestContext,
    s: MetricScope,
    kindOf: Map<string, CrmStageKind>,
): Promise<CrmClosedWinRateMetric> {
    const where = closedDealsWhere(ctx, s);
    const changedInPeriod = {
        tenantId: ctx.tenantId,
        createdAt: { gte: s.period.start, lte: s.period.end },
        deal: dealListWhere(ctx, s.pipelineId, dealFilters(s)),
    } satisfies Prisma.CrmStageChangeWhereInput;
    const [groups, latest, reopened, corrections] = await Promise.all([
        db.crmDeal.groupBy({ by: ['stageId', 'currency'], where, _count: { _all: true }, _sum: { amountMinor: true } }),
        db.crmDeal.aggregate({ where, _max: { updatedAt: true } }),
        db.crmStageChange.count({
            where: { ...changedInPeriod, fromStage: { kind: { in: ['WON', 'LOST'] } }, toStage: { kind: 'OPEN' } },
        }),
        db.crmStageChange.count({ where: { ...changedInPeriod, correctsChangeId: { not: null } } }),
    ]);
    const won = new MoneyByCurrency();
    const lost = new MoneyByCurrency();
    // A deal in a stage this pipeline's list does not name (a transfer since) is still a closed deal of the clause.
    for (const g of groups) {
        const kind = kindOf.get(g.stageId);
        const into = kind === 'WON' ? won : kind === 'LOST' ? lost : null;
        into?.add(g.currency, g._sum.amountMinor ?? 0, g._count._all);
    }
    const wonTotals = won.totals();
    const lostTotals = lost.totals();
    const wonCount = wonTotals.reduce((n, t) => n + t.count, 0);
    const lostCount = lostTotals.reduce((n, t) => n + t.count, 0);
    const currencies = [...new Set([...wonTotals, ...lostTotals].map((t) => t.currency))].sort(compareCurrencies);
    const byCurrency: CrmWinRateByCurrency[] = currencies.map((currency) => {
            const w = wonTotals.find((t) => t.currency === currency);
            const l = lostTotals.find((t) => t.currency === currency);
            const wonN = w?.count ?? 0;
            const lostN = l?.count ?? 0;
            return {
                currency,
                won: wonN,
                lost: lostN,
                rateBp: basisPointsOf(wonN, wonN + lostN)!,
                wonSumMinor: w?.sumMinor ?? '0',
                wonSum: w?.sum ?? formatMinorAsDecimal(0, currency),
            };
        });
    const closed = wonCount + lostCount;
    return {
        state: closed > 0 ? 'AVAILABLE' : 'NOT_ASSESSED',
        closed,
        won: wonCount,
        lost: lostCount,
        rateBp: basisPointsOf(wonCount, closed),
        wonTotals,
        lostTotals,
        byCurrency,
        reopened,
        corrections,
        freshness: { computedAt: s.now, sourceLatestAt: latest._max.updatedAt ?? null },
    };
}

async function stageAgeOf(
    db: PrismaTx,
    ctx: RequestContext,
    s: MetricScope,
    stages: Awaited<ReturnType<typeof readStages>>,
): Promise<CrmStageAgeMetric> {
    const where = openDealsWhere(ctx, s);
    const rows = await db.crmDeal.findMany({
        where,
        select: { stageId: true, stageEnteredAt: true, updatedAt: true },
        take: CRM_STAGE_AGE_READ_MAX + 1,
    });
    const freshness = {
        computedAt: s.now,
        sourceLatestAt: rows.reduce<Date | null>((m, r) => (m === null || r.updatedAt > m ? r.updatedAt : m), null),
    };
    if (rows.length > CRM_STAGE_AGE_READ_MAX) {
        return { state: 'UNAVAILABLE', reason: 'TOO_MANY_RECORDS', count: rows.length, medianDays: null, idle: 0, stages: [], freshness };
    }
    const idleMs = CRM_IDLE_DEAL_DAYS * 24 * 60 * 60 * 1000;
    const ages = new Map<string, number[]>();
    for (const r of rows) {
        const list = ages.get(r.stageId) ?? [];
        list.push(Math.max(0, s.now.getTime() - r.stageEnteredAt.getTime()));
        ages.set(r.stageId, list);
    }
    const all = rows.map((r) => Math.max(0, s.now.getTime() - r.stageEnteredAt.getTime()));
    const median = medianOf(all);
    const shown: CrmStageAgeRow[] = stages
        .filter((st) => st.kind === 'OPEN' && (st.retiredAt === null || ages.has(st.id)))
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id.localeCompare(b.id))
        .map((st) => {
            const list = ages.get(st.id) ?? [];
            const m = medianOf(list);
            return {
                stageId: st.id,
                name: st.name,
                count: list.length,
                medianDays: m === null ? null : daysOf(m),
                oldestDays: list.length === 0 ? null : daysOf(Math.max(...list)),
                idle: list.filter((ms) => ms >= idleMs).length,
            };
        });
    return {
        state: rows.length > 0 ? 'AVAILABLE' : 'NOT_ASSESSED',
        count: rows.length,
        medianDays: median === null ? null : daysOf(median),
        idle: all.filter((ms) => ms >= idleMs).length,
        stages: shown,
        freshness,
    };
}

async function overdueTasksOf(db: PrismaTx, ctx: RequestContext, s: MetricScope): Promise<CrmOverdueTasksMetric> {
    const overdueQuery = overdueTaskQuery(ctx, s);
    const { overdueAt: _overdueAt, ...openQuery } = overdueQuery;
    void _overdueAt;
    const [overdue, open] = await Promise.all([
        countModuleTasksInTx(db, ctx, 'CRM', overdueQuery),
        countModuleTasksInTx(db, ctx, 'CRM', openQuery),
    ]);
    return {
        state: 'AVAILABLE',
        overdue: overdue.count,
        open: open.count,
        shareBp: basisPointsOf(overdue.count, open.count),
        freshness: { computedAt: s.now, sourceLatestAt: open.latestUpdatedAt },
    };
}

async function acceptedValueOf(db: PrismaTx, ctx: RequestContext, s: MetricScope): Promise<CrmAcceptedValueMetric> {
    const where = acceptedRevisionsWhere(ctx, s);
    const [groups, latest, late] = await Promise.all([
        db.crmQuoteRevision.groupBy({ by: ['currency'], where, _count: { _all: true }, _sum: { grossMinor: true } }),
        db.crmQuoteRevision.aggregate({ where, _max: { statusChangedAt: true } }),
        db.crmQuoteRevision.count({
            where: {
                AND: [
                    where,
                    {
                        decisions: {
                            some: {
                                action: 'ACCEPT',
                                createdAt: { gte: s.period.start, lte: s.period.end },
                                customerAcceptedAt: { lt: s.period.start },
                            },
                        },
                    },
                ],
            },
        }),
    ]);
    const money = new MoneyByCurrency();
    for (const g of groups) money.add(g.currency, g._sum.grossMinor ?? 0, g._count._all);
    const totals = money.totals();
    return {
        state: 'AVAILABLE',
        count: totals.reduce((n, t) => n + t.count, 0),
        totals,
        late,
        freshness: { computedAt: s.now, sourceLatestAt: latest._max.statusChangedAt ?? null },
    };
}

const intentFigureSelect = {
    id: true,
    status: true,
    currency: true,
    grossMinor: true,
    quoteNumber: true,
    revisionNumber: true,
    dealId: true,
    offeredAt: true,
    updatedAt: true,
} as const satisfies Prisma.CrmInvoiceIntentSelect;
type IntentFigureRow = Prisma.CrmInvoiceIntentGetPayload<{ select: typeof intentFigureSelect }>;

interface JudgedInvoice {
    row: IntentFigureRow;
    standing: CrmInvoiceMetricStanding;
    payment: CrmInvoicePaymentState;
    /** Null for anybody but finance, whatever the reading says. */
    unpaidMinor: number | null;
    settledMinor: number | null;
    readingCurrency: string | null;
    readingAsOf: Date | null;
}

/**
 * Judge issued invoices by their effective reference's readings and facts,
 * read in a fixed number of statements; null when there were more readings or
 * facts than a report reads. The amounts are left out here for anybody but
 * finance, so nothing built on the result can carry one.
 */
async function judgeInvoices(db: PrismaTx, ctx: RequestContext, rows: IntentFigureRow[], s: MetricScope): Promise<JudgedInvoice[] | null> {
    if (rows.length === 0) return [];
    const links = await db.crmInvoiceLink.findMany({
        where: { tenantId: ctx.tenantId, intentId: { in: rows.map((r) => r.id) }, state: 'EFFECTIVE' },
        select: { id: true, intentId: true },
        take: rows.length,
    });
    const linkOf = new Map(links.map((l) => [l.intentId, l.id]));
    const linkIds = links.map((l) => l.id);
    const [observations, facts] = await Promise.all([
        db.crmInvoiceBalanceObservation.findMany({
            where: { tenantId: ctx.tenantId, linkId: { in: linkIds } },
            select: {
                id: true,
                linkId: true,
                observationSource: true,
                currency: true,
                amountMinor: true,
                unpaidMinor: true,
                sourceTimestamp: true,
                observedAt: true,
                correctsObservationId: true,
            },
            take: CRM_OUTSTANDING_ROWS_MAX + 1,
        }),
        db.crmInvoiceStatusFact.findMany({
            where: { tenantId: ctx.tenantId, linkId: { in: linkIds } },
            select: { id: true, linkId: true, factKind: true, factCode: true, occurredAt: true, recordedAt: true, retractsFactId: true },
            take: CRM_OUTSTANDING_ROWS_MAX + 1,
        }),
    ]);
    if (observations.length > CRM_OUTSTANDING_ROWS_MAX || facts.length > CRM_OUTSTANDING_ROWS_MAX) return null;
    const obsFacts: InvoiceBalanceObservationFacts[] = observations.map((o) => ({
        ...o,
        observationSource: o.observationSource as CrmInvoiceBalanceSource,
    }));
    const statusFacts: InvoiceStatusFactFacts[] = facts.map((f) => ({ ...f, factKind: f.factKind as CrmInvoiceFactKind }));
    return rows.map((row) => {
        const linkId = linkOf.get(row.id) ?? null;
        const read = invoiceDimensions({ intentStatus: row.status, effectiveLinkId: linkId, observations: obsFacts, facts: statusFacts, now: s.now });
        const dim = s.finance ? read : withoutAmounts(read);
        const standing = invoiceStandingOf(dim);
        return {
            row,
            standing,
            payment: dim.payment.state,
            unpaidMinor: dim.payment.unpaidMinor,
            settledMinor: dim.payment.settledMinor,
            readingCurrency: dim.payment.currency,
            readingAsOf: dim.payment.asOf,
        };
    });
}

const amountsOf = (s: MetricScope): CrmInvoiceAmounts => (s.finance ? 'SHOWN' : 'FINANCE_ONLY');

async function outstandingOf(db: PrismaTx, ctx: RequestContext, s: MetricScope): Promise<CrmOutstandingInvoicesMetric> {
    const rows = await db.crmInvoiceIntent.findMany({
        where: issuedInvoicesWhere(ctx, s),
        select: intentFigureSelect,
        orderBy: [{ offeredAt: 'desc' }, { id: 'desc' }],
        take: CRM_OUTSTANDING_READ_MAX + 1,
    });
    const amounts = amountsOf(s);
    const totalsOf = (money: MoneyByCurrency) => (s.finance ? money.totals() : null);
    const currencies = [...new Set(rows.map((r) => r.currency))].sort(compareCurrencies);
    const empty = {
        amounts,
        currencies,
        outstanding: totalsOf(new MoneyByCurrency()),
        settled: totalsOf(new MoneyByCurrency()),
        unpaid: 0,
        partlyPaid: 0,
        paid: 0,
        voided: 0,
        notObserved: { count: 0, gross: totalsOf(new MoneyByCurrency()) },
        stale: { count: 0, oldestAsOf: null },
    };
    const judged = rows.length > CRM_OUTSTANDING_READ_MAX ? null : await judgeInvoices(db, ctx, rows, s);
    if (judged === null) {
        return {
            state: 'UNAVAILABLE',
            reason: 'TOO_MANY_RECORDS',
            issued: rows.length,
            ...empty,
            freshness: { computedAt: s.now, sourceLatestAt: null },
        };
    }
    const outstanding = new MoneyByCurrency();
    const settled = new MoneyByCurrency();
    const notObservedGross = new MoneyByCurrency();
    let unpaid = 0;
    let partlyPaid = 0;
    let paid = 0;
    let voided = 0;
    let notObserved = 0;
    let stale = 0;
    let oldestStale: Date | null = null;
    let latestReading: Date | null = null;
    for (const j of judged) {
        if (j.readingAsOf && (latestReading === null || j.readingAsOf > latestReading)) latestReading = j.readingAsOf;
        if (j.standing === 'VOID') voided += 1;
        else if (j.standing === 'NOT_OBSERVED') {
            notObserved += 1;
            notObservedGross.add(j.row.currency, j.row.grossMinor);
        } else if (j.standing === 'STALE') {
            stale += 1;
            if (j.readingAsOf && (oldestStale === null || j.readingAsOf < oldestStale)) oldestStale = j.readingAsOf;
        } else {
            // An invoice counts in a figure only for money that figure
            // holds: settled names the invoices that received something,
            // outstanding the ones that still owe something.
            const currency = j.readingCurrency ?? j.row.currency;
            if ((j.settledMinor ?? 0) > 0) settled.add(currency, j.settledMinor ?? 0);
            if (j.payment === 'PAID') paid += 1;
            else if (j.payment === 'PARTIAL') partlyPaid += 1;
            else unpaid += 1;
            if ((j.unpaidMinor ?? 0) > 0) outstanding.add(currency, j.unpaidMinor ?? 0);
        }
    }
    return {
        ...outstandingStateOf(notObserved, stale),
        issued: judged.length,
        amounts,
        currencies,
        outstanding: totalsOf(outstanding),
        settled: totalsOf(settled),
        unpaid,
        partlyPaid,
        paid,
        voided,
        notObserved: { count: notObserved, gross: totalsOf(notObservedGross) },
        stale: { count: stale, oldestAsOf: oldestStale },
        freshness: { computedAt: s.now, sourceLatestAt: latestReading },
    };
}

/**
 * Every figure of the dictionary for one period, pipeline, owner and
 * currency, as the caller may see the records behind it.
 */
export async function getCrmSalesMetrics(ctx: RequestContext, query: CrmSalesMetricsQuery = {}): Promise<CrmSalesMetrics> {
    await assertCrm(ctx, 'view', 'CrmSalesMetric');
    return runInTenantContext(ctx, async (db) => {
        const s = await scopeOf(db, ctx, query);
        const stages = await readStages(db, ctx, s.pipelineId);
        const kindOf = new Map(stages.map((st) => [st.id, st.kind]));
        const [openValue, winRate, stageAge, overdue, accepted, outstanding] = await Promise.all([
            openValueOf(db, ctx, s),
            winRateOf(db, ctx, s, kindOf),
            stageAgeOf(db, ctx, s, stages),
            overdueTasksOf(db, ctx, s),
            acceptedValueOf(db, ctx, s),
            outstandingOf(db, ctx, s),
        ]);
        return {
            dictionaryVersion: CRM_SALES_METRIC_DICTIONARY_VERSION,
            period: s.period,
            filters: { pipelineId: s.pipelineId, pipelineNamed: s.pipelineNamed, ownerUserId: s.owner, currency: s.currency },
            computedAt: s.now,
            metrics: {
                open_value: openValue,
                closed_win_rate: winRate,
                stage_age: stageAge,
                overdue_tasks: overdue,
                accepted_value: accepted,
                outstanding_invoices: outstanding,
            },
        };
    });
}

// ─── The drill-downs ───

export interface CrmMetricDealRecord extends CrmDealView {
    /** How long it has been in its stage, in days. */
    stageAgeDays: number;
}

export interface CrmMetricAcceptanceRecord {
    revisionId: string;
    quoteId: string;
    quoteNumber: number;
    /** The quote as it is printed (Q-0001). */
    quoteReference: string;
    revisionNumber: number;
    currency: string;
    grossMinor: number;
    gross: string;
    /** When CRM recorded the acceptance: the time the figure counts it at. */
    recordedAt: Date;
    /** When the customer accepted, as recorded. */
    customerAcceptedAt: Date | null;
    /** The customer accepted before the period began; it is counted when it was recorded. */
    late: boolean;
    dealId: string;
    dealTitle: string;
    accountName: string;
}

export interface CrmMetricInvoiceRecord {
    intentId: string;
    quoteNumber: number;
    /** The quote as it is printed (Q-0001). */
    quoteReference: string;
    revisionNumber: number;
    currency: string;
    grossMinor: number;
    gross: string;
    standing: CrmInvoiceMetricStanding;
    /** What its latest reading says of it, a stale one (`standing: STALE`) included. */
    payment: CrmInvoicePaymentState;
    /** Null while nothing was read, and always for anybody but finance (the page's `amounts`). */
    unpaidMinor: number | null;
    settledMinor: number | null;
    /** The time the deciding reading states. */
    readingAsOf: Date | null;
    /** The deal, when the caller may open it (finance sees invoices on deals it may not). */
    dealId: string | null;
}

export type CrmSalesMetricRecordPage =
    | { metricId: CrmSalesMetricId; kind: 'DEALS'; items: CrmMetricDealRecord[]; nextCursor: string | null }
    | { metricId: CrmSalesMetricId; kind: 'TASKS'; items: CrmTaskListItem[]; nextCursor: string | null }
    | { metricId: CrmSalesMetricId; kind: 'ACCEPTANCES'; items: CrmMetricAcceptanceRecord[]; nextCursor: string | null }
    | { metricId: CrmSalesMetricId; kind: 'INVOICES'; amounts: CrmInvoiceAmounts; items: CrmMetricInvoiceRecord[]; nextCursor: string | null };

function metricOf(metricId: string): CrmSalesMetricId {
    if (!isCrmSalesMetricId(metricId)) throw notFound('Metric not found.', { reason: 'CRM_METRIC_NOT_FOUND' });
    return metricId;
}

function dealOrder(metricId: CrmSalesMetricId): Prisma.CrmDealOrderByWithRelationInput[] {
    if (metricId === 'stage_age') return [{ stageEnteredAt: 'asc' }, { id: 'asc' }];
    if (metricId === 'closed_win_rate') return [{ closedAt: 'desc' }, { id: 'desc' }];
    return [{ createdAt: 'desc' }, { id: 'desc' }];
}

function dealsWhereOf(ctx: RequestContext, metricId: CrmSalesMetricId, s: MetricScope): Prisma.CrmDealWhereInput {
    return metricId === 'closed_win_rate' ? closedDealsWhere(ctx, s) : openDealsWhere(ctx, s);
}

async function readDealRecords(
    db: PrismaTx,
    ctx: RequestContext,
    metricId: CrmSalesMetricId,
    s: MetricScope,
    page: { take: number; cursor?: string | null },
): Promise<CrmMetricDealRecord[]> {
    const rows = await db.crmDeal.findMany({
        where: dealsWhereOf(ctx, metricId, s),
        orderBy: dealOrder(metricId),
        take: page.take,
        ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
        select: dealSelect,
    });
    return rows.map((r) => ({
        ...toDealView(ctx, r),
        stageAgeDays: daysOf(Math.max(0, s.now.getTime() - r.stageEnteredAt.getTime())),
    }));
}

const acceptanceSelect = {
    id: true,
    quoteId: true,
    revisionNumber: true,
    currency: true,
    grossMinor: true,
    decisions: {
        where: { action: 'ACCEPT' },
        select: { createdAt: true, customerAcceptedAt: true },
        take: 1,
    },
    quote: { select: { quoteNumber: true, dealId: true, deal: { select: { title: true, account: { select: { name: true } } } } } },
} as const satisfies Prisma.CrmQuoteRevisionSelect;

async function readAcceptanceRecords(
    db: PrismaTx,
    ctx: RequestContext,
    s: MetricScope,
    page: { take: number; cursor?: string | null },
): Promise<CrmMetricAcceptanceRecord[]> {
    const rows = await db.crmQuoteRevision.findMany({
        where: acceptedRevisionsWhere(ctx, s),
        orderBy: [{ statusChangedAt: 'desc' }, { id: 'desc' }],
        take: page.take,
        ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
        select: acceptanceSelect,
    });
    return rows.map((r) => {
        const decision = r.decisions[0];
        const customerAcceptedAt = decision?.customerAcceptedAt ?? null;
        return {
            revisionId: r.id,
            quoteId: r.quoteId,
            quoteNumber: r.quote.quoteNumber,
            quoteReference: quoteReference(r.quote.quoteNumber),
            revisionNumber: r.revisionNumber,
            currency: r.currency,
            grossMinor: r.grossMinor,
            gross: formatMinorAsDecimal(r.grossMinor, r.currency),
            recordedAt: decision?.createdAt ?? s.now,
            customerAcceptedAt,
            late: customerAcceptedAt !== null && customerAcceptedAt < s.period.start,
            dealId: r.quote.dealId,
            dealTitle: r.quote.deal.title,
            accountName: r.quote.deal.account.name,
        };
    });
}

async function readInvoiceRecords(
    db: PrismaTx,
    ctx: RequestContext,
    s: MetricScope,
    page: { take: number; cursor?: string | null },
): Promise<CrmMetricInvoiceRecord[] | null> {
    const rows = await db.crmInvoiceIntent.findMany({
        where: issuedInvoicesWhere(ctx, s),
        select: intentFigureSelect,
        orderBy: [{ offeredAt: 'desc' }, { id: 'desc' }],
        take: page.take,
        ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
    });
    const judged = await judgeInvoices(db, ctx, rows, s);
    if (judged === null) return null;
    const dealIds = [...new Set(rows.map((r) => r.dealId))];
    const seen = dealIds.length === 0
        ? []
        : await db.crmDeal.findMany({
              where: { tenantId: ctx.tenantId, id: { in: dealIds }, AND: [visibleDealWhere(ctx)] },
              select: { id: true },
              take: dealIds.length,
          });
    const visible = new Set(seen.map((d) => d.id));
    return judged.map((j) => ({
        intentId: j.row.id,
        quoteNumber: j.row.quoteNumber,
        quoteReference: quoteReference(j.row.quoteNumber),
        revisionNumber: j.row.revisionNumber,
        currency: j.row.currency,
        grossMinor: j.row.grossMinor,
        gross: formatMinorAsDecimal(j.row.grossMinor, j.row.currency),
        standing: j.standing,
        payment: j.payment,
        unpaidMinor: j.unpaidMinor,
        settledMinor: j.settledMinor,
        readingAsOf: j.readingAsOf,
        dealId: visible.has(j.row.dealId) ? j.row.dealId : null,
    }));
}

function cursorOf(cursor: string | null | undefined): string | null {
    if (!cursor) return null;
    if (!isRecordId(cursor)) throw badRequest('That is not a page cursor.', { reason: 'CRM_CURSOR_INVALID', field: 'cursor' });
    return cursor;
}

/**
 * The records behind one figure, a page at a time, from the figure's own
 * where clause: the overdue tasks are CRM's overdue task list itself.
 */
export async function listCrmSalesMetricRecords(
    ctx: RequestContext,
    metricIdText: string,
    query: CrmSalesMetricsQuery & { limit?: number; cursor?: string | null } = {},
): Promise<CrmSalesMetricRecordPage> {
    const metricId = metricOf(metricIdText);
    await assertCrm(ctx, 'view', 'CrmSalesMetric', metricId);
    const take = pageSize(query.limit);
    const cursor = cursorOf(query.cursor);
    const records = CRM_SALES_METRIC_DICTIONARY[metricId].records;
    if (records === 'TASKS') {
        const scope = await runInTenantContext(ctx, (db) => scopeOf(db, ctx, query));
        const assignee = scope.owner === 'none' ? 'unassigned' : (scope.owner ?? undefined);
        const page = await listCrmTasks(ctx, { view: 'overdue', assignee, limit: take, cursor, timeZone: scope.period.timeZone });
        return { metricId, kind: 'TASKS', items: page.items, nextCursor: page.nextCursor };
    }
    return runInTenantContext(ctx, async (db): Promise<CrmSalesMetricRecordPage> => {
        const s = await scopeOf(db, ctx, query);
        if (records === 'DEALS') {
            const items = await readDealRecords(db, ctx, metricId, s, { take: take + 1, cursor });
            const shown = items.slice(0, take);
            return { metricId, kind: 'DEALS', items: shown, nextCursor: items.length > take ? shown[shown.length - 1].id : null };
        }
        if (records === 'ACCEPTANCES') {
            const items = await readAcceptanceRecords(db, ctx, s, { take: take + 1, cursor });
            const shown = items.slice(0, take);
            return {
                metricId,
                kind: 'ACCEPTANCES',
                items: shown,
                nextCursor: items.length > take ? shown[shown.length - 1].revisionId : null,
            };
        }
        const items = await readInvoiceRecords(db, ctx, s, { take: take + 1, cursor });
        if (items === null) {
            throw new ConflictError('These invoices carry more readings than a report reads. Narrow the filters.', {
                reason: 'CRM_METRIC_TOO_MANY_RECORDS',
            });
        }
        const shown = items.slice(0, take);
        return { metricId, kind: 'INVOICES', amounts: amountsOf(s), items: shown, nextCursor: items.length > take ? shown[shown.length - 1].intentId : null };
    });
}

function iso(d: Date | null | undefined): string {
    return d ? d.toISOString() : '';
}

function tooLarge(): ConflictError {
    return new ConflictError(`That export holds more than ${CRM_METRIC_EXPORT_MAX.toLocaleString('en')} records. Narrow the filters and export again.`, {
        reason: 'CRM_METRIC_EXPORT_TOO_LARGE',
        max: CRM_METRIC_EXPORT_MAX,
    });
}

async function exportTable(db: PrismaTx, ctx: RequestContext, metricId: CrmSalesMetricId, s: MetricScope): Promise<string[][]> {
    const take = CRM_METRIC_EXPORT_MAX + 1;
    const records = CRM_SALES_METRIC_DICTIONARY[metricId].records;
    if (records === 'DEALS') {
        const rows = await readDealRecords(db, ctx, metricId, s, { take });
        if (rows.length > CRM_METRIC_EXPORT_MAX) throw tooLarge();
        return [
            ['deal_id', 'title', 'account', 'stage', 'stage_kind', 'owner_user_id', 'currency', 'amount', 'stage_entered_at', 'stage_age_days', 'closed_at', 'updated_at'],
            ...rows.map((r) => [
                r.id,
                r.title,
                r.accountName,
                r.stageName,
                r.stageKind,
                r.ownerUserId ?? '',
                r.currency,
                r.amount,
                iso(r.stageEnteredAt),
                String(r.stageAgeDays),
                iso(r.closedAt),
                iso(r.updatedAt),
            ]),
        ];
    }
    if (records === 'TASKS') {
        const rows = await listModuleTasksInTx(db, ctx, 'CRM', overdueTaskQuery(ctx, s), { take });
        if (rows.length > CRM_METRIC_EXPORT_MAX) throw tooLarge();
        return [
            ['task_id', 'title', 'status', 'due_at', 'assignee_user_id', 'overdue_days', 'updated_at'],
            ...rows.map((r) => [
                r.id,
                r.title,
                r.status,
                iso(r.dueAt),
                r.assigneeUserId ?? '',
                r.dueAt ? String(daysOf(Math.max(0, s.now.getTime() - r.dueAt.getTime()))) : '',
                iso(r.updatedAt),
            ]),
        ];
    }
    if (records === 'ACCEPTANCES') {
        const rows = await readAcceptanceRecords(db, ctx, s, { take });
        if (rows.length > CRM_METRIC_EXPORT_MAX) throw tooLarge();
        return [
            ['quote', 'revision_number', 'deal', 'account', 'currency', 'gross', 'recorded_at', 'customer_accepted_at', 'late'],
            ...rows.map((r) => [
                r.quoteReference,
                String(r.revisionNumber),
                r.dealTitle,
                r.accountName,
                r.currency,
                r.gross,
                iso(r.recordedAt),
                iso(r.customerAcceptedAt),
                r.late ? 'yes' : 'no',
            ]),
        ];
    }
    const rows = await readInvoiceRecords(db, ctx, s, { take });
    if (rows === null || rows.length > CRM_METRIC_EXPORT_MAX) throw tooLarge();
    if (!s.finance) {
        return [
            ['quote', 'revision_number', 'currency', 'gross', 'standing', 'payment', 'reading_as_of'],
            ...rows.map((r) => [r.quoteReference, String(r.revisionNumber), r.currency, r.gross, r.standing, r.payment, iso(r.readingAsOf)]),
        ];
    }
    return [
        ['quote', 'revision_number', 'currency', 'gross', 'standing', 'unpaid', 'settled', 'reading_as_of'],
        ...rows.map((r) => [
            r.quoteReference,
            String(r.revisionNumber),
            r.currency,
            r.gross,
            r.standing,
            r.unpaidMinor === null ? '' : formatMinorAsDecimal(r.unpaidMinor, r.currency),
            r.settledMinor === null ? '' : formatMinorAsDecimal(r.settledMinor, r.currency),
            iso(r.readingAsOf),
        ]),
    ];
}

/**
 * One figure's records as CSV, with the same permission and the same where
 * clause as its drill-down. At most `CRM_METRIC_EXPORT_MAX` records: a larger
 * export is refused (409 `CRM_METRIC_EXPORT_TOO_LARGE`), never cut short.
 * Cells are neutralised against spreadsheet formulas.
 */
export async function exportCrmSalesMetricRecords(
    ctx: RequestContext,
    metricIdText: string,
    query: CrmSalesMetricsQuery,
    options: { locale: string },
): Promise<{ filename: string; csv: string; rows: number }> {
    const metricId = metricOf(metricIdText);
    await assertCrm(ctx, 'view', 'CrmSalesMetric', metricId);
    return runInTenantContext(ctx, async (db) => {
        const s = await scopeOf(db, ctx, query);
        const table = await exportTable(db, ctx, metricId, s);
        const rows = table.length - 1;
        await logEvent(db, ctx, {
            action: 'CRM_METRIC_RECORDS_EXPORTED',
            entityType: 'CrmSalesMetric',
            entityId: metricId,
            details: 'Sales metric records exported',
            detailsJson: { category: 'custom', event: 'crm_metric_records_exported', metric: metricId, rows },
        });
        const usesPeriod = CRM_SALES_METRIC_DICTIONARY[metricId].filters.includes('period');
        return {
            filename: usesPeriod ? `sales-${metricId}-${s.period.from}-${s.period.to}.csv` : `sales-${metricId}.csv`,
            csv: csvForLocale(toCsv(table), options.locale),
            rows,
        };
    });
}
