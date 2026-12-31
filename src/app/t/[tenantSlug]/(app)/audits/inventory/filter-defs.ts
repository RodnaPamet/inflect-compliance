/** The filters of the inventory register (Infleqt Audit 7a): the product group, and what to look at. Both are the server's. */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { Layers, ScanSearch } from 'lucide-react';

import type { InventoryFacetsView } from '@/app-layer/usecases/audit-inventory';
import { REGISTER_LOOKS, groupChoice, readGroupChoice, type RegisterLook } from '@/lib/audit-inventory/register';

type T = (key: string, values?: Record<string, string | number>) => string;

export const INVENTORY_FILTER_KEYS = ['look', 'group'] as const;
export const isRegisterLook = (value: string | undefined): value is RegisterLook => (REGISTER_LOOKS as readonly (string | undefined)[]).includes(value);

/** Before the counts have come the choices of `look` stand without them, and the groups are being read. `failed`: they will not come. */
export function buildInventoryFilters(t: T, number: (value: number) => string, facets: InventoryFacetsView | undefined, failed = false) {
    const { filters } = createTypedFilterDefs()({
        look: {
            label: t('filters.look'),
            description: t('filters.lookDesc'),
            icon: ScanSearch,
            options: REGISTER_LOOKS.map((look) => ({ value: look, label: t(`look.${look}`), ...(facets ? { right: number(facets.looks[look]) } : {}) })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        group: {
            label: t('filters.group'),
            description: facets?.cut ? t('filters.groupCut', { count: facets.groups.length }) : t('filters.groupDesc'),
            icon: Layers,
            options: facets ? facets.groups.map(({ name, items }) => ({ value: groupChoice(name), label: name ?? t('filters.noGroup'), right: number(items) })) : failed ? [] : null,
            multiple: false,
            resetBehavior: 'clearable',
        },
    });
    // A group chosen in the address keeps its name while the groups are read, and when the list of them is cut.
    return filters.map((filter) => (filter.key === 'group' ? { ...filter, getOptionLabel: (value: string | number) => readGroupChoice(String(value)) ?? t('filters.noGroup') } : filter));
}
