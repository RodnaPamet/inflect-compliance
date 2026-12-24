'use client';

/**
 * Take a trial month's certificate (Inflect Business P27.2): the file the
 * rehearsal workspace gave, or its contents pasted. The browser only says
 * whether it is a certificate; whether it is genuine and this company's, the
 * server decides.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Textarea } from '@/components/ui/textarea';
import { formatDate } from '@inflect/ui/lib/format-date';
import { certificatesPath, readCertificateFile } from '@/lib/erp/cutover/parallel-ui';
import { CloseFormModal } from '../close/CloseFormModal';
import { useParallelSend } from './use-parallel-send';

/** Far more than any certificate takes, and small enough to hold. */
const FILE_MAX_BYTES = 200_000;

export function TakeCertificateModal({ bookId, onClose, onDone }: { bookId: string; onClose: () => void; onDone: (replayed: boolean) => void }) {
    const t = useTranslations('modules');
    const [content, setContent] = useState('');
    const [unreadable, setUnreadable] = useState(false);
    const { saving, error, setError, send } = useParallelSend(onClose);
    const file = readCertificateFile(content);
    const wrong = unreadable || (content.trim() !== '' && !file);

    async function choose(chosen: File | null) {
        setError(null);
        setUnreadable(false);
        if (!chosen) return setContent('');
        try {
            if (chosen.size > FILE_MAX_BYTES) throw new Error('too large');
            setContent(await chosen.text());
        } catch {
            setContent('');
            setUnreadable(true);
        }
    }

    async function submit() {
        if (!file) return;
        const taken = await send<{ replayed: boolean }>(certificatesPath(bookId), file);
        if (taken) onDone(taken.replayed);
    }

    return (
        <CloseFormModal
            id="erp-parallel-take-form"
            title={t('erp.parallel.take.title')}
            description={t('erp.parallel.take.description')}
            confirmLabel={t('erp.parallel.take.confirm')}
            disabled={!file}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <FormField label={t('erp.parallel.take.file')} description={t('erp.parallel.take.fileHint')}>
                <FilePicker inputId="erp-parallel-take-file" accept=".json,application/json" onFileChange={(chosen) => void choose(chosen)} />
            </FormField>
            <FormField label={t('erp.parallel.take.paste')} error={wrong ? t('erp.parallel.take.wrong') : undefined}>
                <Textarea
                    id="erp-parallel-take-content"
                    rows={5}
                    value={content}
                    spellCheck={false}
                    onChange={(e) => {
                        setError(null);
                        setUnreadable(false);
                        setContent(e.target.value);
                    }}
                />
            </FormField>
            {file && (
                <InlineNotice variant="info" id="erp-parallel-take-preview">
                    {t('erp.parallel.take.preview', { month: file.certificate.periodCode, day: formatDate(file.certificate.signedAt) })}
                </InlineNotice>
            )}
        </CloseFormModal>
    );
}
