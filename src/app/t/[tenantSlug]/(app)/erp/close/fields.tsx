'use client';

/**
 * The fields the month-close dialogs repeat (Inflect Business P18): a choice
 * from a closed list, an account of the book, a day, and the reference of the
 * document behind a figure.
 */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';

export function ChoiceField({
    id,
    label,
    description,
    options,
    value,
    onChange,
    required = true,
    search = false,
}: {
    id: string;
    label: string;
    description?: string;
    options: ReadonlyArray<{ value: string; label: string }>;
    value: string;
    onChange: (value: string) => void;
    required?: boolean;
    search?: boolean;
}) {
    const list = useMemo<ComboboxOption[]>(() => options.map((o) => ({ value: o.value, label: o.label })), [options]);
    return (
        <FormField label={label} description={description} required={required}>
            <Combobox
                id={id}
                hideSearch={!search}
                options={list}
                selected={list.find((o) => o.value === value) ?? null}
                // Choosing the chosen one again keeps it: a required field is never emptied by a click.
                setSelected={(o) => {
                    if (o || !required) onChange(o?.value ?? '');
                }}
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                caret
            />
        </FormField>
    );
}

export function DayField({
    id,
    label,
    description,
    value,
    onChange,
    before,
}: {
    id: string;
    label: string;
    description?: string;
    value: string;
    onChange: (value: string) => void;
    /** Days earlier than this one cannot be chosen. */
    before?: string;
}) {
    const earliest = before ? parseYMD(before) : null;
    return (
        <FormField label={label} description={description} required>
            <DatePicker
                id={id}
                className="w-full"
                align="start"
                value={parseYMD(value)}
                onChange={(next) => onChange(toYMD(next) ?? '')}
                disabledDays={earliest ? { before: earliest } : undefined}
            />
        </FormField>
    );
}

/** The document that supports what is asked for: a statement, a memo, a ticket. */
export function EvidenceField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
    const t = useTranslations('modules');
    return (
        <FormField label={t('erp.close.evidence')} description={t('erp.close.evidenceHint')} required>
            <Input id={id} value={value} maxLength={120} onChange={(e) => onChange(e.target.value)} />
        </FormField>
    );
}
