'use client';

/**
 * What a page's text names, read as the reader may see it now (Islestone
 * module A26c; Islestone's `use-page-references.ts` and
 * `use-work-item-refs.ts`, sub-phase 4.1c, same licensor; its owner decisions
 * 353 and 354): the current work items and page titles of its chips, and the
 * people the page has recorded as mentioned. Read beside the editor, which is
 * loaded on demand. An item's chips are read again when one of the items
 * changes, in this tab or by a change notice (A28b).
 */
import { useEffect, useMemo, useRef } from 'react';
import useSWR from 'swr';

import { useLiveResync } from '@/components/pm/live/live-updates';
import { useLiveWorkItems } from '@/components/pm/work-items/data/use-live-work-items';
import { registerWorkItemRefs } from '@/components/pm/work-items/data/work-item-cache';
import { ApiClientError, apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { PAGE_REFS_MAX, type PageMentionsData, type PageRefData } from '@/lib/pm/pages/types';
import { WORK_ITEM_REFS_MAX, type WorkItemRef } from '@/lib/pm/work-items/refs';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { PAGE_PATHS } from '../use-pages';

/** The ids, sorted and once each, in reads of at most `max`. */
export function refChunks(ids: readonly string[], max: number): string[][] {
    const sorted = [...new Set(ids)].sort();
    return Array.from({ length: Math.ceil(sorted.length / max) }, (_, i) => sorted.slice(i * max, (i + 1) * max));
}

interface Ref {
    id: string;
    access: 'read' | 'none';
}

/**
 * Each id's answer, in as many reads as the ids need. An id not answered yet is
 * missing from the map; a reader who may not make the read at all has access to
 * none of them.
 */
function useRefs<T extends Ref>(
    ids: readonly string[],
    max: number,
    pathOf: (chunk: readonly string[]) => string,
): { refs: Map<string, T | { id: string; access: 'none' }>; reread: () => void } {
    const apiUrl = useTenantApiUrl();
    const paths = refChunks(ids, max).map((chunk) => apiUrl(pathOf(chunk)));
    const { data, error, mutate } = useSWR<T[], unknown>(paths.length > 0 ? paths : null, async (urls: string[]) => (await Promise.all(urls.map((url) => apiGet<{ refs: T[] }>(url)))).flatMap((r) => r.refs), {
        keepPreviousData: true,
    });
    const refused = error instanceof ApiClientError && error.status === 403;
    const refs = useMemo(
        () => new Map<string, T | { id: string; access: 'none' }>(refused ? ids.map((id) => [id, { id, access: 'none' }]) : (data ?? []).map((r) => [r.id, r])),
        [data, ids, refused],
    );
    return { refs, reread: () => void mutate() };
}

const query = (ids: readonly string[]) => `ids=${ids.map(encodeURIComponent).join(',')}`;

export function useWorkItemRefs(ids: readonly string[]) {
    const { refs, reread } = useRefs<WorkItemRef>(ids, WORK_ITEM_REFS_MAX, (chunk) => `/pm/work-items/refs?${query(chunk)}`);
    const rereadRef = useRef(reread);
    useEffect(() => {
        rereadRef.current = reread;
    });
    useEffect(() => {
        if (ids.length === 0) return undefined;
        const held = new Set(ids);
        return registerWorkItemRefs({ holds: (id) => held.has(id), revalidate: () => rereadRef.current() });
    }, [ids]);
    useLiveWorkItems(ids.length > 0);
    // The provider's own catch-up reads keys that are one path; this read's is several.
    useLiveResync(() => {
        if (ids.length > 0) reread();
    });
    return refs;
}

export const usePageRefs = (ids: readonly string[]) => useRefs<PageRefData>(ids, PAGE_REFS_MAX, (chunk) => `/pm/pages/refs?${query(chunk)}`).refs;

/** When a mention just typed is read again: a store follows an edit by two to ten seconds. */
const RECORDED_AFTER_MS = [3_000, 11_000] as const;

/**
 * The people the page's body has recorded: a person chip is drawn only for
 * them. A mention just typed becomes a chip once the server has recorded it,
 * and stays plain text when it never does.
 */
export function usePageMentions(pageId: string, named: readonly string[]): ReadonlySet<string> {
    const { data, mutate } = useTenantSWR<PageMentionsData>(named.length > 0 ? PAGE_PATHS.mentions(pageId) : null, { keepPreviousData: true });
    const recorded = useMemo(() => new Set(data?.mentions ?? []), [data]);
    const waiting = named.filter((id) => !recorded.has(id)).join(',');
    useEffect(() => {
        if (!waiting) return undefined;
        const timers = RECORDED_AFTER_MS.map((ms) => setTimeout(() => void mutate(), ms));
        return () => timers.forEach(clearTimeout);
    }, [mutate, waiting]);
    return recorded;
}
