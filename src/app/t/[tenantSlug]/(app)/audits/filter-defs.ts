/**
 * Internal Audit list — filter configuration.
 *
 * Filtering is applied CLIENT-SIDE in `AuditsClient`: the audits API returns
 * the whole bounded per-tenant list (`LIST_BACKFILL_CAP`), and a tenant's
 * audits number in the tens, not the thousands. `q` is the separate search
 * slot owned by `useFilterContext` (matches the title).
 *
 * The keys are URL parameters. `cycleId` is deliberately the name the cycle
 * page's "View in the hub" link has always used (`/audits?cycleId=<id>`), so
 * that link lands on the list already filtered to the cycle, with the filter
 * shown as a removable pill rather than as a banner of its own.
 *
 * The framework and cycle options are the tenant's own, so they are patched
 * in by the page (`buildAuditFilterDefs(…, { frameworks, cycles })`); the
 * static key list below needs none of them.
 */
import { CircleDot, Layers, RefreshCw } from 'lucide-react';
import type { FilterDefInput } from '@/components/ui/filter/filter-definitions';
import type { FilterOption } from '@/components/ui/filter/types';
import {
    createTypedFilterDefs,
    optionsFromEnum,
} from '@/components/ui/filter/filter-definitions';

/** Surface-namespace resolver (`useTranslations('audits')`). */
type T = (key: string, values?: Record<string, unknown>) => string;
/** Shared filter-group resolver (`useTranslations('common.filterGroups')`). */
type TGroup = (key: string) => string;

/** Every stored `AuditStatus`, in lifecycle order. */
export const AUDIT_STATUSES = ['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;
export type AuditStatusValue = (typeof AUDIT_STATUSES)[number];

/** The status labels, from the namespace's own status words. */
export function buildAuditStatusLabels(t: T): Record<AuditStatusValue, string> {
    return {
        PLANNED: t('planned'),
        IN_PROGRESS: t('inProgress'),
        COMPLETED: t('completed'),
        CANCELLED: t('cancelled'),
    };
}

export interface AuditFilterOptions {
    frameworks?: FilterOption[];
    cycles?: FilterOption[];
}

function auditFilterDefsInput(t: T, tGroup: TGroup, options: AuditFilterOptions) {
    return {
        status: {
            label: t('list.filters.status'),
            labelPlural: t('list.filters.statusPlural'),
            description: t('list.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(buildAuditStatusLabels(t)),
            multiple: true,
            resetBehavior: 'clearable',
        },
        frameworkKey: {
            label: t('list.filters.framework'),
            labelPlural: t('list.filters.frameworkPlural'),
            description: t('list.filters.frameworkDesc'),
            group: tGroup('attributes'),
            icon: Layers,
            options: options.frameworks ?? [],
            multiple: true,
            resetBehavior: 'clearable',
        },
        cycleId: {
            label: t('list.filters.cycle'),
            labelPlural: t('list.filters.cyclePlural'),
            description: t('list.filters.cycleDesc'),
            group: tGroup('attributes'),
            icon: RefreshCw,
            options: options.cycles ?? [],
            multiple: true,
            resetBehavior: 'clearable',
        },
    } satisfies Record<string, FilterDefInput>;
}

/**
 * The localized audit filter defs. `t` = `useTranslations('audits')`,
 * `tGroup` = `useTranslations('common.filterGroups')`. Memoize per render.
 */
export function buildAuditFilterDefs(t: T, tGroup: TGroup, options: AuditFilterOptions = {}) {
    return createTypedFilterDefs()(auditFilterDefsInput(t, tGroup, options));
}

const IDENTITY: T = (k) => k;
const IDENTITY_GROUP: TGroup = (k) => k;
export const AUDIT_FILTER_KEYS = buildAuditFilterDefs(IDENTITY, IDENTITY_GROUP).filterKeys;

/** The audit-list row fields the filters read. */
export interface AuditFilterableRow {
    title: string;
    status: string;
    frameworkKey?: string | null;
    auditCycleId?: string | null;
}

/**
 * The value a row offers to a facet that names "none of them": an audit with
 * no framework, or attached to no cycle. Picking it lists those audits.
 */
export const NONE_VALUE = '__none__';

/** Filter key → the row field it reads. */
const FACET_FIELD = {
    status: 'status',
    frameworkKey: 'frameworkKey',
    cycleId: 'auditCycleId',
} as const satisfies Record<(typeof AUDIT_FILTER_KEYS)[number], keyof AuditFilterableRow>;

/**
 * Does the row pass every facet and the search? Pure, so the page and its
 * tests read one rule. `skip` leaves a facet out — the KPI cards count the
 * rows the OTHER filters admit, so a card's number never depends on which
 * status the user is looking at.
 */
export function auditMatches(
    row: AuditFilterableRow,
    state: Record<string, string[] | undefined>,
    search: string,
    skip?: keyof typeof FACET_FIELD,
): boolean {
    const q = search.trim().toLowerCase();
    if (q && !row.title.toLowerCase().includes(q)) return false;
    for (const facet of Object.keys(FACET_FIELD) as Array<keyof typeof FACET_FIELD>) {
        if (facet === skip) continue;
        const wanted = state[facet] ?? [];
        if (wanted.length === 0) continue;
        const value = row[FACET_FIELD[facet]] ?? NONE_VALUE;
        if (!wanted.includes(value)) return false;
    }
    return true;
}
