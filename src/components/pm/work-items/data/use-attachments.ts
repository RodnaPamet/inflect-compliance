'use client';

/**
 * A PM work item's files in the browser (Islestone module A31c; Islestone's
 * `use-attachments.ts`, sub-phase 4.4b, same licensor): the item's own, each
 * with its state and whether the reader may remove it, and whether they may
 * attach (`viewer`), all asked on the server. Removing one is
 * `useWorkItemCollab`'s, through the undo toast.
 */
import { useEffect } from 'react';

import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { WorkItemAttachmentsData } from '@/lib/pm/files/attachments';

import { itemPaths } from './use-work-item-collab';

/** Read again while a file is being checked, so its state turns without a reload. */
export const CHECKING_POLL_MS = 3_000;

/**
 * Read `mutate`'s key again every {@link CHECKING_POLL_MS} while a file it holds
 * is being checked: a timer of its own, because SWR asks a function
 * `refreshInterval` only when it mounts, before the first answer.
 */
export function useRereadWhileChecking(checking: boolean, mutate: () => Promise<unknown>) {
    useEffect(() => {
        if (!checking) return;
        const timer = setInterval(() => void mutate(), CHECKING_POLL_MS);
        return () => clearInterval(timer);
    }, [checking, mutate]);
}

/** The item's own files; `null` reads nothing (attachments are closed, or the reader could do nothing with the answer). */
export function useWorkItemAttachments(id: string | null) {
    const read = useTenantSWR<WorkItemAttachmentsData>(id ? itemPaths(id).attachments : null);
    useRereadWhileChecking(read.data?.attachments.some((a) => a.state === 'checking') === true, read.mutate);
    return read;
}
