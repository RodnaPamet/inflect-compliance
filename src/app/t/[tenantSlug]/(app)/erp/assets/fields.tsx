'use client';

/**
 * The fields the fixed-asset dialogs repeat (Inflect Business P18): a choice
 * from a list, a day, and a line of text or an amount.
 */
import { useMemo } from 'react';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';

interface FieldProps {
    id: string;
    label: string;
    description?: string;
    value: string;
    onChange: (value: string) => void;
    required?: boolean;
}

export function ChoiceField({
    id,
    label,
    description,
    value,
    onChange,
    required = true,
    options,
    search = false,
    loading = false,
}: FieldProps & { options: ReadonlyArray<{ value: string; label: string }>; search?: boolean; loading?: boolean }) {
    const list = useMemo<ComboboxOption[]>(() => options.map((o) => ({ value: o.value, label: o.label })), [options]);
    return (
        <FormField label={label} description={description} required={required}>
            <Combobox
                id={id}
                hideSearch={!search}
                options={loading ? undefined : list}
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

export function DayField({ id, label, description, value, onChange, required = true, before }: FieldProps & { /** Days earlier than this one cannot be chosen. */ before?: string }) {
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

export function TextField({ id, label, description, value, onChange, required = true, maxLength = 120, placeholder }: FieldProps & { maxLength?: number; placeholder?: string }) {
    return (
        <FormField label={label} description={description} required={required}>
            <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} maxLength={maxLength} placeholder={placeholder} />
        </FormField>
    );
}

/** An amount, a percentage or a number of months: digits on a phone's keyboard. */
export function NumberField({ id, label, description, value, onChange, required = true, whole = false }: FieldProps & { whole?: boolean }) {
    return (
        <FormField label={label} description={description} required={required}>
            <Input id={id} inputMode={whole ? 'numeric' : 'decimal'} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} maxLength={20} />
        </FormField>
    );
}
