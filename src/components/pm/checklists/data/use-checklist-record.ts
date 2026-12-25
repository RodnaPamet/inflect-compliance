'use client';

/**
 * The checklist records' reads and writes in the browser (Islestone module A33c;
 * Islestone's `use-checklist-record.ts`, same licensor). Reads go through the tenant
 * SWR cache at the routes' own paths and are read again on a `checklistRecord` change
 * notice (and a checklist's, for the newer-version banner).
 *
 *   - A result saves on its own the moment it is chosen. A write that fails for the
 *     network or the server (not a refusal) is kept in memory, never in browser storage
 *     (remarks can hold personal data and phones are shared), and retried with backoff;
 *     the view shows how many are waiting.
 *   - A 409 `VERSION_CONFLICT` keeps the person's choice beside the other person's
 *     result: the record is read again and the card shows both.
 *   - The record's own writes (move, complete, cancel) send its version as `If-Match`;
 *     a changed result sends the result's.
 *
 * Nothing here decides who may write: every control follows the read's `viewer`, asked
 * on the server. A result's files are `use-check-evidence.ts`'s (A32e).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSWRConfig } from 'swr';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { apiGet } from '@/lib/api-client';
import { ApiClientError, pmSend, refusalReasonOf } from '@/lib/pm/data/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import {
    RECORDS_API,
    recordApiPath,
    recordResultPath,
    recordSignOffPath,
    workItemChecklistRecordsPath,
    type CheckResultSaved,
    type CheckResultValueName,
    type MovePreviewData,
    type ChecklistRecordData,
    type ChecklistRecordListData,
    type ChecklistRecordStatus,
    type WorkItemChecklistRecordsData,
} from '@/lib/pm/checklists/record-types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const RECORD_KINDS = ['checklistRecord'] as const;
const RECORD_AND_CHECKLIST_KINDS = ['checklistRecord', 'checklist'] as const;

/** The waits between retries of a write that did not reach the server. */
export const RESULT_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;

export interface ChecklistRecordListQuery {
    projectId?: string;
    checklistId?: string;
    status?: ChecklistRecordStatus;
}

export function recordListPath(query: ChecklistRecordListQuery): string {
    const params = new URLSearchParams();
    if (query.projectId) params.set('projectId', query.projectId);
    if (query.checklistId) params.set('checklistId', query.checklistId);
    if (query.status) params.set('status', query.status);
    const qs = params.toString();
    return qs ? `${RECORDS_API}?${qs}` : RECORDS_API;
}

/** The first page of records under a filter, read again when one changes. */
export function useChecklistRecordList(query: ChecklistRecordListQuery) {
    useLiveRevalidate(RECORD_KINDS, () => [RECORDS_API]);
    return useTenantSWR<ChecklistRecordListData>(recordListPath(query), { keepPreviousData: true });
}

/** One record, whole, read again when it (or its checklist) changes. */
export function useChecklistRecord(id: string, fallback?: ChecklistRecordData) {
    const path = recordApiPath(id);
    useLiveRevalidate(RECORD_AND_CHECKLIST_KINDS, (notice) => (notice.kind === 'checklist' || (notice.kind === 'checklistRecord' && notice.id === id) ? [path] : null));
    return useTenantSWR<ChecklistRecordData>(path, { refreshInterval: pdfPollMs, ...(fallback ? { fallbackData: fallback } : {}) });
}

/** A record's page reads it again this often while its PDF is being filed or checked (A32f), beside the change notices; never otherwise. */
export const PDF_POLL_MS = 10_000;
const pdfPollMs = (record: ChecklistRecordData | undefined): number => (record?.pdf && (record.pdf.preparing || record.pdf.attachment?.state === 'checking') ? PDF_POLL_MS : 0);

/** The records carried out against an item, and the result it was opened from. */
export function useWorkItemChecklistRecords(workItemId: string | null) {
    const path = workItemId ? workItemChecklistRecordsPath(workItemId) : null;
    useLiveRevalidate(RECORD_KINDS, () => (path ? [path] : null));
    return useTenantSWR<WorkItemChecklistRecordsData>(path);
}

