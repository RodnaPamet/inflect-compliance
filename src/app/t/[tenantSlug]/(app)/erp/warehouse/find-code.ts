/**
 * What a scanned code names (Inflect Business P25.2c): the item whose
 * barcode it is, in the unit that barcode stands for, else the item with
 * exactly that code. Read from the API; nothing is guessed from a part of it.
 */
import { ApiClientError, apiGet } from '@/lib/api-client';
import { erpPath, type StockFormItem } from '@/lib/erp/inventory-ui';
import type { BarcodeAnswer, ErpPage, ItemRow } from '../_shared/stock-types';

export type FoundCode =
    | { ok: true; item: StockFormItem; unitId: string; unitCode: string; barcode: string | null }
    /** Nothing carries it, its unit is no longer in use, or it could not be read now. */
    | { ok: false; why: 'unknown' | 'unit' | 'failed' };

export async function findCode(apiUrl: (path: string) => string, code: string): Promise<FoundCode> {
    try {
        const hit = await apiGet<BarcodeAnswer>(apiUrl(`/erp/inventory/barcodes/${encodeURIComponent(code)}`));
        return { ok: true, item: hit.item, unitId: hit.unit.id, unitCode: hit.unit.unitCode, barcode: hit.barcode };
    } catch (err) {
        const status = err instanceof ApiClientError ? err.status : 0;
        if (status === 409) return { ok: false, why: 'unit' };
        if (status !== 404) return { ok: false, why: 'failed' };
    }
    try {
        const page = await apiGet<ErpPage<ItemRow>>(apiUrl(erpPath('/erp/inventory/items', { status: 'ACTIVE', q: code, limit: 50 })));
        const item = page.items.find((i) => i.sku.toUpperCase() === code.toUpperCase());
        return item
            ? { ok: true, item, unitId: item.unit.id, unitCode: item.unit.unitCode, barcode: null }
            : { ok: false, why: 'unknown' };
    } catch {
        return { ok: false, why: 'failed' };
    }
}
