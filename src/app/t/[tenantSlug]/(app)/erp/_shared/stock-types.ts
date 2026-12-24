/** What the stock API answers, as it reaches the browser (Inflect Business P25.2c). Types only. */
import type { StockActivationView } from '@/app-layer/usecases/erp/stock-activations';
import type { StockCorrectionView } from '@/app-layer/usecases/erp/stock-corrections';
import type { listStockActivations } from '@/app-layer/usecases/erp/stock-activations';
import type { listStockCorrections } from '@/app-layer/usecases/erp/stock-corrections';
import type { listStockExceptions } from '@/app-layer/usecases/erp/stock-exceptions';
import type { getErpStockItem, listErpStockItems, lookupErpBarcode } from '@/app-layer/usecases/erp/stock-items';
import type { StockMovementView } from '@/app-layer/usecases/erp/stock-journal';
import type { ErpStockOverview, ErpStockOverviewRow } from '@/app-layer/usecases/erp/stock-overview';
import type { getErpStockAvailability, listErpStockBalances, listErpStockMovements, listErpStockReservations } from '@/app-layer/usecases/erp/stock-reads';
import type { getErpWarehouseRecovery } from '@/app-layer/usecases/erp/stock-recovery';
import type { StockTransferView } from '@/app-layer/usecases/erp/stock-transfer-records';
import type { listErpStockTransfers } from '@/app-layer/usecases/erp/stock-transfers';
import type { getErpWarehouse, listErpWarehouses } from '@/app-layer/usecases/erp/warehouses';
import type { Wire } from '@/lib/erp/ledger-ui';

type Answer<F extends (...args: never[]) => Promise<unknown>> = Wire<Awaited<ReturnType<F>>>;
type Row<F extends (...args: never[]) => Promise<{ items: unknown[] }>> = Wire<Awaited<ReturnType<F>>['items'][number]>;

export interface ErpPage<T> {
    items: T[];
    nextCursor: string | null;
    /** Lines the reader may not see, where the list says so. */
    withheld?: number;
}

export type OverviewWire = Wire<ErpStockOverview>;
export type OverviewRow = Wire<ErpStockOverviewRow>;
export type AvailabilityWire = Answer<typeof getErpStockAvailability>;
export type BalanceRow = Row<typeof listErpStockBalances>;
export type ReservationRow = Row<typeof listErpStockReservations>;
export type MovementRow = Row<typeof listErpStockMovements>;
export type MovementDetail = Wire<StockMovementView> & { reversedByMovementId: string | null };
export type TransferRow = Row<typeof listErpStockTransfers>;
export type TransferDetail = Wire<StockTransferView>;
export type ExceptionRow = Row<typeof listStockExceptions>;
export type CorrectionRow = Row<typeof listStockCorrections>;
export type CorrectionDetail = Wire<StockCorrectionView>;
export type ActivationRow = Row<typeof listStockActivations>;
export type ActivationDetail = Wire<StockActivationView>;
export type WarehouseRow = Row<typeof listErpWarehouses>;
export type WarehouseDetail = Answer<typeof getErpWarehouse>;
export type BinRow = WarehouseDetail['bins'][number];
export type RecoveryWire = Answer<typeof getErpWarehouseRecovery>;
export type ItemRow = Row<typeof listErpStockItems>;
export type ItemDetail = Answer<typeof getErpStockItem>;
export type BarcodeAnswer = Answer<typeof lookupErpBarcode>;

/** A warehouse as a filter or a picker names it, and who keeps its stock. */
export interface WarehouseChoice {
    id: string;
    warehouseCode: string;
    warehouseLabel: string;
    status: string;
    writer: 'ERP' | 'EXTERNAL' | null;
}
