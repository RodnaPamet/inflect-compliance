'use client';

/**
 * The files of a page's comments (Islestone module A32c; the comment part of
 * Islestone's `PageCommentsPanel.tsx`, sub-phase 4.4c, same licensor; its owner
 * decision 456): an item's comments' own components (`comment-files.tsx`) over
 * the page's routes. Loaded only where the deployment opened attachments.
 */
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { AttachmentList } from '@/components/pm/work-items/attachments/AttachmentList';
import { PageFilePaths } from '@/components/pm/work-items/data/file-paths';
import { DraftFiles, type CommentDraftFilesState } from '@/components/pm/work-items/detail/comment-files';
import type { AttachmentData } from '@/lib/pm/files/attachments';

import { usePageAttachments } from '../attachments/use-page-attachments';

export function PageCommentDraftFiles({ pageId, onChange, children }: { pageId: string; onChange: (state: CommentDraftFilesState) => void; children: ReactNode }) {
    const { data } = usePageAttachments(pageId);
    return (
        <DraftFiles place={{ pageId, target: 'COMMENT' }} mayAttach={data?.viewer.attachToComment === true} onChange={onChange}>
            {children}
        </DraftFiles>
    );
}

export function PageCommentFiles({ pageId, files, author, onRemove, onChanged }: { pageId: string; files: readonly AttachmentData[]; author: string; onRemove: (file: AttachmentData) => void; onChanged: () => void }) {
    const tFiles = useTranslations('modules.pm.workItems.attachments');
    return (
        <PageFilePaths pageId={pageId}>
            <AttachmentList attachments={files} onRemove={onRemove} onChanged={onChanged} label={tFiles('commentFiles', { name: author })} />
        </PageFilePaths>
    );
}
