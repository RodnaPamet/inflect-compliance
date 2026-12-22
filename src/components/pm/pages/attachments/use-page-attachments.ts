'use client';

/**
 * A page's or a canvas's files in the browser (Islestone module A32c;
 * Islestone's `use-page-attachments.ts`, sub-phase 4.4c, same licensor): the
 * page's own, with whether the reader may attach (`viewer`), read again while
 * one is being checked and when somebody else changes them; a removal, of the
 * page's own file, through the undo toast; and what the images of its text or
 * canvas (A32h, `embedded`) stand at, with a wait for one just uploaded.
 */
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { useRereadWhileChecking } from '@/components/pm/work-items/data/use-attachments';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { AttachmentData, PageAttachmentsData } from '@/lib/pm/files/attachments';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { PAGE_PATHS, pageRefusal } from '../use-pages';

const FILE_KINDS = ['page'] as const;

/** How an image of the page's content stands for its reader. */
export type PageImageState = 'loading' | 'missing' | 'checking' | 'held' | 'ready';

/** `undefined`: the page holds no such image. Its picture is the preview copy, so it is ready once that is made. */
export function pageImageStateOf(image: AttachmentData | undefined): Exclude<PageImageState, 'loading'> {
    if (!image) return 'missing';
    if (image.state === 'quarantined' || image.state === 'unchecked') return 'held';
    if (image.state === 'checking') return 'checking';
    if (image.preview !== 'image') return 'missing';
    return image.thumbnail ? 'ready' : 'checking';
}

/** `null` reads nothing (the deployment keeps files closed, or the content draws no image). */
export function usePageAttachments(pageId: string | null) {
    const path = pageId === null ? null : PAGE_PATHS.attachments(pageId);
    useLiveRevalidate(FILE_KINDS, (notice) => (path !== null && notice.kind === 'page' && notice.op === 'attachments' && notice.pageId === pageId ? [`${path}$`] : null));
    const read = useTenantSWR<PageAttachmentsData>(path);
    useRereadWhileChecking(read.data !== undefined && (read.data.attachments.some((a) => a.state === 'checking') || read.data.embedded.some((a) => pageImageStateOf(a) === 'checking')), read.mutate);
    return read;
}

export function usePageAttachmentRemoval(pageId: string, mutate: ReturnType<typeof usePageAttachments>['mutate']) {
    const tRemoval = useTranslations('modules.pm.workItems.toast');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    return useCallback(
        (file: AttachmentData) => {
            void mutate((d) => d && { ...d, attachments: d.attachments.filter((a) => a.id !== file.id) }, { revalidate: false });
            triggerUndo({
                message: tRemoval('fileRemoved', { name: file.fileName }),
                undoMessage: tRemoval('undo'),
                action: () => pmSend('DELETE', apiUrl(`${PAGE_PATHS.attachments(pageId)}/${encodeURIComponent(file.id)}`)),
                undoAction: () => void mutate(),
                onCommit: () => void mutate(),
                onError: (err) => {
                    void mutate();
                    toast.error(pageRefusal(err, tRemoval('failed')));
                },
            });
        },
        [apiUrl, mutate, pageId, tRemoval, toast, triggerUndo],
    );
}

/** How long a canvas waits for an uploaded image's check and its preview copy, and how often it asks. */
export const IMAGE_WAIT_MS = 90_000;
const IMAGE_WAIT_STEP_MS = 1_500;

/**
 * Wait until an uploaded image can be drawn: a canvas places its shape only then,
 * so no reader meets an image that does not load. `missing`: the check refused
 * it as no image; `checking`: it was not done in time.
 */
export async function waitForPageImage(
    apiUrl: (path: string) => string,
    pageId: string,
    attachmentId: string,
    { timeoutMs = IMAGE_WAIT_MS, stepMs = IMAGE_WAIT_STEP_MS }: { timeoutMs?: number; stepMs?: number } = {},
): Promise<{ state: 'ready'; image: AttachmentData } | { state: 'missing' | 'held' | 'checking' }> {
    const until = Date.now() + timeoutMs;
    for (;;) {
        const { embedded } = await apiGet<PageAttachmentsData>(apiUrl(PAGE_PATHS.attachments(pageId)));
        const image = embedded.find((a) => a.id === attachmentId);
        const state = pageImageStateOf(image);
        if (state === 'ready') return { state, image: image! };
        if (state !== 'checking' || Date.now() >= until) return { state };
        await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
}
