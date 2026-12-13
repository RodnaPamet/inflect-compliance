/**
 * Filters for the CRM accounts preview (Inflect Business P01.3): status and
 * segment, applied client-side to the synthetic rows and kept in the URL, so
 * the module switcher's remembered location brings them back.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { Building2, CircleDot } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

const STATUS_KEYS = ['PROSPECT', 'ACTIVE', 'DORMANT'] as const;
const SEGMENT_KEYS = ['SME', 'ENTERPRISE', 'PUBLIC'] as const;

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
            options: optionsFromEnum(labels(t, 'crm.accounts.status', STATUS_KEYS)),
            multiple: true,
            resetBehavior: 'clearable',
        },
        segment: {
            label: t('crm.accounts.filters.segment'),
            description: t('crm.accounts.filters.segmentDesc'),
            group: tGroup('attributes'),
            icon: Building2,
            options: optionsFromEnum(labels(t, 'crm.accounts.segment', SEGMENT_KEYS)),
            multiple: true,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const CRM_ACCOUNT_FILTER_KEYS = ['status', 'segment'] as const;

export function buildCrmAccountFilters(t: T, tGroup: TGroup) {
    return createTypedFilterDefs()(accountFilterDefsInput(t, tGroup)).filters;
}
