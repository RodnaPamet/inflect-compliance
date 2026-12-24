'use client';

/**
 * A page's comments: the read and the writes (Islestone module A26d;
 * Islestone's `use-page-comments.ts`, sub-phase 4.1d, same licensor). Every
 * write goes through `pmSend`, then the comments are read again. A delete goes
 * through the undo toast: hidden at once, sent when its window closes. A
 * comment somebody else writes, changes or resolves reads them again (A28b), and
 * so do the files under them, while one is checked too (A32c).
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { useRereadWhileChecking } from '@/components/pm/work-items/data/use-attachments';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { AttachmentData } from '@/lib/pm/files/attachments';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import type { CommentAnchor, PageCommentData, PageCommentsData } from '@/lib/pm/pages/comments';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { PAGE_PATHS, pageRefusal } from '../use-pages';

export interface NewPageComment {
    body: ItemTextDocument;
    parentCommentId?: string;
    anchor?: CommentAnchor;
    /** The files sent while it was written (A32c). */
    uploadIds?: string[];
}

const COMMENT_KINDS = ['page'] as const;

export function usePageComments(pageId: string) {
    const path = PAGE_PATHS.comments(pageId);
    useLiveRevalidate(COMMENT_KINDS, (notice) => (notice.kind === 'page' && (notice.op === 'comments' || notice.op === 'attachments') && notice.pageId === pageId ? [`${path}$`] : null));
    const apiUrl = useTenantApiUrl();
    const { data, error, mutate } = useTenantSWR<PageCommentsData>(path);
    useRereadWhileChecking(data?.comments.some((c) => c.attachments.some((a) => a.state === 'checking')) === true, mutate);
    const triggerUndo = useToastWithUndo();
    const toast = useToast();
    const t = useTranslations('modules.pm.pages.comments');
    const tFiles = useTranslations('modules.pm.workItems.toast');

    const writes = useMemo(() => {
        const list = apiUrl(PAGE_PATHS.comments(pageId));
        const one = (id: string) => `${list}/${encodeURIComponent(id)}`;
        /** Send a write and read the comments again; whether it was taken (a refusal is a toast, the text is kept). */
        const send = async (write: () => Promise<unknown>): Promise<boolean> => {
            try {
                await write();
            } catch (err) {
                toast.error(pageRefusal(err, t('failed')));
                return false;
            }
            await mutate();
            return true;
        };
        return {
            add: (input: NewPageComment) => send(() => pmSend('POST', list, input)),
            edit: (id: string, body: ItemTextDocument) => send(() => pmSend('PATCH', one(id), { body })),
            resolve: (id: string, resolved: boolean) => send(() => pmSend('PUT', `${one(id)}/resolution`, { resolved })),
            /** One of a comment's files (A32c), through the undo toast too. */
            removeFile: (commentId: string, file: AttachmentData) => {
                void mutate((d) => d && { ...d, comments: d.comments.map((c) => (c.id === commentId ? { ...c, attachments: c.attachments.filter((a) => a.id !== file.id) } : c)) }, { revalidate: false });
                triggerUndo({
                    message: tFiles('fileRemoved', { name: file.fileName }),
                    undoMessage: t('undo'),
                    action: () => pmSend('DELETE', `${one(commentId)}/attachments/${encodeURIComponent(file.id)}`),
                    undoAction: () => void mutate(),
                    onCommit: () => void mutate(),
                    onError: (err) => {
                        void mutate();
                        toast.error(pageRefusal(err, tFiles('failed')));
                    },
                });
            },
            /** The comments read again: a held file under one was allowed, or is checked again. */
            reread: () => void mutate(),
            /** A comment, or a root with its replies. */
            remove: (comment: Pick<PageCommentData, 'id' | 'parentCommentId'>) => {
                void mutate((c) => c && { ...c, comments: c.comments.filter((x) => x.id !== comment.id && x.parentCommentId !== comment.id) }, { revalidate: false });
                triggerUndo({
                    message: comment.parentCommentId ? t('replyDeleted') : t('deleted'),
                    undoMessage: t('undo'),
                    action: () => pmSend('DELETE', one(comment.id)),
                    undoAction: () => void mutate(),
                    onCommit: () => void mutate(),
                    onError: (err) => {
                        void mutate();
                        toast.error(pageRefusal(err, t('failed')));
                    },
                });
            },
        };
    }, [apiUrl, mutate, pageId, t, tFiles, toast, triggerUndo]);
    return { data, error, writes };
}
