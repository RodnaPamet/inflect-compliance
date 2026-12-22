'use client';

/** One choice from a list that is already read (Inflect Business P25.3d1): the shared combobox over plain values. */
import { useState, type ComponentPropsWithoutRef } from 'react';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';

export interface PickerOption {
    value: string;
    label: string;
}

/** A closed list whose every value has a message under `prefix`. */
export function codeOptions(values: readonly string[], label: (value: string) => string): PickerOption[] {
    return values.map((value) => ({ value, label: label(value) }));
}

/** What `<FormField>` hands to the control inside it. */
export type PassedFieldProps = Pick<ComponentPropsWithoutRef<typeof Combobox>, 'aria-describedby' | 'aria-invalid' | 'aria-required' | 'required' | 'invalid' | 'disabled'>;

export function Picker({
    id,
    options,
    value,
    onChange,
    search = false,
    placeholder,
    onOpen,
    ...field
}: PassedFieldProps & {
    id: string;
    options: readonly PickerOption[];
    value: string | null;
    onChange: (value: string | null) => void;
    /** Whether the list is long enough to be searched. */
    search?: boolean;
    placeholder?: string;
    /** Called as the list opens, for options read only then. */
    onOpen?: () => void;
}) {
    const [open, setOpen] = useState(false);
    const list = options as ComboboxOption[];
    return (
        <Combobox
            {...field}
            id={id}
            options={list}
            selected={list.find((o) => o.value === value) ?? null}
            setSelected={(o: ComboboxOption | null) => onChange(o?.value ?? null)}
            open={open}
            onOpenChange={(next: boolean) => {
                if (next) onOpen?.();
                setOpen(next);
            }}
            hideSearch={!search}
            placeholder={placeholder}
            matchTriggerWidth
            buttonProps={{ className: 'w-full' }}
            caret
        />
    );
}
