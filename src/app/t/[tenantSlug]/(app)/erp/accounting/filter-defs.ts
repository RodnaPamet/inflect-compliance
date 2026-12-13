/**
 * Filters for the ERP accounting preview (Inflect Business P01.3): the class
 * of each ledger account, applied client-side and kept in the URL.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { Layers } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

const CLASS_KEYS = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'] as const;

function accountingFilterDefsInput(t: T, tGroup: TGroup) {
    return {
        accountClass: {
            label: t('erp.accounting.filters.class'),
            description: t('erp.accounting.filters.classDesc'),
            group: tGroup('attributes'),
            icon: Layers,
            options: optionsFromEnum(Object.fromEntries(CLASS_KEYS.map((k) => [k, t(`erp.accounting.class.${k}`)]))),
            multiple: true,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const ERP_ACCOUNTING_FILTER_KEYS = ['accountClass'] as const;

export function buildErpAccountingFilters(t: T, tGroup: TGroup) {
    return createTypedFilterDefs()(accountingFilterDefsInput(t, tGroup)).filters;
}
