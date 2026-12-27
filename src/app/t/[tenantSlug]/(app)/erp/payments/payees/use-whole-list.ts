'use client';

import { useEffect, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** Pages read to fill a picker. */
const PAGES_MAX = 20;

/**
 * Every page of a list, for a picker in a payment dialog (Inflect Business
 * P21): undefined items until it is read, and `failed` when it could not be.
 * `path` has no cursor of its own; null reads nothing.
 */
export function useWholeList<T>(path: string | null): { items: T[] | undefined; failed: boolean } {
    const apiUrl = useTenantApiUrl();
    const [read, setRead] = useState<{ path: string; items: T[]; failed: boolean } | null>(null);
    useEffect(() => {
        if (!path) return;
        let live = true;
        void (async () => {
            const found: T[] = [];
            let cursor: string | null = null;
            for (let page = 0; page < PAGES_MAX; page++) {
                const answer: { items: T[]; nextCursor: string | null } = await apiGet(apiUrl(`${path}${cursor ? `&cursor=${cursor}` : ''}`));
                found.push(...answer.items);
                cursor = answer.nextCursor;
                if (!cursor) break;
            }
            if (live) setRead({ path, items: found, failed: false });
        })().catch(() => {
            if (live) setRead({ path, items: [], failed: true });
        });
        return () => {
            live = false;
        };
    }, [path, apiUrl]);
    const current = read && read.path === path ? read : null;
    return { items: current?.items, failed: current?.failed ?? false };
}
