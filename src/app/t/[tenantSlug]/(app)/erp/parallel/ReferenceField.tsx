'use client';

/** A short reference a dialog asks for (Inflect Business P27.2): a document, or the name of a program. It says when a sign is not taken. */
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { isCloseRef } from '@/lib/erp/close/close-ui';

export function ReferenceField({ id, label, hint, value, onChange }: {
    id: string;
    /** "Document" unless the field asks for something else. */
    label?: string;
    hint?: string;
    value: string;
    onChange: (value: string) => void;
}) {
    const t = useTranslations('modules');
    const wrong = value.trim() !== '' && !isCloseRef(value);
    return (
        <FormField label={label ?? t('erp.parallel.document.label')} description={hint ?? t('erp.parallel.document.hint')} required error={wrong ? t('erp.parallel.referenceWrong') : undefined}>
            <Input id={id} value={value} maxLength={120} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
        </FormField>
    );
}
