'use client';

/**
 * One check result's evidence (Islestone module A32e; Islestone's
 * `EvidenceBlock.tsx`, sub-phase 4.5b, same licensor; its owner decisions 477 and
 * 551): the item's own list and uploads over the record's addresses, with "Add
 * evidence" where the server says the reader may attach. The picker offers photos
 * and PDFs; without a `capture` a phone offers its camera and its files both,
 * where Islestone's asked for the camera. Loaded, and its files read, only once a
 * check's evidence is shown, so a long record asks for no other check's.
 */
import { useTranslations } from 'next-intl';

import { AttachmentList, UploadingRows } from '@/components/pm/work-items/attachments/AttachmentList';
import { AttachFilesButton } from '@/components/pm/work-items/attachments/file-intake';
import { RecordFilePaths } from '@/components/pm/work-items/data/file-paths';
import { useUploads } from '@/components/pm/work-items/data/use-uploads';

import { useCheckEvidence } from '../data/use-check-evidence';

/** What the evidence picker offers: photos and the documents a site hands over. */
export const EVIDENCE_ACCEPT = 'image/*,application/pdf';

export function EvidenceBlock({ recordId, checkId, checkTitle }: { recordId: string; checkId: string; checkTitle: string }) {
    const t = useTranslations('modules.pm.checklists.record');
    const { data, error, reread, remove } = useCheckEvidence(recordId, checkId);
    // Attached by now: the list shows it in place of its finished row.
    const uploads = useUploads({ recordId, checkId }, (clearDone) => void reread().then(clearDone));
    const attachments = data?.attachments ?? [];
    return (
        <RecordFilePaths recordId={recordId}>
            <div className="space-y-tight" data-testid="check-evidence">
                {error && (
                    <p role="alert" className="text-sm text-content-error">
                        {t('evidence.loadFailed')}
                    </p>
                )}
                <UploadingRows files={uploads.files} onDismiss={uploads.dismiss} />
                <AttachmentList attachments={attachments} onRemove={remove} onChanged={() => void reread()} label={t('evidence.of', { check: checkTitle })} />
                {data && attachments.length === 0 && uploads.files.length === 0 && <p className="text-sm text-content-muted">{t('evidence.none')}</p>}
                {data?.viewer.attach === true && (
                    <AttachFilesButton
                        label={t('evidence.add')}
                        ariaLabel={t('evidence.addTo', { check: checkTitle })}
                        variant="secondary"
                        className="min-h-11"
                        accept={EVIDENCE_ACCEPT}
                        onFiles={(files) => void uploads.add(files)}
                    />
                )}
            </div>
        </RecordFilePaths>
    );
}
