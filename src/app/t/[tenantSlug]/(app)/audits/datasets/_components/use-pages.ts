'use client';

/** A list read a page at a time (Infleqt Audit 6b): the first with the page, the next ones when asked. */
import { useState } from 'react';

import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function usePages<Page extends { nextAfter: number | null }>(path: string | null) {
    const apiUrl = useTenantApiUrl();
    const first = useTenantSWR<Page>(path, { revalidateOnFocus: false });
    const [further, setFurther] = useState<{ path: string; pages: Page[] } | null>(null);
    const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
    const pages = first.data ? [first.data, ...(further && further.path === path ? further.pages : [])] : [];
    const next = pages.at(-1)?.nextAfter ?? null;

    async function more() {
        if (path === null || next === null || state === 'loading') return;
        setState('loading');
        try {
            const page = await apiGet<Page>(apiUrl(`${path}?after=${next}`));
            setFurther((known) => ({ path, pages: [...(known?.path === path ? known.pages : []), page] }));
            setState('idle');
        } catch {
            setState('failed');
        }
    }

    return { pages, error: first.error, loading: first.isLoading, hasMore: next !== null, more, loadingMore: state === 'loading', moreFailed: state === 'failed', retry: () => void first.mutate() };
}
