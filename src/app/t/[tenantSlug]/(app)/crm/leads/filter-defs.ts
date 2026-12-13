/**
 * Filters for the CRM lead inbox (Inflect Business P03.2b): one status (or
 * every open lead) and, for a sales manager, which queue. Both are read by the
 * server, so the list is the CRM API's answer, never a client-side cut of it.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CircleDot, Inbox } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const LEAD_STATUS_FILTER_VALUES = ['OPEN', 'NEW', 'QUALIFIED', 'CONVERTED', 'DISQUALIFIED'] as const;
export const LEAD_QUEUE_VALUES = ['mine', 'unassigned', 'all'] as const;

function labels(t: T, prefix: string, keys: readonly string[]): Record<string, string> {
    return Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));
}

function leadFilterDefsInput(t: T, tGroup: TGroup) {
    return {
        status: {
            label: t('crm.leads.filters.status'),
            description: t('crm.leads.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(labels(t, 'crm.leads.statusFilter', LEAD_STATUS_FILTER_VALUES)),
            multiple: false,
            resetBehavior: 'clearable',
        },
        queue: {
            label: t('crm.leads.filters.queue'),
            description: t('crm.leads.filters.queueDesc'),
            group: tGroup('attributes'),
            icon: Inbox,
            options: optionsFromEnum(labels(t, 'crm.leads.queue', LEAD_QUEUE_VALUES)),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const CRM_LEAD_FILTER_KEYS = ['status', 'queue'] as const;

/** The queue filter is a sales manager's: anybody else sees only their own leads. */
export function buildCrmLeadFilters(t: T, tGroup: TGroup, managesTeam: boolean) {
    const filters = createTypedFilterDefs()(leadFilterDefsInput(t, tGroup)).filters;
    return managesTeam ? filters : filters.filter((f) => f.key !== 'queue');
}

/** The list query the filters name, read the same way on the server and in the browser. */
export function leadListQuery(
    raw: { status?: string | null; queue?: string | null },
    managesTeam: boolean,
): { status?: (typeof LEAD_STATUS_FILTER_VALUES)[number]; queue?: (typeof LEAD_QUEUE_VALUES)[number] } {
    const status = (LEAD_STATUS_FILTER_VALUES as readonly string[]).includes(raw.status ?? '')
        ? (raw.status as (typeof LEAD_STATUS_FILTER_VALUES)[number])
        : undefined;
    const queue =
        managesTeam && (LEAD_QUEUE_VALUES as readonly string[]).includes(raw.queue ?? '')
            ? (raw.queue as (typeof LEAD_QUEUE_VALUES)[number])
            : undefined;
    return { ...(status ? { status } : {}), ...(queue ? { queue } : {}) };
}

/** The API path of one page of the list. */
export function leadListPath(query: ReturnType<typeof leadListQuery>, cursor?: string | null): string {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.queue) params.set('queue', query.queue);
    params.set('limit', String(LEAD_PAGE_SIZE));
    if (cursor) params.set('cursor', cursor);
    return `/crm/leads?${params.toString()}`;
}

export const LEAD_PAGE_SIZE = 50;
