'use client';

/**
 * A completed checklist record's filed PDF (Islestone module A32f; Islestone's
 * `RecordPdf.tsx`, sub-phase 4.5c, same licensor; its owner decision 474): the
 * attachment's own row, with its preview, its download and a held file's two acts,
 * over the record's addresses. Until it is filed the page says it is being
 * prepared, and once no more attempt is made that there is none. Loaded only on a
 * completed record, where the deployment attaches files.
 */
import { useTranslations } from 'next-intl';

import { AttachmentList } from '@/components/pm/work-items/attachments/AttachmentList';
import { RecordFilePaths } from '@/components/pm/work-items/data/file-paths';
import { Heading } from '@inflect/ui/components/ui/typography';
import type { RecordPdfData } from '@/lib/pm/checklists/record-types';

/** Nobody attached it, so nobody is offered its removal. */
const neverRemoved = () => undefined;

export function RecordPdf({ recordId, pdf, onChanged }: { recordId: string; pdf: RecordPdfData; onChanged: () => void }) {
    const t = useTranslations('modules.pm.checklists.record.filedPdf');
    return (
        <section aria-labelledby="record-filed-pdf" className="space-y-tight" data-testid="record-filed-pdf">
            <Heading level={2} id="record-filed-pdf">
                {t('title')}
            </Heading>
            {pdf.attachment ? (
                <RecordFilePaths recordId={recordId}>
                    <AttachmentList attachments={[pdf.attachment]} onRemove={neverRemoved} onChanged={onChanged} label={t('label')} />
                    <p className="text-xs text-content-muted">{t('note')}</p>
                </RecordFilePaths>
            ) : (
                <p className="text-sm text-content-muted" role="status">
                    {pdf.preparing ? t('preparing') : t('notMade')}
                </p>
            )}
        </section>
    );
}