/** The refusal a person reads: the server's sentence, or `fallback`. */
export function recordRefusal(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

/** Whether a failed write may succeed if sent again unchanged: the network, a timeout, or the server's own failure. */
export function isRetryable(err: unknown): boolean {
    if (!(err instanceof ApiClientError)) return true;
    return err.status >= 500 || err.status === 408 || err.status === 429;
}

export interface StartChecklistRecordBody {
    checklistId: string;
    projectId: string;
    workItemId?: string | null;
    name?: string | null;
    signers?: Record<string, string>;
    supersedesChecklistRecordId?: string | null;
}

export interface ResultBody {
    value: CheckResultValueName;
    remark?: string | null;
    workItem?: { create: Record<string, unknown> } | { existingId: string };
}

/** The record's own writes: each answers the record as it now stands and places it in the cache. */
export function useChecklistRecordWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();

    const place = useCallback(
        async (next: ChecklistRecordData) => {
            await mutate(apiUrl(recordApiPath(next.id)), next, { revalidate: false });
            const lists = apiUrl(RECORDS_API);
            void mutate((key) => typeof key === 'string' && (key === lists || key.startsWith(`${lists}?`) || key.endsWith('/checklist-records')));
            return next;
        },
        [mutate, apiUrl],
    );

    const start = useCallback(async (body: StartChecklistRecordBody) => place(await pmSend<ChecklistRecordData>('POST', apiUrl(RECORDS_API), body)), [apiUrl, place]);
    const sign = useCallback(
        async (recordId: string, sectionId: string) => place(await pmSend<ChecklistRecordData>('POST', apiUrl(`${recordSignOffPath(recordId, sectionId)}/sign`))),
        [apiUrl, place],
    );
    const nameSigner = useCallback(
        async (recordId: string, sectionId: string, signerUserId: string) =>
            place(await pmSend<ChecklistRecordData>('PUT', apiUrl(recordSignOffPath(recordId, sectionId)), { signerUserId })),
        [apiUrl, place],
    );
    /** A Fail with its work item, opened or linked: one request, answered in the dialog (never retried by itself). */
    const recordWithItem = useCallback(
        async (recordId: string, check: { id: string; result: { version: number } | null }, body: ResultBody): Promise<CheckResultSaved> => {
            const saved = await pmSend<CheckResultSaved>('PUT', apiUrl(recordResultPath(recordId, check.id)), body, check.result ? { ifMatch: check.result.version } : {});
            await mutate(apiUrl(recordApiPath(recordId)));
            return saved;
        },
        [apiUrl, mutate],
    );
    const previewMove = useCallback(
        (recordId: string, toVersionNumber: number) => apiGet<MovePreviewData>(apiUrl(`${recordApiPath(recordId)}/move-preview?to=${toVersionNumber}`)),
        [apiUrl],
    );
    const move = useCallback(
        async (w: Pick<ChecklistRecordData, 'id' | 'version'>, body: { toVersionNumber: number; withdrawSignOffs?: boolean; signers?: Record<string, string> }) =>
            place(await pmSend<ChecklistRecordData>('POST', apiUrl(`${recordApiPath(w.id)}/move`), body, { ifMatch: w.version })),
        [apiUrl, place],
    );
    const complete = useCallback(
        async (w: Pick<ChecklistRecordData, 'id' | 'version'>) => place(await pmSend<ChecklistRecordData>('POST', apiUrl(`${recordApiPath(w.id)}/complete`), undefined, { ifMatch: w.version })),
        [apiUrl, place],
    );
    const cancel = useCallback(
        async (w: Pick<ChecklistRecordData, 'id' | 'version'>, reason: string | null) =>
            place(await pmSend<ChecklistRecordData>('POST', apiUrl(`${recordApiPath(w.id)}/cancel`), { reason }, { ifMatch: w.version })),
        [apiUrl, place],
    );

    return useMemo(
        () => ({ start, sign, nameSigner, recordWithItem, previewMove, move, complete, cancel }),
        [start, sign, nameSigner, recordWithItem, previewMove, move, complete, cancel],
    );
}

/** A choice the server answered with another person's newer result: both are shown until the person picks. */
export interface ResultConflict {
    mine: ResultBody;
}

export interface ResultWriteState {
    /** Checks whose write is waiting for a retry. */
    retrying: ReadonlySet<string>;
    /** Checks whose write is in flight for the first time. */
    saving: ReadonlySet<string>;
    conflicts: ReadonlyMap<string, ResultConflict>;
}

/**
 * A record's result writes. `save` updates the cached record at
 * once, sends the write, and on a failure that may pass keeps it in memory
 * and retries; on a conflict it re-reads and keeps the person's choice beside
 * the newer result; on any other refusal it re-reads and reports the reason.
 */
