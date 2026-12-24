'use client';

/**
 * Everything one sales order holds (Inflect Business P25.2c), read page by
 * page to its end: a dispatch is planned over all of it, so a part would
 * make the order hold stock it already has.
 */
import { useCallback, useEffect, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { erpPath } from '@/lib/erp/inventory-ui';
import type { HeldStock } from '@/lib/erp/warehouse-work-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { ErpPage, ReservationRow } from '../_shared/stock-types';

const PAGES_MAX = 20;

export interface HeldRead {
    /** Null until it was read. */
    held: readonly HeldStock[] | null;
    failed: boolean;
    /** Read it again now; null when it could not be read whole. */
    reload: () => Promise<readonly HeldStock[] | null>;
}

export function useHeldStock(orderId: string): HeldRead {
    const apiUrl = useTenantApiUrl();
    const [held, setHeld] = useState<readonly HeldStock[] | null>(null);
    const [failed, setFailed] = useState(false);
    const reload = useCallback(async () => {
        const rows: HeldStock[] = [];
        let cursor: string | null = null;
        try {
            for (let page = 0; page < PAGES_MAX; page += 1) {
                const answer: ErpPage<ReservationRow> = await apiGet(apiUrl(erpPath('/erp/inventory/reservations', { sourceId: orderId, cursor, limit: 100 })));
                rows.push(...answer.items.map((r) => ({
                    id: r.id, lineId: r.sourceLineId, itemId: r.itemId, binId: r.binId, binCode: r.binCode, lotCode: r.lotCode, serialCode: r.serialCode, open: r.open,
                })));
                cursor = answer.nextCursor;
                if (!cursor) break;
            }
        } catch {
            setFailed(true);
            return null;
        }
        if (cursor) {
            setFailed(true);
            return null;
        }
        setHeld(rows);
        setFailed(false);
        return rows;
    }, [apiUrl, orderId]);
    useEffect(() => {
        void Promise.resolve().then(reload);
    }, [reload]);
    return { held, failed, reload };
}
