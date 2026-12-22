'use client';

/**
 * A comment's files (Islestone modules A31c and A32c; the comment part of
 * Islestone's `collab-panels.tsx` and `PageCommentsPanel.tsx`, sub-phases 4.4b and
 * 4.4c, same licensor; its owner decision 456), on an item or a page: those
 * attached while it is written, and those it was posted with. Loaded only where
 * the deployment opened attachments.
 */
import { cn } from '@inflect/ui/lib/cn';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, type ReactNode } from 'react';

import type { AttachmentData } from '@/lib/pm/files/attachments';

import { AttachFilesButton, useFileIntake } from '../attachments/file-intake';
import { AttachmentList, UploadingRows } from '../attachments/AttachmentList';
import { useWorkItemAttachments } from '../data/use-attachments';
import { useUploads, type UploadPlace } from '../data/use-uploads';
import { useWorkItemCollab, useWorkItemComments } from '../data/use-work-item-collab';

/** What the comment being written waits for, and the uploads it is posted with. */
export interface CommentDraftFilesState {
    busy: boolean;
    uploadIds: string[];
}

/**
 * The comment's editor (`children`) with "Attach files" under it; a file may
 * also be dropped or pasted on the text. The editor is all there is where the
 * server said the reader may not attach. It goes with the editor once the
 * comment is posted; a file never posted is swept after a day.
 */
export function DraftFiles({ place, mayAttach, onChange, children }: { place: UploadPlace; mayAttach: boolean; onChange: (state: CommentDraftFilesState) => void; children: ReactNode }) {
    const tDraft = useTranslations('modules.pm.workItems.attachments');
    const { files, add, dismiss, busy, finishedUploadIds } = useUploads(place);
    const { over, handlers } = useFileIntake(mayAttach, (chosen) => void add(chosen));

    const tell = useRef(onChange);
    useEffect(() => {
        tell.current = onChange;
    });
    useEffect(() => tell.current({ busy, uploadIds: finishedUploadIds }), [busy, finishedUploadIds]);
    useEffect(() => () => tell.current({ busy: false, uploadIds: [] }), []);

    return (
        <div className={cn('space-y-tight rounded-md', over && 'outline outline-2 outline-border-emphasis')} {...handlers}>
            {children}
            <UploadingRows files={files} onDismiss={dismiss} />
            {mayAttach && <AttachFilesButton label={tDraft('attach')} variant="ghost" onFiles={(chosen) => void add(chosen)} />}
        </div>
    );
}

/** An item's comment being written. */
export function CommentDraftFiles({ workItemId, onChange, children }: { workItemId: string; onChange: (state: CommentDraftFilesState) => void; children: ReactNode }) {
    const { data } = useWorkItemAttachments(workItemId);
    return (
        <DraftFiles place={{ workItemId, parent: 'COMMENT' }} mayAttach={data?.viewer.attachToComment === true} onChange={onChange}>
            {children}
        </DraftFiles>
    );
}

export function CommentFiles({ workItemId, commentId, files, author }: { workItemId: string; commentId: string; files: readonly AttachmentData[]; author: string }) {
    const tFiles = useTranslations('modules.pm.workItems.attachments');
    const collab = useWorkItemCollab(workItemId);
    const { mutate } = useWorkItemComments(workItemId);
    return <AttachmentList attachments={files} onRemove={(file) => collab.removeCommentAttachment(commentId, file)} onChanged={() => void mutate()} label={tFiles('commentFiles', { name: author })} />;
}
