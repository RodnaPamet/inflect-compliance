'use client';

/**
 * A page's or a canvas's files in the browser (Islestone module A32c;
 * Islestone's `use-page-attachments.ts`, sub-phase 4.4c, same licensor): the
 * page's own, with whether the reader may attach (`viewer`), read again while
 * one is being checked and when somebody else changes them; and a removal, of
 * the page's own file, through the undo toast.
 */
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { useRereadWhileChecking } from '@/components/pm/work-items/data/use-attachments';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { AttachmentData, PageAttachmentsData } from '@/lib/pm/files/attachments';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { PAGE_PATHS, pageRefusal } from '../use-pages';

const FILE_KINDS = ['page'] as const;

export function usePageAttachments(pageId: string) {
    const path = PAGE_PATHS.attachments(pageId);
    useLiveRevalidate(FILE_KINDS, (notice) => (notice.kind === 'page' && notice.op === 'attachments' && notice.pageId === pageId ? [`${path}$`] : null));
    const read = useTenantSWR<PageAttachmentsData>(path);
    useRereadWhileChecking(read.data?.attachments.some((a) => a.state === 'checking') === true, read.mutate);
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
