/**
 * Filters of the stock page (Inflect Business P25.2c): each view offers only
 * the ones its API takes (`INVENTORY_FILTER_KEYS`), so a filtered list and
 * its next page are always the server's answer to the URL.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CircleDot, Layers, Warehouse } from 'lucide-react';
import { INVENTORY_FILTER_KEYS, inventoryFilterValues, type InventoryFilterKey, type InventoryView } from '@/lib/erp/inventory-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export interface WarehouseOption { id: string; warehouseCode: string; warehouseLabel: string }

/** Where the words of a view's closed lists stand. */
const WORDS: Readonly<Record<InventoryView, string>> = {
    stock: '',
    movements: 'erp.inventory.movementKind',
    transfers: 'erp.inventory.transferStatus',
    exceptions: 'erp.inventory.exceptionState',
    corrections: 'erp.inventory.decisionStatus',
    warehouses: 'erp.inventory.warehouseStatus',
    items: 'erp.inventory.itemStatus',
};

function definition(t: T, tGroup: TGroup, view: InventoryView, key: InventoryFilterKey, warehouses: readonly WarehouseOption[]) {
    const common = { group: tGroup('attributes'), multiple: false, resetBehavior: 'clearable' } as const;
    if (key === 'warehouse') {
        return {
            ...common, label: t('erp.inventory.warehouse'), description: t('erp.inventory.warehouseFilterDesc'), icon: Warehouse,
            options: warehouses.map((w) => ({ value: w.id, label: `${w.warehouseCode} · ${w.warehouseLabel}` })),
        };
    }
    const words = Object.fromEntries(inventoryFilterValues(view, key).map((v) => [v, t(`${WORDS[view]}.${v}`)]));
    return {
        ...common, label: t(key === 'kind' ? 'erp.inventory.kind' : 'erp.inventory.status'),
        description: t(key === 'kind' ? 'erp.inventory.kindFilterDesc' : 'erp.inventory.statusFilterDesc'),
        icon: key === 'kind' ? Layers : CircleDot, options: optionsFromEnum(words),
    };
}

export function buildErpInventoryFilters(t: T, tGroup: TGroup, view: InventoryView, warehouses: readonly WarehouseOption[]) {
    const input = Object.fromEntries(INVENTORY_FILTER_KEYS[view].map((key) => [key, definition(t, tGroup, view, key, warehouses)]));
    return createTypedFilterDefs()(input).filters;
}
