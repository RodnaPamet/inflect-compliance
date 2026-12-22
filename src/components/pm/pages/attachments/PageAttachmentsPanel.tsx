'use client';

/**
 * A page's or a canvas's Attachments (Islestone module A32c; Islestone's
 * `PageAttachmentsPanel.tsx`, sub-phase 4.4c, same licensor; its owner decisions
 * 453, 456 and 460): the item's own section over the page's routes, so a file is
 * shown, previewed, attached by a choice, a drop or a paste, removed, checked
 * again and allowed as an item's is. What it offers follows the read's `viewer`
 * and each file's own answer, asked on the server.
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { useTranslations } from 'next-intl';

import { AttachmentList, UploadingRows } from '@/components/pm/work-items/attachments/AttachmentList';
import { AttachFilesButton, useFileIntake } from '@/components/pm/work-items/attachments/file-intake';
import { PageFilePaths } from '@/components/pm/work-items/data/file-paths';
import { useUploads } from '@/components/pm/work-items/data/use-uploads';

import { usePageAttachmentRemoval, usePageAttachments } from './use-page-attachments';

export function PageAttachmentsPanel({ pageId }: { pageId: string }) {
    const tPageFiles = useTranslations('modules.pm.workItems.attachments');
    const { data, error, mutate } = usePageAttachments(pageId);
    const remove = usePageAttachmentRemoval(pageId, mutate);
    // Attached by now: the list shows it in place of its finished row.
    const uploads = useUploads({ pageId, target: 'LISTED' }, () => void mutate().then(() => uploads.clearDone()));
    const mayAttach = data?.viewer.attach === true;
    const attachments = data?.attachments ?? [];
    const { over, handlers } = useFileIntake(mayAttach, (files) => void uploads.add(files));

    return (
        <PageFilePaths pageId={pageId}>
            <section aria-labelledby="pm-page-attachments-heading" className={cn('space-y-default rounded-md', over && 'outline outline-2 outline-border-emphasis')} {...handlers}>
                <div className="flex items-center justify-between gap-tight">
                    <Heading level={2} id="pm-page-attachments-heading">
                        {tPageFiles('heading')}
                    </Heading>
                    {mayAttach && <AttachFilesButton label={tPageFiles('attach')} variant="secondary" onFiles={(files) => void uploads.add(files)} />}
                </div>
                {error && <p role="alert">{tPageFiles('loadFailed')}</p>}
                <UploadingRows files={uploads.files} onDismiss={uploads.dismiss} />
                <AttachmentList attachments={attachments} onRemove={remove} onChanged={() => void mutate()} label={tPageFiles('heading')} />
                {data && attachments.length === 0 && uploads.files.length === 0 && <p className="text-sm text-content-muted">{mayAttach ? tPageFiles('emptyCanAttach') : tPageFiles('empty')}</p>}
            </section>
        </PageFilePaths>
    );
}
