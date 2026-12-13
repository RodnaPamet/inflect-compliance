/**
 * Filters for the CRM deal board and list (Inflect Business P04.3). The board
 * and the list share them, and so does the pipeline report that totals each
 * stage: owner, stage, expected close date, outcome, currency and a search of
 * the deal's title and account. Every one is read by the server, so a total
 * is a total of exactly the deals on screen, never a client-side cut.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CalendarClock, CircleDot, Coins, Flag, User } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const DEAL_OUTCOME_VALUES = ['open', 'won', 'lost'] as const;
export type DealOutcomeFilter = (typeof DEAL_OUTCOME_VALUES)[number];
/** Expected close windows, each a range of whole UTC days. */
export const DEAL_CLOSE_VALUES = ['past', 'thisMonth', 'nextMonth', 'thisQuarter'] as const;
export type DealCloseFilter = (typeof DEAL_CLOSE_VALUES)[number];
/** The owner filter's value for deals nobody owns (the API's own spelling). */
export const DEAL_OWNER_NONE = 'none';

export const CRM_DEAL_FILTER_KEYS = ['owner', 'stage', 'close', 'outcome', 'currency'] as const;

/** The most deals one page of the list (and the board) reads: the API's cap. */
export const DEAL_PAGE_SIZE = 100;
/** The API caps a search at this many characters. */
const QUERY_MAX = 200;

function labels(t: T, prefix: string, keys: readonly string[]): Record<string, string> {
    return Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));
}

export interface DealFilterOptions {
    stages: ReadonlyArray<{ id: string; name: string }>;
    owners: ReadonlyArray<{ id: string; name: string }>;
    currencies: readonly string[];
}

