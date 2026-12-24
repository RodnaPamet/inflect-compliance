'use client';

/**
 * What a supplier offers each item for, read once per supplier so an order's
 * lines can start from it (Inflect Business P25.3d1). The read is bounded: a
 * supplier with more terms than that leaves the rest to be typed, and the
 * server prices the line from its own terms whatever was read here.
 */
import { useEffect, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { TermDefaults } from '@/lib/erp/purchasing-ui';
import type { ErpPage } from './use-erp-list';

const PAGES_MAX = 5;

export interface SupplierTerms {
    byItem: ReadonlyMap<string, TermDefaults>;
    /** The terms could not all be read: a price may have to be typed. */
    failed: boolean;
}

const NONE: SupplierTerms = { byItem: new Map(), failed: false };

export function useSupplierTerms(supplierId: string | null): SupplierTerms {
    const apiUrl = useTenantApiUrl();
    const [read, setRead] = useState<{ supplierId: string; terms: SupplierTerms } | null>(null);

    useEffect(() => {
        if (!supplierId) return;
        let current = true;
        const byItem = new Map<string, TermDefaults>();
        const load = async () => {
            let cursor: string | null = null;
            let failed = false;
            try {
                for (let page = 0; page < PAGES_MAX; page += 1) {
                    const q = new URLSearchParams({ supplierId, active: 'true', limit: '100' });
                    if (cursor) q.set('cursor', cursor);
                    const answer: ErpPage<TermDefaults & { itemId: string }> = await apiGet(apiUrl(`/erp/purchasing/supplier-terms?${q.toString()}`));
                    for (const term of answer.items) byItem.set(term.itemId, term);
                    cursor = answer.nextCursor;
                    if (!cursor) break;
                }
            } catch {
                failed = true;
            }
            if (current) setRead({ supplierId, terms: { byItem, failed: failed || cursor !== null } });
        };
        void load();
        return () => {
            current = false;
        };
    }, [supplierId, apiUrl]);

    return read && read.supplierId === supplierId ? read.terms : NONE;
}
