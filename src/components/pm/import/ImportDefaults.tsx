'use client';

/**
 * An import's defaults for the fields an open item must hold (Islestone module
 * A39b, A39e and A40b; Islestone's `ImportView.tsx` and `JiraMappingEditor.tsx`,
 * sub-phases 5.5a and 5.5b, same licensor; its owner decision 738), the same for
 * a file, for Jira and for Linear.
 */
import { useTranslations } from 'next-intl';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FieldGroup } from '@/components/ui/field-group';
import { FormField } from '@/components/ui/form-field';
import type { CsvDefaults, ImportPriority } from '@/lib/pm/import/csv-mapping';
import type { WorkImportDto } from '@/lib/pm/import/types';

import { importKey } from './ImportCounts';

const dayOf = (day: Date | null) => (day ? (toYMD(day) ?? undefined) : undefined);

export function ImportDefaults({ value, onChange, priorityOptions, disabled, kind = 'CSV' }: { value: CsvDefaults; onChange: (change: CsvDefaults) => void; priorityOptions: ComboboxOption[]; disabled: boolean; kind?: WorkImportDto['sourceKind'] }) {
    const t = useTranslations('modules.pm.import');
    return (
        <FieldGroup title={t('defaults')} description={t(importKey(kind, 'defaultsHint'))} columns={3}>
            <FormField label={t('defaultDue')}>
                <DatePicker clearable id="pm-import-default-due" disabled={disabled} value={value.dueDate ? parseYMD(value.dueDate) : null} onChange={(day) => onChange({ dueDate: dayOf(day) })} />
            </FormField>
            <FormField label={t('defaultStart')}>
                <DatePicker clearable id="pm-import-default-start" disabled={disabled} value={value.startDate ? parseYMD(value.startDate) : null} onChange={(day) => onChange({ startDate: dayOf(day) })} />
            </FormField>
            <FormField label={t('defaultPriority')}>
                <Combobox
                    id="pm-import-default-priority"
                    disabled={disabled}
                    selected={priorityOptions.find((o) => o.value === value.priority) ?? null}
                    setSelected={(o) => onChange({ priority: o?.value as ImportPriority | undefined })}
                    options={priorityOptions}
                    caret
                    buttonProps={{ 'aria-label': t('defaultPriority') }}
                />
            </FormField>
        </FieldGroup>
    );
}
