'use client';

/**
 * The equipment library's reads and writes in the browser (Islestone module
 * A34c; Islestone's `src/components/canvas/electrical/use-equipment-library.ts`,
 * sub-phase 4.6b, same licensor; its owner decision 413; its
 * `docs/electrical.md`, "The equipment library"): Settings → Equipment library,
 * and from A34d the inspector's picker and "Update from library". Reads through the
 * tenant SWR cache (`use-tenant-swr.ts`) at the routes' own paths; writes
 * through `pmSend`, an entry's change naming the version read (`If-Match`), then
 * every library read is read again. Nothing here decides who may write: the
 * pages pass what the server offered.
 */
import { useCallback } from 'react';
import { useSWRConfig } from 'swr';

import { apiGet } from '@/lib/api-client';
import { pmSend } from '@/lib/pm/data/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { EquipmentEntry, EquipmentInput, EquipmentSummary, EquipmentValues } from '@/lib/pm/electrical/equipment';
import type { EquipmentKind } from '@/lib/pm/electrical/spec';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const EQUIPMENT_PATH = '/pm/electrical-equipment';
const entryPath = (id: string) => `${EQUIPMENT_PATH}/${encodeURIComponent(id)}`;
const listPath = (kinds: readonly EquipmentKind[] | null) => (kinds && kinds.length > 0 ? `${EQUIPMENT_PATH}?kind=${kinds.join(',')}` : EQUIPMENT_PATH);

export interface EquipmentList {
    entries: EquipmentSummary[];
    limit: number;
}

/** The library's entries (no values), of the given kinds, or every kind when `kinds` is empty; `null` reads nothing. */
export function useEquipmentList(kinds: readonly EquipmentKind[] | null) {
    return useTenantSWR<EquipmentList>(kinds === null ? null : listPath(kinds));
}

/** One entry with its values; `null` reads nothing. */
export function useEquipmentEntry(id: string | null) {
    return useTenantSWR<EquipmentEntry>(id ? entryPath(id) : null, { shouldRetryOnError: false });
}

/** The library's writes, and one entry's fresh read (picking it, "Update from library"). */
export function useEquipmentWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    /** Read every library read again (each list, and each entry read). */
    const revalidate = useCallback(() => {
        const prefix = apiUrl(EQUIPMENT_PATH);
        return mutate((key) => typeof key === 'string' && key.startsWith(prefix));
    }, [apiUrl, mutate]);
    const fetchEntry = useCallback(
        async (id: string) => {
            const key = apiUrl(entryPath(id));
            const entry = await apiGet<EquipmentEntry>(key);
            // Kept under its own id, so whoever shows this entry shows what was just read.
            void mutate(key, entry, { revalidate: false });
            return entry;
        },
        [apiUrl, mutate],
    );
    const create = useCallback(
        async (input: EquipmentInput) => {
            const entry = await pmSend<EquipmentEntry>('POST', apiUrl(EQUIPMENT_PATH), input);
            await revalidate();
            return entry;
        },
        [apiUrl, revalidate],
    );
    const update = useCallback(
        async (id: string, version: number, input: { manufacturer: string; model: string; values: EquipmentValues; remark: string | null }) => {
            const entry = await pmSend<EquipmentEntry>('PATCH', apiUrl(entryPath(id)), input, { ifMatch: version });
            await revalidate();
            return entry;
        },
        [apiUrl, revalidate],
    );
    const importCsv = useCallback(
        async (kind: EquipmentKind, csv: string) => {
            const result = await pmSend<{ created: number; updated: number }>('POST', apiUrl(`${EQUIPMENT_PATH}/import`), { kind, csv });
            await revalidate();
            return result;
        },
        [apiUrl, revalidate],
    );
    return { fetchEntry, create, update, importCsv, revalidate, listPath, entryPath };
}
