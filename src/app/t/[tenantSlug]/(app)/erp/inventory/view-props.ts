/** What every view of the stock page is given (Inflect Business P25.2c). */
import type { ReactNode } from 'react';
import type { ErpStockAccess } from '@/app-layer/usecases/erp/inventory-screens';
import type { FilterType } from '@/components/ui/filter';
import type { ErpPage, WarehouseChoice } from '../_shared/stock-types';

export interface InventoryViewProps {
    access: ErpStockAccess;
    warehouses: WarehouseChoice[];
    defs: FilterType[];
    /** The bar of sections, over the list. */
    sections: ReactNode;
    /** The first page the server read, and the path it answers. */
    initial: { path: string; page: ErpPage<never> & Record<string, unknown> };
    /** The record that is open, by id. */
    open: string | null;
    onOpen: (id: string | null) => void;
}
