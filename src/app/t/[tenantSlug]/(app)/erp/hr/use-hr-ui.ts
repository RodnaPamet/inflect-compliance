'use client';

/**
 * Client hooks the employment screens share (Inflect Business P22): the
 * module's translator, one sender with the page's own fallback sentence, a
 * command id that survives a retry, and a list read a page at a time.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiGet } from '@/lib/api-client';
import { hrSend, type HrSendResult } from './send';
import type { HrPage } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export type HrTranslate = (key: string, values?: Record<string, unknown>) => string;

/** `modules` messages, read with dynamic keys (statuses, kinds, codes). */
export function useHrT(): HrTranslate {
    const t = useTranslations('modules');
    return t as unknown as HrTranslate;
}

export type HrSender = <T = unknown>(path: string, body: unknown, method?: 'POST' | 'PUT' | 'PATCH') => Promise<HrSendResult<T>>;

export function useHrSend(): HrSender {
    const apiUrl = useTenantApiUrl();
    const t = useHrT();
    return useCallback(
        <T,>(path: string, body: unknown, method: 'POST' | 'PUT' | 'PATCH' = 'POST') => hrSend<T>(apiUrl(path), method, body, t('erp.hr.common.failed')),
        [apiUrl, t],
    );
}

function newCommandId(): string {
    const c = globalThis.crypto;
    if (typeof c?.randomUUID === 'function') return `hr-${c.randomUUID()}`;
    const bytes = c.getRandomValues(new Uint8Array(16));
    return `hr-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The id for a command: the same one while the same thing is sent again, a new one once it changed. */
export function useCommandId(): (draft: unknown) => string {
    const kept = useRef<{ shape: string; id: string } | null>(null);
    return useCallback((draft: unknown) => {
        const shape = JSON.stringify(draft);
        if (kept.current?.shape !== shape) kept.current = { shape, id: newCommandId() };
        return kept.current.id;
    }, []);
}

export interface HrList<T> {
    rows: T[];
    /** The first page failed and nothing is on screen for these filters. */
    failed: boolean;
    loading: boolean;
    hasMore: boolean;
    loadingMore: boolean;
    moreFailed: boolean;
    loadMore: () => void;
}

/**
 * One list read by cursor. Pages loaded for other filters are dropped, never
 * shown under these. `initial` is the page the server already read, for the
 * path it was read on.
 */
export function useHrList<T>(path: string, initial?: { readonly path: string; readonly page: HrPage<T> }): HrList<T> {
    const apiUrl = useTenantApiUrl();
    const first = useTenantSWR<HrPage<T>>(path, { keepPreviousData: false, ...(initial?.path === path ? { fallbackData: initial.page } : {}) });
    const [more, setMore] = useState<{ path: string; items: T[]; cursor: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more?.path === path ? more : null;
    const rows = useMemo(() => [...(first.data?.items ?? []), ...(extra?.items ?? [])], [first.data, extra]);
    const cursor = extra ? extra.cursor : (first.data?.nextCursor ?? null);

    const loadMore = useCallback(() => {
        if (!cursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        apiGet<HrPage<T>>(apiUrl(`${path}&cursor=${encodeURIComponent(cursor)}`))
            .then((page) =>
                setMore((prev) => ({ path, items: [...(prev?.path === path ? prev.items : []), ...page.items], cursor: page.nextCursor })),
            )
            .catch(() => setMoreFailed(true))
            .finally(() => setLoadingMore(false));
    }, [cursor, apiUrl, path]);

    return {
        rows,
        failed: Boolean(first.error) && !first.data,
        loading: first.isLoading && !first.data,
        hasMore: cursor !== null,
        loadingMore,
        moreFailed,
        loadMore,
    };
}
