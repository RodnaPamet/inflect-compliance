'use client';

/**
 * What the bank's transaction and match pages read the same way (Inflect
 * Business P20.3): a list a page at a time, and a member's name for an id.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';

interface ListPage<T> {
    items: T[];
    nextCursor: string | null;
}

/** One list path with its later pages, which are kept only for the path they were read for. */
export function useBankList<T>(path: string | null, pageAfter: (cursor: string) => string, first: { path: string | null; page: ListPage<T> | null }) {
    const apiUrl = useTenantApiUrl();
    const read = useTenantSWR<ListPage<T>>(path, { fallbackData: path !== null && path === first.path && first.page ? first.page : undefined });
    const [more, setMore] = useState<{ path: string; items: T[]; next: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more && more.path === path ? more : null;
    const items = useMemo(() => [...(read.data?.items ?? []), ...(extra?.items ?? [])], [read.data, extra]);
    const nextCursor = extra ? extra.next : (read.data?.nextCursor ?? null);

    async function showMore() {
        if (!path || !nextCursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const page = await apiGet<ListPage<T>>(apiUrl(pageAfter(nextCursor)));
            setMore({ path, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
        } catch {
            setMoreFailed(true);
        } finally {
            setLoadingMore(false);
        }
    }

    const { mutate } = read;
    /** Read the list again from its first page. */
    const reload = useCallback(() => {
        setMore(null);
        void mutate();
    }, [mutate]);

    return {
        items,
        loading: read.isLoading && !read.data,
        failed: Boolean(read.error) || moreFailed,
        hasMore: nextCursor !== null,
        loadingMore,
        showMore,
        reload,
    };
}

/** A member's name, or the fallback when the roster does not hold them. */
export function useBankMemberName(fallback: string): (userId: string | null) => string {
    const { tenantSlug } = useTenantContext();
    const roster = useTenantMembers(tenantSlug);
    const byId = useMemo(() => new Map((roster.data ?? []).map((m) => [m.id, m.name?.trim() || m.email || fallback])), [roster.data, fallback]);
    return useCallback((userId: string | null) => (userId ? (byId.get(userId) ?? fallback) : fallback), [byId, fallback]);
}
