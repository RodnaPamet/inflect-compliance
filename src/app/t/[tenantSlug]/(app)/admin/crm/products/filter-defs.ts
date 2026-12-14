/**
 * The product catalogue's one filter (Inflect Business P06.3d): whether
 * retired products are listed too, read by the server, so the list is the
 * API's answer.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { Archive } from 'lucide-react';
import { PRODUCT_RETIRED_OPTION } from './product-settings-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

function productFilterDefsInput(t: T, tGroup: TGroup) {
    return {
        retired: {
            label: t('crm.settings.products.filters.retired'),
            description: t('crm.settings.products.filters.retiredDesc'),
            group: tGroup('attributes'),
            icon: Archive,
            options: optionsFromEnum({ [PRODUCT_RETIRED_OPTION]: t('crm.settings.products.filters.retiredInclude') }),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const CRM_PRODUCT_FILTER_KEYS = ['retired'] as const;

export function buildCrmProductFilters(t: T, tGroup: TGroup) {
    return createTypedFilterDefs()(productFilterDefsInput(t, tGroup)).filters;
}
