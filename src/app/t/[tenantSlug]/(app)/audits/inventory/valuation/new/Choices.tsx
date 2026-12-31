'use client';

/** The two ways the form of a valuation asks (Infleqt Audit 7c): one of a few, each with what it means, and one of the client's files. */
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';

import { wholeChoice } from '../../../datasets/_components/dataset-ui';

interface WaysProps<T extends string> {
    id: string;
    label: string;
    /** Null: not answered yet. */
    value: T | null;
    ways: ReadonlyArray<{ value: T; label: string; hint?: string }>;
    onChange: (value: T) => void;
    /** From the field around it. */
    'aria-describedby'?: string;
}
export function Ways<T extends string>({ id, label, value, ways, onChange, 'aria-describedby': describedBy }: WaysProps<T>) {
    return (
        <RadioGroup id={id} aria-label={label} aria-describedby={describedBy} value={value ?? ''} onValueChange={(next) => onChange(next as T)} className={ways.length > 2 ? 'grid grid-cols-1 gap-tight md:grid-cols-3' : 'grid grid-cols-1 gap-tight md:grid-cols-2'}>
            {ways.map((way) => (
                <ShadedRow as="label" interactive selected={value === way.value} key={way.value} htmlFor={`${id}-${way.value}`} className="flex min-h-11 items-start gap-compact">
                    <RadioGroupItem value={way.value} id={`${id}-${way.value}`} className="mt-0.5" />
                    <span className="min-w-0">
                        <span className="block text-sm font-medium text-content-emphasis">{way.label}</span>
                        {way.hint && <span className="block text-xs text-content-muted">{way.hint}</span>}
                    </span>
                </ShadedRow>
            ))}
        </RadioGroup>
    );
}

export interface FileOption {
    datasetId: string;
    label: string;
}

/** A single one is no question; it is said, and takes the focus when something is wrong with it. */
export function FileChoice({ id, label, files, chosen, onChoose, error }: { id: string; label: string; files: readonly FileOption[]; chosen: string | undefined; onChoose: (datasetId: string) => void; error?: string }) {
    const options = files.map((file) => ({ value: file.datasetId, label: file.label }));
    const selected = options.find(({ value }) => value === chosen) ?? null;
    if (options.length < 2) {
        return (
            <div className="text-sm">
                <p id={id} tabIndex={-1} className="text-content-default wrap-anywhere">
                    {label}: {selected?.label ?? '—'}
                </p>
                {error && (
                    <p role="alert" id={`${id}-error`} className="text-content-error">
                        {error}
                    </p>
                )}
            </div>
        );
    }
    return (
        <FormField label={label} error={error} className="max-w-xl">
            <Combobox id={id} options={options} selected={selected} setSelected={(option) => option && onChoose(option.value)} matchTriggerWidth forceDropdown hideSearch {...wholeChoice(label, selected?.label)} caret />
        </FormField>
    );
}
