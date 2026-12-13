/**
 * Filters for the CRM customer list (Inflect Business P03.2b): one status and
 * a name search, both read by the server, so the list is the CRM API's answer.
 * The search is CRM's own name search (any case, accents folded, Cyrillic as
 * its own letters).
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CircleDot } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ACCOUNT_STATUS_VALUES = ['PROSPECT', 'CUSTOMER', 'INACTIVE'] as const;
export type AccountStatusFilter = (typeof ACCOUNT_STATUS_VALUES)[number];

function labels(t: T, prefix: string, keys: readonly string[]): Record<string, string> {
    return Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));
}

function accountFilterDefsInput(t: T, tGroup: TGroup) {
    return {
        status: {
            label: t('crm.accounts.filters.status'),
            description: t('crm.accounts.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(labels(t, 'crm.accounts.status', ACCOUNT_STATUS_VALUES)),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const CRM_ACCOUNT_FILTER_KEYS = ['status'] as const;

export function buildCrmAccountFilters(t: T, tGroup: TGroup) {
    return createTypedFilterDefs()(accountFilterDefsInput(t, tGroup)).filters;
}

export const ACCOUNT_PAGE_SIZE = 50;
/** The API caps a list query at this many characters. */
const QUERY_MAX = 200;

/** The list query the filters and the search name, read the same way on the server and in the browser. */
export function accountListQuery(raw: { status?: string | null; q?: string | null }): { status?: AccountStatusFilter; q?: string } {
    const status = (ACCOUNT_STATUS_VALUES as readonly string[]).includes(raw.status ?? '')
        ? (raw.status as AccountStatusFilter)
        : undefined;
    const q = raw.q?.trim().slice(0, QUERY_MAX) || undefined;
    return { ...(status ? { status } : {}), ...(q ? { q } : {}) };
}

/** The API path of one page of the list. */
export function accountListPath(query: ReturnType<typeof accountListQuery>, cursor?: string | null): string {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.q) params.set('q', query.q);
    params.set('limit', String(ACCOUNT_PAGE_SIZE));
    if (cursor) params.set('cursor', cursor);
    return `/crm/accounts?${params.toString()}`;
}
