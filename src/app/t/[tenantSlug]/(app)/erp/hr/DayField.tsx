'use client';

/** One calendar day in an employment form, kept as `YYYY-MM-DD` text (Inflect Business P22). */
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';

export function DayField({
    id,
    label,
    value,
    onChange,
    required = false,
    description,
}: {
    id: string;
    label: string;
    value: string;
    onChange: (day: string) => void;
    required?: boolean;
    description?: string;
}) {
    return (
        <FormField label={label} required={required} description={description}>
            <DatePicker id={id} className="w-full" align="start" value={parseYMD(value)} onChange={(next) => onChange(toYMD(next) ?? '')} />
        </FormField>
    );
}
