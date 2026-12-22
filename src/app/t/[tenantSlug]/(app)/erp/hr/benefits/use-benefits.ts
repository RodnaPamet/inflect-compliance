'use client';

/** The documents, a page at a time (Inflect Business P24.2): the server answers `rows` and the place to go on from. */
import { useCallback, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { benefitPath } from '@/lib/erp/benefits/benefits-ui';
import type { BenefitDocumentRow } from '@/lib/erp/benefits/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { HrTimeList } from '../_time/use-hr-time';

interface DocumentPage {
    readonly rows: readonly BenefitDocumentRow[];
    readonly nextCursor: string | null;
}

export function useBenefitDocuments(query: { bookId?: string; openOnly?: boolean }): HrTimeList<BenefitDocumentRow> {
    const apiUrl = useTenantApiUrl();
    const { bookId, openOnly } = query;
    const path = benefitPath.documents({ bookId, openOnly });
    const first = useTenantSWR<DocumentPage>(path, { keepPreviousData: false });
    const [more, setMore] = useState<{ path: string; rows: readonly BenefitDocumentRow[]; next: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more?.path === path ? more : null;
    const rows = useMemo(() => [...(first.data?.rows ?? []), ...(extra?.rows ?? [])], [first.data, extra]);
    const cursor = extra ? extra.next : (first.data?.nextCursor ?? null);

    const loadMore = useCallback(() => {
        if (!cursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        apiGet<DocumentPage>(apiUrl(benefitPath.documents({ bookId, openOnly, cursor })))
            .then((page) => setMore((prev) => ({ path, rows: [...(prev?.path === path ? prev.rows : []), ...page.rows], next: page.nextCursor })))
            .catch(() => setMoreFailed(true))
            .finally(() => setLoadingMore(false));
    }, [apiUrl, bookId, openOnly, cursor, path]);

    return {
        rows,
        loading: first.isLoading,
        failed: Boolean(first.error) && !first.data,
        hasMore: cursor !== null,
        loadMore,
        loadingMore,
        moreFailed,
        reload: () => {
            setMore(null);
            void first.mutate();
        },
    };
}
