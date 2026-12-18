/**
 * Fulfilment's one filter (Inflect Business P10.3b): a confirmed order's
 * status, read by the server, so the list is the API's answer.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CircleDot } from 'lucide-react';
import { FULFILMENT_STATUS_VALUES } from '@/lib/crm/delivery-note/screens';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

function fulfilmentFilterDefsInput(t: T, tGroup: TGroup) {
    return {
        status: {
            label: t('crm.fulfilment.filters.status'),
            description: t('crm.fulfilment.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(FULFILMENT_STATUS_VALUES.map((s) => [s, t(`crm.orders.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const CRM_FULFILMENT_FILTER_KEYS = ['status'] as const;

export function buildCrmFulfilmentFilters(t: T, tGroup: TGroup) {
    return createTypedFilterDefs()(fulfilmentFilterDefsInput(t, tGroup)).filters;
}
