'use client';

/** The two plain fields the benefit forms are made of: one of a closed list, and a line of text. */
import type { ReactNode } from 'react';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';

export interface Option {
    readonly value: string;
    readonly label: string;
}

export function Choice({
    id, label, options, value, onChange, required = false, description, placeholder,
}: {
    id: string;
    label: string;
    options: readonly Option[];
    value: string;
    onChange: (value: string) => void;
    required?: boolean;
    description?: ReactNode;
    placeholder?: string;
}) {
    const items = options.map(({ value: v, label: l }) => ({ value: v, label: l }));
    return (
        <FormField label={label} required={required} description={description}>
            <Combobox
                id={id}
                hideSearch
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                options={items}
                selected={items.find((o) => o.value === value) ?? null}
                setSelected={(option) => option && onChange(option.value)}
                placeholder={placeholder}
                caret
            />
        </FormField>
    );
}

export function TextField({
    id, label, value, onChange, required = false, description, maxLength = 400, inputMode,
}: {
    id: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
    required?: boolean;
    description?: string;
    maxLength?: number;
    inputMode?: 'numeric' | 'email' | 'tel';
}) {
    return (
        <FormField label={label} required={required} description={description}>
            <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} maxLength={maxLength} inputMode={inputMode} autoComplete="off" />
        </FormField>
    );
}