function dealFilterDefsInput(t: T, tGroup: TGroup, options: DealFilterOptions) {
    return {
        owner: {
            label: t('crm.deals.filters.owner'),
            description: t('crm.deals.filters.ownerDesc'),
            group: tGroup('attributes'),
            icon: User,
            options: [{ value: DEAL_OWNER_NONE, label: t('crm.deals.filters.ownerNone') }].concat(
                options.owners.map((o) => ({ value: o.id, label: o.name })),
            ),
            multiple: false,
            resetBehavior: 'clearable',
        },
        stage: {
            label: t('crm.deals.filters.stage'),
            description: t('crm.deals.filters.stageDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: options.stages.map((s) => ({ value: s.id, label: s.name })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        close: {
            label: t('crm.deals.filters.close'),
            description: t('crm.deals.filters.closeDesc'),
            group: tGroup('attributes'),
            icon: CalendarClock,
            options: optionsFromEnum(labels(t, 'crm.deals.close', DEAL_CLOSE_VALUES)),
            multiple: false,
            resetBehavior: 'clearable',
        },
        outcome: {
            label: t('crm.deals.filters.outcome'),
            description: t('crm.deals.filters.outcomeDesc'),
            group: tGroup('attributes'),
            icon: Flag,
            options: optionsFromEnum(labels(t, 'crm.deals.outcome', DEAL_OUTCOME_VALUES)),
            multiple: false,
            resetBehavior: 'clearable',
        },
        currency: {
            label: t('crm.deals.filters.currency'),
            description: t('crm.deals.filters.currencyDesc'),
            group: tGroup('attributes'),
            icon: Coins,
            options: options.currencies.map((c) => ({ value: c, label: c })),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildCrmDealFilters(t: T, tGroup: TGroup, options: DealFilterOptions) {
    return createTypedFilterDefs()(dealFilterDefsInput(t, tGroup, options)).filters;
}

/** What the URL names: the filters and the search, each checked, nothing else. */
export interface DealQuery {
    ownerUserId?: string;
    stageId?: string;
    close?: DealCloseFilter;
    outcome?: DealOutcomeFilter;
    currency?: string;
    q?: string;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CURRENCY = /^[A-Z]{3}$/;

/** The query the filters and the search name, read the same way on the server and in the browser. */
export function dealQuery(raw: {
    owner?: string | null;
    stage?: string | null;
    close?: string | null;
    outcome?: string | null;
    currency?: string | null;
    q?: string | null;
}): DealQuery {
    const owner = raw.owner && ID.test(raw.owner) ? raw.owner : undefined;
    const stage = raw.stage && ID.test(raw.stage) ? raw.stage : undefined;
    const close = (DEAL_CLOSE_VALUES as readonly string[]).includes(raw.close ?? '') ? (raw.close as DealCloseFilter) : undefined;
    const outcome = (DEAL_OUTCOME_VALUES as readonly string[]).includes(raw.outcome ?? '')
        ? (raw.outcome as DealOutcomeFilter)
        : undefined;
    const currency = raw.currency && CURRENCY.test(raw.currency.toUpperCase()) ? raw.currency.toUpperCase() : undefined;
    const q = raw.q?.trim().slice(0, QUERY_MAX) || undefined;
    return {
        ...(owner ? { ownerUserId: owner } : {}),
        ...(stage ? { stageId: stage } : {}),
        ...(close ? { close } : {}),
        ...(outcome ? { outcome } : {}),
        ...(currency ? { currency } : {}),
        ...(q ? { q } : {}),
    };
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const utcDate = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

/** The whole UTC days an expected close window covers, from `today`. */
export function closeWindow(close: DealCloseFilter, today: Date): { from?: string; to?: string } {
    const y = today.getUTCFullYear();
    const m = today.getUTCMonth();
    switch (close) {
        case 'past':
            return { to: day(utcDate(y, m, today.getUTCDate() - 1)) };
        case 'thisMonth':
            return { from: day(utcDate(y, m, 1)), to: day(utcDate(y, m + 1, 0)) };
        case 'nextMonth':
            return { from: day(utcDate(y, m + 1, 1)), to: day(utcDate(y, m + 2, 0)) };
        case 'thisQuarter': {
            const start = m - (m % 3);
            return { from: day(utcDate(y, start, 1)), to: day(utcDate(y, start + 3, 0)) };
        }
    }
}

/** The API's own filter names, which the list and the pipeline report both take. */
function apiFilters(pipelineId: string, query: DealQuery, today: Date): URLSearchParams {
    const params = new URLSearchParams();
    params.set('pipelineId', pipelineId);
    if (query.ownerUserId) params.set('ownerUserId', query.ownerUserId);
    if (query.stageId) params.set('stageId', query.stageId);
    if (query.close) {
        const w = closeWindow(query.close, today);
        if (w.from) params.set('expectedCloseFrom', w.from);
        if (w.to) params.set('expectedCloseTo', w.to);
    }
    if (query.outcome) params.set('outcome', query.outcome);
    if (query.currency) params.set('currency', query.currency);
    if (query.q) params.set('q', query.q);
    return params;
}

/** The API path of one page of the deal list: the board reads the same pages. */
export function dealListPath(pipelineId: string, query: DealQuery, today: Date, cursor?: string | null): string {
    const params = apiFilters(pipelineId, query, today);
    params.set('limit', String(DEAL_PAGE_SIZE));
    if (cursor) params.set('cursor', cursor);
    return `/crm/deals?${params.toString()}`;
}

/** The API path of the pipeline report for the same filters. */
export function pipelineReportPath(pipelineId: string, query: DealQuery, today: Date): string {
    return `/crm/reports/pipeline?${apiFilters(pipelineId, query, today).toString()}`;
}

/** The usecase's filters for the same query, for the server page's first read. */
export function dealFiltersOf(pipelineId: string, query: DealQuery, today: Date) {
    const w = query.close ? closeWindow(query.close, today) : {};
    return {
        pipelineId,
        ownerUserId: query.ownerUserId ?? null,
        stageId: query.stageId ?? null,
        expectedCloseFrom: w.from ?? null,
        expectedCloseTo: w.to ?? null,
        outcome: query.outcome ?? null,
        currency: query.currency ?? null,
        q: query.q ?? null,
    };
}
