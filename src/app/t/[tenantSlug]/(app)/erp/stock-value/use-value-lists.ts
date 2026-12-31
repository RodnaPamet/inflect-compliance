'use client';

/** What the stock value page chooses from and how it names a person (Inflect Business P26). */
import { useCallback, useMemo } from 'react';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useErpT, useMemberName } from '../_shared/use-erp-ui';

/** The book's open posting accounts: the ones no subledger keeps, or the ones stock is kept on. */
export function useCostAccounts(bookId: string, kept: 'NONE' | 'INVENTORY' = 'NONE') {
    const read = useTenantSWR<{ items: Array<{ code: string; label: string }> }>(`/erp/books/${encodeURIComponent(bookId)}/accounts?kind=POSTING&controlKind=${kept}`);
    const options = useMemo(() => (read.data?.items ?? []).map((a) => ({ value: a.code, label: `${a.code} · ${a.label}` })), [read.data]);
    return { options, loading: read.isLoading && !read.data };
}

/** The reader as "you", a member by name, and somebody who has left as just that. */
export function useValuePeople(userId: string) {
    const t = useErpT();
    const nameOf = useMemberName(t('erp.stockValue.someone'));
    return useCallback((id: string | null): string => (id === userId ? t('erp.stockValue.you') : (nameOf(id) ?? '—')), [nameOf, t, userId]);
}
