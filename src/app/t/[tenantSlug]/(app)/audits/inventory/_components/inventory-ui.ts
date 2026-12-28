'use client';

/** The addresses and words the inventory page's parts share (Infleqt Audit 7a). */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import type { InventoryAsk } from '@/lib/audit-inventory/asks';
import type { RegisterLook, RegisterOrder } from '@/lib/audit-inventory/register';

import { useDatasetWords } from '../../datasets/_components/dataset-ui';

const ENDPOINT = '/audits/inventory';
const withQuery = (path: string, of: Record<string, string | undefined>) => {
    const query = new URLSearchParams(Object.entries(of).filter((pair): pair is [string, string] => pair[1] !== undefined && pair[1] !== ''));
    return `${ENDPOINT}/${path}?${query.toString()}`;
};
export const readinessPath = (auditId: string) => withQuery('readiness', { auditId });
export const ledgerPath = (auditId: string) => withQuery('ledger', { auditId });
export const LEDGER_PATH = `${ENDPOINT}/ledger`;
export const facetsPath = (datasetId: string) => withQuery('facets', { datasetId });
export const itemPath = (datasetId: string, code: string) => withQuery('item', { datasetId, code });

export interface ItemsQuery {
    datasetId: string;
    q?: string;
    group?: string;
    look?: RegisterLook;
    order: RegisterOrder;
    names?: '1';
}
export const itemsPath = ({ datasetId, ...query }: ItemsQuery, after?: string) => withQuery('items', { datasetId, ...query, after });

export const inventoryHref = (tenantSlug: string, auditId?: string) => `/t/${tenantSlug}/audits/inventory${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;

/** A new evidence request about what is missing; saved or left, the reader comes back here. */
export const askHref = (tenantSlug: string, auditId: string, ask: InventoryAsk) =>
    `/t/${tenantSlug}/audits/requests/new?${new URLSearchParams({ audit: auditId, ask, back: inventoryHref(tenantSlug, auditId) }).toString()}`;

/** Keep what is open in the address without a navigation, so a reload or a link opens it again. */
export function keepInAddress(changes: Record<string, string | null>): void {
    const url = new URL(window.location.href);
    for (const [name, value] of Object.entries(changes)) {
        if (value === null) url.searchParams.delete(name);
        else url.searchParams.set(name, value);
    }
    window.history.replaceState(window.history.state, '', url.toString());
}

export function useInventoryWords() {
    const words = useDatasetWords();
    const t = useTranslations('auditInventory');
    const tData = words.t;
    return useMemo(() => ({ ...words, t, tData }), [words, t, tData]);
}
export type InventoryWords = ReturnType<typeof useInventoryWords>;
