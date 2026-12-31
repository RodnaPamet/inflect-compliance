'use client';

/**
 * What a canvas's work items read and write beside the shared refs read
 * (Islestone module A30a; Islestone's `use-canvas-items.ts`, sub-phase 4.2c,
 * same licensor; its owner decisions 392 and 393): a pasted key or item address
 * to an item the person may see, "Create work items", whose new rows every
 * mounted list then reads, and the record an export of the drawing makes (A30c).
 */
import { useMemo } from 'react';

import { useWorkItemCache } from '@/components/pm/work-items/data/work-item-cache';
import { apiGet } from '@/lib/api-client';
import type { CanvasExport } from '@/lib/pm/canvas/export-record';
import type { CanvasCreatedItem, PastedItem } from '@/lib/pm/canvas/work-items';
import { pmSend } from '@/lib/pm/data/api-client';
import type { WorkItemRef } from '@/lib/pm/work-items/refs';
import type { WorkItemByKey } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function useCanvasItems(pageId: string) {
    const apiUrl = useTenantApiUrl();
    const cache = useWorkItemCache();
    return useMemo(
        () => ({
            /** The id of the item a pasted text names, or `null` when the person sees no such item. */
            async resolve(named: PastedItem): Promise<string | null> {
                try {
                    if (named.kind === 'key') return (await apiGet<WorkItemByKey>(apiUrl(`/pm/work-items/by-key/${encodeURIComponent(named.key)}`))).item.id;
                    const { refs } = await apiGet<{ refs: WorkItemRef[] }>(apiUrl(`/pm/work-items/refs?ids=${encodeURIComponent(named.id)}`));
                    return refs.some((r) => r.id === named.id && r.access === 'read') ? named.id : null;
                } catch {
                    return null;
                }
            },
            /** One item a shape, all or nothing. */
            async createFromShapes(body: Record<string, unknown>): Promise<CanvasCreatedItem[]> {
                const { items } = await pmSend<{ items: CanvasCreatedItem[] }>('POST', apiUrl(`/pm/pages/${encodeURIComponent(pageId)}/canvas/work-items`), body);
                cache.revalidateLists();
                return items;
            },
            /** Record that the drawing is about to be made a file of; answers the file's name (A30c). */
            recordExport: ({ format, scope }: CanvasExport) =>
                apiGet<{ filename: string }>(apiUrl(`/pm/pages/${encodeURIComponent(pageId)}/canvas/export?${new URLSearchParams({ format, scope })}`)),
        }),
        [apiUrl, cache, pageId],
    );
}
