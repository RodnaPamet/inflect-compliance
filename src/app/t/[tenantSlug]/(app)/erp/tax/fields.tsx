'use client';

/**
 * The three fields the VAT and VIES dialogs repeat (Inflect Business P17): a
 * choice from a closed list, a day, and a day with a time.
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
    required = true,
    before,
}: {
    id: string;
    label: string;
    description?: string;
    value: string;
    onChange: (value: string) => void;
    required?: boolean;
    /** Days earlier than this one cannot be chosen. */
    before?: string;
}) {
    const earliest = before ? parseYMD(before) : null;
    return (
        <FormField label={label} description={description} required={required}>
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

export function DayTimeField({
    id,
    dayLabel,
    day,
    time,
    onDay,
    onTime,
}: {
    id: string;
    dayLabel: string;
    day: string;
    time: string;
    onDay: (value: string) => void;
    onTime: (value: string) => void;
}) {
    const t = useTranslations('modules');
    return (
        <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
            <DayField id={`${id}-day`} label={dayLabel} value={day} onChange={onDay} />
            <FormField label={t('erp.tax.time')} required>
                <Input id={`${id}-time`} type="time" value={time} onChange={(e) => onTime(e.target.value)} />
            </FormField>
        </div>
    );
}
