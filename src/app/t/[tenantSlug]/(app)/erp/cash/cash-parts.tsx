'use client';

/**
 * What the cash sheets and dialogs share (Inflect Business P21): a labelled
 * fact, and the ledger accounts a drawer or the other side of its money may
 * be chosen from.
 */
import { useMemo } from 'react';
import { cashAccountsPath, type CashLedgerAccount } from '@/lib/erp/cash-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ComboboxOption } from '@/components/ui/combobox';

export function CashField({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-content-muted">{label}</dt>
            <dd className="break-words text-content-default">{children}</dd>
        </div>
    );
}

/** The accounts of a book that `fits` admits. `options` is undefined while they are read. */
export function useCashAccounts(bookId: string | null, fits: (account: CashLedgerAccount) => boolean) {
    const read = useTenantSWR<{ items: CashLedgerAccount[]; truncated: boolean }>(bookId ? cashAccountsPath(bookId) : null);
    const items = read.data?.items;
    const options: ComboboxOption[] | undefined = useMemo(
        () => (items ? items.filter(fits).map((a) => ({ value: a.id, label: `${a.code} · ${a.label}` })) : undefined),
        [items, fits],
    );
    const failed = Boolean(read.error);
    /** What the field says under its label. */
    const state: 'failed' | 'none' | 'some' = failed ? 'failed' : options && options.length === 0 ? 'none' : 'some';
    return { options: failed ? [] : options, state };
}
