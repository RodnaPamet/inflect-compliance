/**
 * The sales order list's one filter (Inflect Business P10.1b): its status,
 * read by the server, so the list is the API's answer.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CircleDot } from 'lucide-react';
import { ORDER_STATUS_VALUES } from './order-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

function orderFilterDefsInput(t: T, tGroup: TGroup) {
    return {
        status: {
            label: t('crm.orders.filters.status'),
            description: t('crm.orders.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(ORDER_STATUS_VALUES.map((s) => [s, t(`crm.orders.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const CRM_ORDER_FILTER_KEYS = ['status'] as const;

export function buildCrmOrderFilters(t: T, tGroup: TGroup) {
    return createTypedFilterDefs()(orderFilterDefsInput(t, tGroup)).filters;
}
