'use client';

/** The book's posting accounts of one kind (Inflect Business P18), as a field offers them. */
import { useMemo } from 'react';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';

export interface CloseAccount {
    code: string;
    label: string;
    statementLine: string | null;
    requiredDimensions: Array<'COST_CENTER' | 'PROJECT' | 'DEPARTMENT'>;
}

export function useCloseAccounts(bookId: string, controlKind: string) {
    const read = useTenantSWR<{ items: CloseAccount[]; truncated?: boolean }>(`/erp/books/${bookId}/accounts?kind=POSTING&controlKind=${controlKind}`);
    const accounts = useMemo(() => read.data?.items ?? [], [read.data]);
    return { accounts, loading: read.isLoading && !read.data, failed: Boolean(read.error), truncated: Boolean(read.data?.truncated) };
}

export const accountOption = (a: Pick<CloseAccount, 'code' | 'label'>) => ({ value: a.code, label: `${a.code} · ${a.label}` });
