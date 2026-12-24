'use client';

/** The hooks ERP's time and leave screens share (Inflect Business P22.3). */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { AsyncOption } from '@/components/ui/async-combobox';
import { apiGet } from '@/lib/api-client';
import { apiErrorMessage } from '@/lib/api-error';
import type { EmploymentRow, HrPage } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { hoursAndMinutes, hrTimePath } from './time-ui';

export type HrTimeTranslate = (key: string, values?: Record<string, unknown>) => string;

/** `modules` messages, read with dynamic keys (statuses, kinds, reasons). */
export function useHrTimeT(): HrTimeTranslate {
    const t = useTranslations('modules');
    return t as unknown as HrTimeTranslate;
}

/** `7 h 30 min`, without the part that is zero. */
export function useDurationText(): (minutes: number) => string {
    const t = useHrTimeT();
    return useCallback(
        (total: number) => {
            const { hours, minutes } = hoursAndMinutes(total);
            if (minutes === 0) return t('erp.hrTime.common.hours', { hours });
            if (hours === 0) return t('erp.hrTime.common.minutes', { minutes: total });
            return t('erp.hrTime.common.hoursMinutes', { hours, minutes });
        },
        [t],
    );
}

export type SendResult<T> = { ok: true; body: T } | { ok: false; message: string; reason: string | null };

function reasonOf(body: unknown): string | null {
    const reason = (body as { error?: { details?: { reason?: unknown } } } | null)?.error?.details?.reason;
    return typeof reason === 'string' ? reason : null;
}

/** Sends one change. A refusal comes back with the server's sentence and reason, never as a throw. */
export function useHrSend(): <T = unknown>(path: string, body: unknown, fallback: string, method?: 'POST' | 'PUT') => Promise<SendResult<T>> {
    const apiUrl = useTenantApiUrl();
    return useCallback(
        async <T,>(path: string, body: unknown, fallback: string, method: 'POST' | 'PUT' = 'POST'): Promise<SendResult<T>> => {
            try {
                const res = await fetch(apiUrl(path), { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
                const parsed: unknown = await res.json().catch(() => null);
                if (!res.ok) return { ok: false, message: apiErrorMessage(parsed, fallback), reason: reasonOf(parsed) };
                return { ok: true, body: parsed as T };
            } catch {
                return { ok: false, message: fallback, reason: null };
            }
        },
        [apiUrl],
    );
}

function newCommandId(): string {
    const c = globalThis.crypto;
    if (typeof c.randomUUID === 'function') return `hr-${c.randomUUID()}`;
    return `hr-${Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * One command id for each distinct input: the same input sent again after a
 * lost answer keeps its id, so the server replays it. `done` forgets them, so
 * the same input asked for later is a new command.
 */
export function useCommandIds(): { idFor: (input: unknown) => string; done: () => void } {
    const ids = useRef(new Map<string, string>());
    return useMemo(
        () => ({
            idFor: (input: unknown) => {
                const key = JSON.stringify(input);
                const id = ids.current.get(key) ?? newCommandId();
                ids.current.set(key, id);
                return id;
            },
            done: () => ids.current.clear(),
        }),
        [],
    );
}

export interface HrTimeList<T> {
    rows: T[];
    failed: boolean;
    loading: boolean;
    hasMore: boolean;
    loadingMore: boolean;
    moreFailed: boolean;
    loadMore: () => void;
    /** Reads the first page again and drops the pages loaded after it. */
    reload: () => void;
}

/** A list the API pages by cursor. Pages loaded for other filters are never shown. */
export function useHrTimeList<T>(path: string, pageAfter: (cursor: string) => string): HrTimeList<T> {
    const apiUrl = useTenantApiUrl();
    const { data, error, isLoading, mutate } = useTenantSWR<HrPage<T>>(path);
    const [more, setMore] = useState<{ path: string; items: T[]; cursor: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more?.path === path ? more : null;
    const rows = useMemo(() => [...(data?.items ?? []), ...(extra?.items ?? [])], [data, extra]);
    const cursor = extra ? extra.cursor : data?.nextCursor ?? null;

    const loadMore = useCallback(() => {
        if (!cursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        apiGet<HrPage<T>>(apiUrl(pageAfter(cursor)))
            .then((page) =>
                setMore((prev) => ({ path, items: [...(prev?.path === path ? prev.items : []), ...page.items], cursor: page.nextCursor })),
            )
            .catch(() => setMoreFailed(true))
            .finally(() => setLoadingMore(false));
    }, [cursor, apiUrl, pageAfter, path]);

    const reload = useCallback(() => {
        setMore(null);
        void mutate();
    }, [mutate]);

    return { rows, failed: Boolean(error) && !data, loading: isLoading && !data, hasMore: cursor !== null, loadingMore, moreFailed, loadMore, reload };
}

export function useEmploymentLabel(): (row: { employeeName: string | null; employmentNumber: string }) => string {
    const t = useHrTimeT();
    return useCallback(
        (row) =>
            row.employeeName ? t('erp.hrTime.common.personAndNumber', { name: row.employeeName, number: row.employmentNumber }) : row.employmentNumber,
        [t],
    );
}

/** Finds employments for a person picker, by the server's own search. */
export function useEmploymentSearch(): (query: string, signal: AbortSignal) => Promise<AsyncOption[]> {
    const apiUrl = useTenantApiUrl();
    const label = useEmploymentLabel();
    return useCallback(
        async (query, signal) => {
            try {
                const page = await apiGet<HrPage<EmploymentRow>>(apiUrl(hrTimePath.employments({ search: query.trim(), limit: 20 })), undefined, { signal });
                return page.items.map((row) => ({ value: row.id, label: label(row) }));
            } catch {
                return [];
            }
        },
        [apiUrl, label],
    );
}
