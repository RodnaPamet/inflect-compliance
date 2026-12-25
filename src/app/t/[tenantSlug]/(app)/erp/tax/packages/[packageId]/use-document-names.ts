'use client';

/**
 * The document behind an id a finding or a ledger difference names (Inflect
 * Business P17): its number and counterparty, from the month's documents and
 * decisions. An id neither read holds has no name here, and the page then
 * says "a document" rather than print the id.
 */
import { useMemo } from 'react';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { taxEntriesPath, taxSourcesPath, type TaxEntriesWire, type TaxPackageWire, type TaxSourcesWire } from '@/lib/erp/tax-ui';

export function useDocumentNames(made: Pick<TaxPackageWire, 'bookId' | 'periodCode'>): (id: string | null) => string | null {
    const sources = useTenantSWR<TaxSourcesWire>(taxSourcesPath(made.bookId, made.periodCode));
    const entries = useTenantSWR<TaxEntriesWire>(taxEntriesPath(made.bookId, made.periodCode));
    return useMemo(() => {
        const names = new Map<string, string>();
        for (const row of sources.data?.rows ?? []) {
            const name = `${row.documentNumber}, ${row.counterparty.legalName}`;
            for (const id of [row.sourceId, row.heldEntryId, row.entry?.id]) if (id) names.set(id, name);
        }
        for (const entry of entries.data?.rows ?? []) names.set(entry.id, `${entry.documentNumber}, ${entry.counterparty.legalName}`);
        return (id) => (id ? (names.get(id) ?? null) : null);
    }, [sources.data, entries.data]);
}
