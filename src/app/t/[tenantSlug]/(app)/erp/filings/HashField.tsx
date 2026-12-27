'use client';

/**
 * The SHA-256 of a document the workspace keeps (Inflect Business P19): typed,
 * or worked out here from the file. The file is only read in the browser; its
 * checksum is all that is sent.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { isSha256 } from '@/lib/erp/filing/filing-ui';

async function checksumOf(file: File): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function HashField({
    id,
    label,
    description,
    value,
    onChange,
    required = false,
}: {
    id: string;
    label: string;
    description?: string;
    value: string;
    onChange: (value: string) => void;
    required?: boolean;
}) {
    const t = useTranslations('modules');
    const [failed, setFailed] = useState(false);
    const wrong = value.trim() !== '' && !isSha256(value);
    return (
        <div className="space-y-compact">
            <FormField
                label={label}
                description={description ?? t('erp.filings.hash.hint')}
                required={required}
                error={wrong ? t('erp.filings.hash.wrong') : failed ? t('erp.filings.hash.failed') : undefined}
            >
                <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} maxLength={64} autoComplete="off" spellCheck={false} />
            </FormField>
            <FilePicker
                inputId={`${id}-file`}
                chooseLabel={t('erp.filings.hash.fromFile')}
                onFileChange={(file) => {
                    setFailed(false);
                    if (file) checksumOf(file).then(onChange, () => setFailed(true));
                }}
            />
        </div>
    );
}
