'use client';

/** The sales order list's filter with its labels (Inflect Business P25.3d2). */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { buildErpSalesOrderFilters } from './filter-defs';

export function useFilterDefs() {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildErpSalesOrderFilters((k) => tModules(k as Parameters<typeof tModules>[0]), (k) => tGroup(k as Parameters<typeof tGroup>[0])), [tModules, tGroup]);
}