export function useResultWrites(record: ChecklistRecordData | undefined, onRefused: (message: string) => void, onItemOpened?: (workItemId: string) => void) {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const recordId = record?.id ?? '';
    const key = apiUrl(recordApiPath(recordId));
    const [state, setState] = useState<ResultWriteState>({ retrying: new Set(), saving: new Set(), conflicts: new Map() });
    const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
    const latest = useRef(record);
    useEffect(() => {
        latest.current = record;
    }, [record]);
    const refused = useRef(onRefused);
    const opened = useRef(onItemOpened);
    useEffect(() => {
        refused.current = onRefused;
        opened.current = onItemOpened;
    }, [onRefused, onItemOpened]);
    useEffect(() => {
        const held = timers.current;
        return () => {
            for (const t of held.values()) clearTimeout(t);
            held.clear();
        };
    }, []);

    const mark = useCallback((checkId: string, change: { saving?: boolean; retrying?: boolean; conflict?: ResultConflict | null }) => {
        setState((s) => {
            const saving = new Set(s.saving);
            const retrying = new Set(s.retrying);
            const conflicts = new Map(s.conflicts);
            if (change.saving === true) saving.add(checkId);
            else if (change.saving === false) saving.delete(checkId);
            if (change.retrying === true) retrying.add(checkId);
            else if (change.retrying === false) retrying.delete(checkId);
            if (change.conflict) conflicts.set(checkId, change.conflict);
            else if (change.conflict === null) conflicts.delete(checkId);
            return { saving, retrying, conflicts };
        });
    }, []);

    /** The send itself, reached again by its own retry timer. */
    const sendRef = useRef<(checkId: string, body: ResultBody, attempt: number) => Promise<CheckResultSaved | null>>(async () => null);
    const send = useCallback(
        async (checkId: string, body: ResultBody, attempt: number): Promise<CheckResultSaved | null> => {
            const current = latest.current?.sections.flatMap((s) => s.checks).find((c) => c.id === checkId)?.result ?? null;
            try {
                const saved = await pmSend<CheckResultSaved>('PUT', apiUrl(recordResultPath(recordId, checkId)), body, current ? { ifMatch: current.version } : {});
                mark(checkId, { saving: false, retrying: false, conflict: null });
                if (saved.createdWorkItemId) opened.current?.(saved.createdWorkItemId);
                await mutate(key);
                return saved;
            } catch (err) {
                if (isRetryable(err)) {
                    mark(checkId, { saving: false, retrying: true });
                    const delay = RESULT_RETRY_DELAYS_MS[Math.min(attempt, RESULT_RETRY_DELAYS_MS.length - 1)]!;
                    const existing = timers.current.get(checkId);
                    if (existing) clearTimeout(existing);
                    timers.current.set(
                        checkId,
                        setTimeout(() => {
                            timers.current.delete(checkId);
                            void sendRef.current(checkId, body, attempt + 1);
                        }, delay),
                    );
                    return null;
                }
                mark(checkId, { saving: false, retrying: false });
                if (refusalReasonOf(err) === 'VERSION_CONFLICT') mark(checkId, { conflict: { mine: body } });
                else if (err instanceof ApiClientError && err.status === 428) mark(checkId, { conflict: { mine: body } });
                else refused.current(err instanceof ApiClientError && err.reason ? err.reason : '');
                await mutate(key);
                return null;
            }
        },
        [apiUrl, recordId, key, mutate, mark],
    );
    useEffect(() => {
        sendRef.current = send;
    }, [send]);

    /** Record a result: shown at once, then sent. */
    const save = useCallback(
        (checkId: string, body: ResultBody): Promise<CheckResultSaved | null> => {
            const pending = timers.current.get(checkId);
            if (pending) {
                clearTimeout(pending);
                timers.current.delete(checkId);
            }
            mark(checkId, { saving: true, retrying: false, conflict: null });
            void mutate(
                key,
                (w: ChecklistRecordData | undefined) =>
                    w && {
                        ...w,
                        sections: w.sections.map((s) => ({
                            ...s,
                            checks: s.checks.map((c) =>
                                c.id === checkId && c.result
                                    ? { ...c, result: { ...c.result, value: body.value, ...(body.remark !== undefined ? { remark: body.remark } : {}) } }
                                    : c,
                            ),
                        })),
                    },
                { revalidate: false },
            );
            return send(checkId, body, 0);
        },
        [key, mutate, mark, send],
    );

    /** Drop the person's own choice after a conflict: the other person's result stands. */
    const keepTheirs = useCallback((checkId: string) => mark(checkId, { conflict: null }), [mark]);

    return { state, save, keepTheirs };
}
