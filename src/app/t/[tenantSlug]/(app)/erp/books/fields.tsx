'use client';

/** The two fields the set-up dialogs share (Inflect Business), each able to say what is wrong with it: a choice from a short list and a day. */
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';

export function PickField({ id, label, description, error, options, value, onChange, search = false }: {
    id: string;
    label: string;
    description?: string;
    error?: string;
    options: ReadonlyArray<{ value: string; label: string }>;
    value: string;
    onChange: (value: string) => void;
    search?: boolean;
}) {
    return (
        <FormField label={label} description={description} error={error} required>
            <Combobox
                id={id}
                hideSearch={!search}
                options={[...options]}
                selected={options.find((o) => o.value === value) ?? null}
                // Choosing the chosen one again keeps it: a required field is never emptied by a click.
                setSelected={(o) => {
                    if (o) onChange(o.value);
                }}
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                caret
            />
        </FormField>
    );
}

export function DateField({ id, label, description, error, value, onChange }: {
    id: string;
    label: string;
    description?: string;
    error?: string;
    value: string;
    onChange: (value: string) => void;
}) {
    return (
        <FormField label={label} description={description} error={error} required>
            <DatePicker id={id} className="w-full" align="start" value={parseYMD(value)} onChange={(next) => onChange(toYMD(next) ?? '')} />
        </FormField>
    );
}
