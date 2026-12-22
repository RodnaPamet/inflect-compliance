'use client';

/**
 * A PM work item's Attachments (Islestone module A31c; Islestone's
 * `AttachmentsPanel.tsx`, sub-phase 4.4b, same licensor; its owner decisions
 * 453, 456 and 460), on the Overview of the page and the sheet, where the
 * deployment opened attachments: the item's own files, and, only where the
 * server said the reader may attach, "Attach files", a drop on the section and
 * a paste in it. A file that finished is attached by then, as "Checking for
 * malware…": the list is read again until its check ends.
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { useTranslations } from 'next-intl';

import { useWorkItemAttachments } from '../data/use-attachments';
import { useUploads } from '../data/use-uploads';
import { useWorkItemCollab } from '../data/use-work-item-collab';
import { useWorkItemCache } from '../data/work-item-cache';
import { AttachFilesButton, useFileIntake } from './file-intake';
import { AttachmentList, UploadingRows } from './AttachmentList';

export function AttachmentsPanel({ workItemId }: { workItemId: string }) {
    const tAttach = useTranslations('modules.pm.workItems.attachments');
    const { data, error, mutate } = useWorkItemAttachments(workItemId);
    const collab = useWorkItemCollab(workItemId);
    const cache = useWorkItemCache();
    const uploads = useUploads({
        workItemId,
        parent: 'WORK_ITEM',
        // Attached by now: the list shows it in place of its finished row, and other lists count it.
        onUploaded: () => {
            void mutate().then(() => uploads.clearDone());
            cache.revalidateLists();
        },
    });
    const mayAttach = data?.viewer.attach === true;
    const attachments = data?.attachments ?? [];
    const { over, handlers } = useFileIntake(mayAttach, (files) => void uploads.add(files));

    return (
        <section aria-labelledby={`attachments-${workItemId}`} className={cn('space-y-default rounded-md', over && 'outline outline-2 outline-border-emphasis')} {...handlers}>
            <div className="flex items-center justify-between gap-tight">
                <Heading level={3} as="h2" id={`attachments-${workItemId}`}>
                    {tAttach('heading')}
                </Heading>
                {mayAttach && <AttachFilesButton label={tAttach('attach')} variant="secondary" onFiles={(files) => void uploads.add(files)} />}
            </div>
            {error && <p role="alert">{tAttach('loadFailed')}</p>}
            <UploadingRows files={uploads.files} onDismiss={uploads.dismiss} />
            <AttachmentList attachments={attachments} onRemove={collab.removeAttachment} label={tAttach('heading')} />
            {data && attachments.length === 0 && uploads.files.length === 0 && <p className="text-sm text-content-muted">{mayAttach ? tAttach('emptyCanAttach') : tAttach('empty')}</p>}
        </section>
    );
}
