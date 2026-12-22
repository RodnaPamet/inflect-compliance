'use client';

/**
 * The PM module's settings → Import, its reads and writes (Islestone module
 * A39b; Islestone's `use-imports.ts`, sub-phase 5.5a, same licensor). Reads go
 * through the tenant SWR cache at the routes' own paths; an import in progress
 * is read again every five seconds while its page is open (its decision 731),
 * never by a change notice. A write names the import's version. The CSV goes up
 * as the request's body. Nothing here decides who may write: every button
 * follows the import's `viewer`, asked on the server.
 */
import { useCallback, useEffect } from 'react';
import { useSWRConfig } from 'swr';

import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend, pmSendFile } from '@/lib/pm/data/api-client';
import type { CsvMapping } from '@/lib/pm/import/csv-mapping';
import type { ImportPersonDto, WorkImportDto, WorkImportListItem, WorkImportStatusValue } from '@/lib/pm/import/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const IMPORT_PATHS = {
    list: '/pm/imports',
    csv: '/pm/imports/csv',
    one: (id: string) => `/pm/imports/${encodeURIComponent(id)}`,
    people: (id: string) => `/pm/imports/${encodeURIComponent(id)}/people`,
    refused: (id: string) => `/pm/imports/${encodeURIComponent(id)}/refused.csv`,
} as const;

/** How often an import a job works on is read again. */
export const IMPORT_POLL_MS = 5_000;
const WORKING: ReadonlySet<WorkImportStatusValue> = new Set(['CHECKING', 'IMPORTING', 'UNDOING']);

/** A timer of its own: SWR asks a function `refreshInterval` only when it mounts, before the first answer. */
function useRereadWhileWorking(working: boolean, mutate: () => Promise<unknown>) {
    useEffect(() => {
        if (!working) return;
        const timer = setInterval(() => void mutate(), IMPORT_POLL_MS);
        return () => clearInterval(timer);
    }, [working, mutate]);
}

/** The workspace's imports; read only while the deployment opens them. */
export function useImports(enabled: boolean) {
    const read = useTenantSWR<{ imports: WorkImportListItem[] }>(enabled ? IMPORT_PATHS.list : null);
    useRereadWhileWorking(read.data?.imports.some((i) => WORKING.has(i.status)) === true, read.mutate);
    return read;
}

export function useWorkImport(id: string, enabled: boolean) {
    const read = useTenantSWR<WorkImportDto>(enabled ? IMPORT_PATHS.one(id) : null);
    useRereadWhileWorking(read.data !== undefined && WORKING.has(read.data.status), read.mutate);
    return read;
}

export const useImportPeople = (id: string) => useTenantSWR<{ people: ImportPersonDto[] }>(IMPORT_PATHS.people(id));

export type ImportAct = 'dry-run' | 'import' | 'stop' | 'resume' | 'cancel';

export function useImportWrites(id: string) {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    /** A write, its answer put in the cache. A refused one reads the import again: what it is now is the reason. */
    const write = useCallback(
        async (method: 'POST' | 'PUT', path: string, body: unknown, version: number) => {
            const key = apiUrl(IMPORT_PATHS.one(id));
            try {
                const answer = await pmSend<WorkImportDto>(method, apiUrl(`${IMPORT_PATHS.one(id)}/${path}`), body, { ifMatch: version });
                await Promise.all([mutate(key, answer, { revalidate: false }), mutate(apiUrl(IMPORT_PATHS.list))]);
                return answer;
            } catch (err) {
                void mutate(key);
                throw err;
            }
        },
        [apiUrl, id, mutate],
    );
    const act = useCallback((which: ImportAct, version: number) => write('POST', which, undefined, version), [write]);
    const saveMapping = useCallback((mapping: CsvMapping, version: number) => write('PUT', 'mapping', mapping, version), [write]);
    const undo = useCallback((confirmation: string, version: number) => write('POST', 'undo', { confirmation }, version), [write]);
    const savePeople = useCallback(
        async (people: Array<{ sourceUserId: string; userId: string | null }>, version: number) => {
            await write('PUT', 'people', { people }, version);
            await mutate(apiUrl(IMPORT_PATHS.people(id)));
        },
        [apiUrl, id, mutate, write],
    );
    return { act, saveMapping, savePeople, undo };
}

/** Send a CSV file as a new import; answers the import made. */
export function useCsvUpload() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    return useCallback(
        async (file: File, previousImportId?: string) => {
            const query = new URLSearchParams({ name: file.name.slice(0, 200), ...(previousImportId ? { previousImportId } : {}) });
            const created = await pmSendFile<WorkImportDto>(`${apiUrl(IMPORT_PATHS.csv)}?${query.toString()}`, file, 'text/csv');
            await mutate(apiUrl(IMPORT_PATHS.list));
            return created;
        },
        [apiUrl, mutate],
    );
}
