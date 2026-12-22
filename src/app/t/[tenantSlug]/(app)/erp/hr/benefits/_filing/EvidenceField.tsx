'use client';

/** The checksum of a paper somebody keeps: worked out from the file here in the browser, or typed. The file itself goes nowhere. */
import { useState } from 'react';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { useHrT } from '../../use-hr-ui';
import { TextField } from '../fields';

async function checksumOf(file: File): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function EvidenceField({ id, label, hint, value, onChange, required = false }: { id: string; label: string; hint: string; value: string; onChange: (sha256: string) => void; required?: boolean }) {
    const t = useHrT();
    const [unreadable, setUnreadable] = useState(false);
    return (
        <>
            <FormField label={label} description={hint} required={required}>
                <FilePicker
                    inputId={`${id}-file`}
                    onFileChange={(file) => {
                        setUnreadable(false);
                        if (file) checksumOf(file).then(onChange).catch(() => setUnreadable(true));
                    }}
                />
            </FormField>
            {unreadable && <InlineNotice variant="warning">{t('erp.benefits.evidence.unreadable')}</InlineNotice>}
            <TextField id={id} label={t('erp.benefits.evidence.checksum')} required={required} value={value} onChange={onChange} description={t('erp.benefits.evidence.checksumHint')} maxLength={64} />
        </>
    );
}
