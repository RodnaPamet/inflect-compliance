/** The receivables page's filter definitions, in the person's language (Inflect Business P31). */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useErpT } from '../_shared/use-erp-ui';
import { buildErpReceivableFilters, type ReceivableFilterOptions } from './filter-defs';

export function useReceivableFilters(books: ReceivableFilterOptions['books'], customers: ReceivableFilterOptions['customers'] | undefined) {
    const t = useErpT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildErpReceivableFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), { books, customers: customers ?? [] }), [t, tGroup, books, customers]);
}
