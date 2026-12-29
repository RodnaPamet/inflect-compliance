/**
 * The filters of the purchasing lists (Inflect Business P25.3d1): a status, a
 * supplier and a warehouse. The server applies each, so a list is the API's
 * answer and never narrowed in the browser.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { Building2, CircleDot, Warehouse } from 'lucide-react';
import { BILL_MATCH_STATE_VALUES, PURCHASE_ORDER_STATUS_VALUES, PURCHASING_USE_VALUES } from '@/lib/erp/purchasing-ui';
import { ERP_REORDER_PROPOSAL_STATUSES } from '@/lib/erp/reorder';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

/** The suppliers and warehouses a list can be narrowed to, as the desk read them. */
export interface PurchasingFilterDesk {
    suppliers: ReadonlyArray<{ id: string; legalName: string }>;
    warehouses: ReadonlyArray<{ id: string; warehouseLabel: string }>;
}

function choice<Icon>(label: string, description: string, group: string, icon: Icon, labels: Record<string, string>) {
    return { label, description, group, icon, options: optionsFromEnum(labels), multiple: false as const, resetBehavior: 'clearable' as const };
}

function supplierFilter(t: T, tGroup: TGroup, desk: PurchasingFilterDesk) {
    return choice(t('field.supplier'), t('filters.supplier'), tGroup('attributes'), Building2, Object.fromEntries(desk.suppliers.map((s) => [s.id, s.legalName])));
}

function warehouseFilter(t: T, tGroup: TGroup, desk: PurchasingFilterDesk) {
    return choice(t('field.warehouse'), t('filters.warehouse'), tGroup('attributes'), Warehouse, Object.fromEntries(desk.warehouses.map((w) => [w.id, w.warehouseLabel])));
}

function codeFilter(t: T, tGroup: TGroup, description: string, values: readonly string[], prefix: string) {
    return choice(t('field.status'), description, tGroup('attributes'), CircleDot, Object.fromEntries(values.map((v) => [v, t(`${prefix}.${v}`)])));
}

export const PURCHASE_ORDER_FILTER_KEYS = ['status', 'supplier', 'warehouse'] as const;
export function buildPurchaseOrderFilters(t: T, tGroup: TGroup, desk: PurchasingFilterDesk) {
    return createTypedFilterDefs()({
        status: codeFilter(t, tGroup, t('filters.orderStatus'), PURCHASE_ORDER_STATUS_VALUES, 'orderStatus'),
        supplier: supplierFilter(t, tGroup, desk),
        warehouse: warehouseFilter(t, tGroup, desk),
    }).filters;
}

export const REORDER_PROPOSAL_FILTER_KEYS = ['status', 'supplier', 'warehouse'] as const;
export function buildReorderProposalFilters(t: T, tGroup: TGroup, desk: PurchasingFilterDesk) {
    return createTypedFilterDefs()({
        status: codeFilter(t, tGroup, t('filters.proposalStatus'), ERP_REORDER_PROPOSAL_STATUSES, 'proposalStatus'),
        supplier: supplierFilter(t, tGroup, desk),
        warehouse: warehouseFilter(t, tGroup, desk),
    }).filters;
}

export const REORDER_RULE_FILTER_KEYS = ['use', 'supplier', 'warehouse'] as const;
export function buildReorderRuleFilters(t: T, tGroup: TGroup, desk: PurchasingFilterDesk) {
    return createTypedFilterDefs()({
        use: codeFilter(t, tGroup, t('filters.use'), PURCHASING_USE_VALUES, 'use'),
        supplier: supplierFilter(t, tGroup, desk),
        warehouse: warehouseFilter(t, tGroup, desk),
    }).filters;
}

export const SUPPLIER_TERM_FILTER_KEYS = ['use', 'supplier'] as const;
export function buildSupplierTermFilters(t: T, tGroup: TGroup, desk: PurchasingFilterDesk) {
    return createTypedFilterDefs()({
        use: codeFilter(t, tGroup, t('filters.use'), PURCHASING_USE_VALUES, 'use'),
        supplier: supplierFilter(t, tGroup, desk),
    }).filters;
}

export const BILL_MATCH_FILTER_KEYS = ['state'] as const;
export function buildBillMatchFilters(t: T, tGroup: TGroup) {
    return createTypedFilterDefs()({
        state: codeFilter(t, tGroup, t('filters.matchState'), BILL_MATCH_STATE_VALUES, 'matchState'),
    }).filters;
}
