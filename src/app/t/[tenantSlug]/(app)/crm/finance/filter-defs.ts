/**
 * The finance queue's one filter (Inflect Business P06.3d): its status,
 * queued or held, read by the server, so the list is the API's answer.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CircleDot } from 'lucide-react';
import { INTENT_STATUS_VALUES } from './finance-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

function financeFilterDefsInput(t: T, tGroup: TGroup) {
    return {
        status: {
            label: t('crm.finance.filters.status'),
            description: t('crm.finance.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(INTENT_STATUS_VALUES.map((s) => [s, t(`crm.finance.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const CRM_FINANCE_FILTER_KEYS = ['status'] as const;

export function buildCrmFinanceFilters(t: T, tGroup: TGroup) {
    return createTypedFilterDefs()(financeFilterDefsInput(t, tGroup)).filters;
}
