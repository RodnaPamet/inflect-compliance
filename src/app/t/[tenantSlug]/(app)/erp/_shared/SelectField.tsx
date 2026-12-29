'use client';

/** A labelled choice from a short list (Inflect Business P25.2c): the shared combobox, without its search. */
import type { ReactNode } from 'react';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';

export interface SelectChoice {
    value: string;
    label: string;
}

export function SelectField({
    id, label, hint, options, value, onChange, required = false, search = false, placeholder, disabled = false,
}: {
    id: string;
    label: string;
    hint?: ReactNode;
    options: readonly SelectChoice[];
    value: string;
    onChange: (value: string) => void;
    required?: boolean;
    /** Offer a search: for warehouses, bins and documents, whose list may be long. */
    search?: boolean;
    placeholder?: string;
    disabled?: boolean;
}) {
    return (
        <FormField label={label} required={required} hint={hint}>
            <Combobox
                id={id}
                hideSearch={!search}
                options={[...options]}
                selected={options.find((o) => o.value === value) ?? null}
                setSelected={(o) => onChange(o?.value ?? '')}
                matchTriggerWidth
                placeholder={placeholder}
                disabled={disabled}
                buttonProps={{ className: 'w-full' }}
                caret
            />
        </FormField>
    );
}
