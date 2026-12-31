'use client';

/**
 * The PM Inbox's reads and writes in the browser (Islestone module A12f;
 * Islestone's `use-inbox.ts`, sub-phase 2.7c, same licensor; its owner
 * decision 134).
 *
 * Reads: one view's pages from `GET /pm/inbox?view=…`, cursor by cursor, each
 * with the unread count; read again on window focus, and when a change notice
 * says the person's bells changed (A28b). Writes go through `pmSend`, then every
 * page and the rail's count are read again. Read and unread are shown at
 * once. Marking Done goes through the undo toast: the row leaves the view at
 * once and the write is sent when the window closes; a row in an undo window
 * stays hidden across a re-read.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSWRConfig } from 'swr';
import useSWRInfinite from 'swr/infinite';

import { useChangeNotices, useLiveResync } from '@/components/pm/live/live-updates';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useApiGet } from '@/lib/hooks/api-reads';
import type { InboxPageData, InboxRowData, InboxView } from '@/lib/modules/pm/inbox';
import type { PreferenceType } from '@/lib/modules/pm/notification-preferences';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const PAGE_SIZE = 50;
/** A burst of bells is one re-read. */
export const INBOX_REREAD_MS = 500;
const INBOX_KINDS = ['notification'] as const;

export const INBOX_PATHS = {
    page: (view: InboxView, type: PreferenceType | null, cursor?: string) =>
        `/pm/inbox?view=${view}&limit=${PAGE_SIZE}${type ? `&type=${type}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    row: (id: string) => `/pm/inbox/${encodeURIComponent(id)}`,
    markAllRead: '/pm/inbox/mark-all-read',
    unreadCount: '/pm/inbox/unread-count',
} as const;

const refusal = (err: unknown, fallback: string): string => (err instanceof ApiClientError && err.reason ? err.reason : fallback);

export function useInbox(view: InboxView, type: PreferenceType | null) {
    const apiUrl = useTenantApiUrl();
    const t = useTranslations('modules.pm.inbox');
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const { mutate: mutateKey } = useSWRConfig();

    const getKey = useCallback(
        (index: number, previous: InboxPageData | null) => {
            if (previous && !previous.pageInfo.hasNextPage) return null;
            return apiUrl(INBOX_PATHS.page(view, type, index === 0 ? undefined : previous?.pageInfo.nextCursor));
        },
        [apiUrl, view, type],
    );
    const get = useApiGet();
    const { data, mutate, setSize, size, isLoading, error } = useSWRInfinite<InboxPageData, ApiClientError | Error>(getKey, (url: string) => get<InboxPageData>(url), {
        revalidateOnFocus: true,
        revalidateFirstPage: true,
    });

    // Shown ahead of the next read: read or unread per row, and the rows that left this view.
    const [readAhead, setReadAhead] = useState<ReadonlyMap<string, boolean>>(new Map());
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    // Rows in an undo window: hidden whatever a re-read brings.
    const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
    const [readFor, setReadFor] = useState(data);
    if (readFor !== data) {
        // A fresh read replaces what was shown ahead of it.
        setReadFor(data);
        setReadAhead(new Map());
        setHidden(pending);
    }

    const rows = useMemo<InboxRowData[]>(
        () => (data ?? []).flatMap((p) => p.items).filter((r) => !hidden.has(r.id)).map((r) => (readAhead.has(r.id) ? { ...r, read: readAhead.get(r.id)! } : r)),
        [data, hidden, readAhead],
    );

    const refresh = useCallback(async () => {
        await Promise.all([mutate(), mutateKey(apiUrl(INBOX_PATHS.unreadCount))]);
    }, [apiUrl, mutate, mutateKey]);

    const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(
        () => () => {
            if (liveTimer.current) clearTimeout(liveTimer.current);
        },
        [],
    );
    useChangeNotices(INBOX_KINDS, () => {
        if (liveTimer.current) return;
        liveTimer.current = setTimeout(() => {
            liveTimer.current = null;
            void refresh();
        }, INBOX_REREAD_MS);
    });
    // The provider's own catch-up reads keys that are one path; this read's pages are not.
    useLiveResync(() => void mutate());

    const setRead = useCallback(
        async (row: InboxRowData, read: boolean) => {
            setReadAhead((m) => new Map(m).set(row.id, read));
            try {
                await pmSend('PATCH', apiUrl(INBOX_PATHS.row(row.id)), { read });
            } catch (err) {
                // The re-read brings the same rows, which SWR keeps as they are: put the row back here.
                setReadAhead((m) => new Map([...m].filter(([id]) => id !== row.id)));
                toast.error(refusal(err, t('failed')));
            }
            await refresh();
        },
        [apiUrl, refresh, t, toast],
    );

    /** Done, or from the Done tab back to the Inbox, through the undo toast. */
    const setDone = useCallback(
        (row: InboxRowData, done: boolean) => {
            const withRow = (s: ReadonlySet<string>) => new Set(s).add(row.id);
            const withoutRow = (s: ReadonlySet<string>) => new Set([...s].filter((id) => id !== row.id));
            const putBack = () => {
                setPending(withoutRow);
                setHidden(withoutRow);
            };
            setHidden(withRow);
            setPending(withRow);
            triggerUndo({
                message: done ? t('doneToast') : t('restoredToast'),
                undoMessage: t('undo'),
                action: () => pmSend('PATCH', apiUrl(INBOX_PATHS.row(row.id)), { done }),
                undoAction: putBack,
                onCommit: () => {
                    setPending(withoutRow);
                    void refresh();
                },
                onError: (err) => {
                    putBack();
                    void refresh();
                    toast.error(refusal(err, t('failed')));
                },
            });
        },
        [apiUrl, refresh, t, toast, triggerUndo],
    );

    const markAllRead = useCallback(async () => {
        try {
            await pmSend('POST', apiUrl(INBOX_PATHS.markAllRead));
        } catch (err) {
            toast.error(refusal(err, t('failed')));
        }
        await refresh();
    }, [apiUrl, refresh, t, toast]);

    return {
        rows,
        unreadCount: data?.[0]?.unreadCount ?? 0,
        hasMore: data?.[data.length - 1]?.pageInfo.hasNextPage === true,
        loaded: data !== undefined && !isLoading,
        loadError: error ? refusal(error, t('loadFailed')) : null,
        loadMore: () => void setSize(size + 1),
        setRead,
        setDone,
        markAllRead,
    };
}
