/**
 * The sales order list's one filter (Inflect Business P25.3d2): the status,
 * kept in the URL and read by the server.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CircleDot } from 'lucide-react';
import { ERP_SALES_ORDER_STATUSES } from '@/lib/erp/sales-orders';

type T = (key: string) => string;

export const ERP_SALES_ORDER_FILTER_KEYS = ['status'] as const;

export function buildErpSalesOrderFilters(t: T, tGroup: T) {
    return createTypedFilterDefs()({
        status: {
            label: t('erp.salesOrders.filters.status'),
            description: t('erp.salesOrders.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(ERP_SALES_ORDER_STATUSES.map((s) => [s, t(`erp.salesOrders.status.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const).filters;
}
